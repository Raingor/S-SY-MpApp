// One background engine for the whole mini program. Signed URLs stay in memory only.
const STORAGE_KEY = 'sy_mp_' + 'audio_progress_v1';
const listeners = new Set();
let manager;
let active = null;
let suppressErrors = false;
let foreground = true;
let lastSavedAt = 0;
let pendingSeek = null;
let startTimer;

function accountId() {
  try {
    const app = getApp();
    const user = wx.getStorageSync('sy_mp_user') || (app.globalData.auth || {}).user;
    if (user && (typeof user.id === 'string' || typeof user.id === 'number')) return 'user:' + user.id;
    // Do not merge an authenticated but unidentified account into guest history.
    return wx.getStorageSync('sy_mp_access_token') || (app.globalData.auth || {}).accessToken ? '' : 'guest';
  } catch (e) { return ''; }
}
function versionOf(track) {
  const explicit = track.audioVersion || track.version || track.updatedAt || track.updated_at;
  if (explicit) return String(explicit);
  // Legacy metadata has no revision: use a non-reversible fingerprint of stable media metadata.
  const text = String(track.durationSeconds || 0) + ':' + String(track.previewUrl || '').split(/[?#]/)[0];
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return 'legacy:' + (hash >>> 0);
}
function keyFor(owner, trackId, mode, version) { return JSON.stringify([owner, String(trackId), mode, version]); }
function validRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    typeof value.accountId === 'string' && value.accountId.length > 0 && value.accountId.length <= 160 &&
    typeof value.trackId === 'string' && value.trackId.length > 0 && value.trackId.length <= 200 &&
    ['preview', 'full'].includes(value.mode) && typeof value.version === 'string' && value.version.length <= 200 &&
    Number.isFinite(value.position) && value.position >= 0 && Number.isFinite(value.duration) &&
    value.duration > 0 && value.duration <= 604800 && value.position <= value.duration &&
    typeof value.completed === 'boolean' && Number.isFinite(value.updatedAt) && value.updatedAt > 0 && value.updatedAt <= Date.now() + 86400000;
}
function records() {
  try {
    const raw = wx.getStorageSync(STORAGE_KEY);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const result = {};
    Object.keys(raw).forEach((key) => {
      const r = raw[key];
      if (validRecord(r) && key === keyFor(r.accountId, r.trackId, r.mode, r.version)) result[key] = r;
    });
    return result;
  } catch (e) { return {}; }
}
function getProgress(track, mode) {
  if (!track || !track.id || !['preview', 'full'].includes(mode)) return null;
  const owner = accountId();
  if (!owner) return null;
  const r = records()[keyFor(owner, track.id, mode, versionOf(track))];
  if (!r) return null;
  return { position: r.position, duration: r.duration, completed: r.completed, mode: r.mode, updatedAt: r.updatedAt };
}
function snapshot() {
  if (!active) return null;
  // Subscribers receive state, never credentials or temporary playback URLs.
  const { trackId, accountId: owner, mode, version, position, duration, completed, playing, loading, error, playbackRate, previewVerified } = active;
  return { trackId, accountId: owner, mode, version, position, duration, completed, playing, loading, error, playbackRate, previewVerified };
}
function emit() { const state = snapshot(); listeners.forEach((fn) => fn(state)); }
function checkpoint() {
  if (!active || !active.accountId) return;
  if (manager && pendingSeek === null && !active.completed && !active.error && !active.stopped) {
    const seconds = Number(manager.currentTime);
    if (Number.isFinite(seconds) && seconds >= 0) active.position = Math.min(active.duration || seconds, seconds);
  }
  const record = {
    accountId: active.accountId, trackId: active.trackId, mode: active.mode, version: active.version,
    position: active.position, duration: active.duration, completed: active.completed, updatedAt: Date.now()
  };
  if (!validRecord(record)) return;
  const all = records();
  all[keyFor(record.accountId, record.trackId, record.mode, record.version)] = record;
  const keys = Object.keys(all).sort((a, b) => all[b].updatedAt - all[a].updatedAt).slice(0, 100);
  // Rebuild each record: never echo unexpected stored fields such as URLs/tokens.
  const next = {};
  keys.forEach((key) => {
    const r = all[key];
    next[key] = { accountId: r.accountId, trackId: r.trackId, mode: r.mode, version: r.version, position: r.position, duration: r.duration, completed: r.completed, updatedAt: r.updatedAt };
  });
  try { wx.setStorageSync(STORAGE_KEY, next); lastSavedAt = Date.now(); } catch (e) { /* Storage full must not stop playback. */ }
}
function clearStartTimer() { if (startTimer) clearTimeout(startTimer); startTimer = null; }
function fail(error) {
  if (!active || active.stopped || suppressErrors) return;
  checkpoint();
  clearStartTimer();
  suppressErrors = true;
  manager.stop();
  suppressErrors = false;
  pendingSeek = null;
  active.playing = false;
  active.loading = false;
  active.error = error && error.code || 'playback-failed';
  active.source = '';
  active.access = null;
  emit();
}
function ready() {
  if (!active || active.error) return;
  const actualDuration = Number(manager.duration);
  if (Number.isFinite(actualDuration) && actualDuration > 0) {
    if (active.mode === 'preview' && actualDuration > active.previewLimit + 0.25) {
      return fail({ code: 'preview-not-clipped' });
    }
    active.duration = actualDuration;
    active.previewVerified = active.mode !== 'preview' || actualDuration <= active.previewLimit + 0.25;
  }
  if (pendingSeek !== null && Number.isFinite(actualDuration) && actualDuration > 0) {
    const target = Math.min(pendingSeek, Math.max(0, actualDuration - 0.25), active.mode === 'preview' ? active.previewLimit - 0.25 : actualDuration);
    pendingSeek = null;
    manager.seek(Math.max(0, target));
    active.position = Math.max(0, target);
  }
}
function engine() {
  if (manager) return manager;
  manager = wx.getBackgroundAudioManager();
  manager.onPlay(() => {
    if (!active) return;
    if (active.error || active.stopped || active.completed || !active.source) return manager.pause();
    if (active.accountId !== accountId() || (active.mode === 'full' && !fresh(active.access))) return pause();
    if (!foreground && active.mode === 'preview' && !active.previewVerified) return pause();
    active.playing = true; active.loading = false; active.stopped = false; active.error = ''; emit();
  });
  manager.onPause(() => {
    if (!active) return;
    active.playing = false; active.loading = false; clearStartTimer(); checkpoint(); emit();
  });
  manager.onStop(() => {
    if (!active || suppressErrors) return;
    active.playing = false; active.loading = false; active.stopped = true; clearStartTimer(); checkpoint(); emit();
  });
  manager.onWaiting(() => { if (active) { active.loading = true; emit(); } });
  manager.onCanplay(ready);
  manager.onTimeUpdate(() => {
    if (!active || active.error || active.stopped || active.completed) return;
    if (active.accountId !== accountId()) { stop(); active = null; emit(); return; }
    ready();
    if (active.error) return;
    clearStartTimer();
    const position = Number(manager.currentTime);
    if (pendingSeek === null && Number.isFinite(position)) active.position = Math.max(0, Math.min(active.duration || position, position));
    if (active.mode === 'preview' && active.position >= active.previewLimit) return finish();
    if (Date.now() - lastSavedAt >= 5000) checkpoint();
    emit();
  });
  manager.onEnded(finish);
  manager.onError(fail);
  return manager;
}
function finish() {
  if (!active || active.error || active.stopped || active.completed || suppressErrors) return;
  clearStartTimer(); pendingSeek = null;
  active.completed = true; active.playing = false; active.loading = false;
  active.position = active.duration;
  checkpoint();
  suppressErrors = true; manager.stop(); suppressErrors = false;
  active.stopped = true;
  emit();
}
function fresh(access) {
  return Boolean(access && access.access === 'full' && access.fullUrl && Number.isFinite(access.fullUrlValidUntil) && Date.now() < access.fullUrlValidUntil - 5000);
}
function play(options) {
  const track = options.track;
  const mode = options.mode;
  const access = options.access;
  if (!track || !track.id || !['full', 'preview'].includes(mode)) return false;
  if (mode === 'full' && !fresh(access)) {
    if (active && active.trackId === String(track.id) && active.mode === 'full') stop(track.id);
    return false;
  }
  const source = mode === 'full' ? access.fullUrl : options.source;
  if (typeof source !== 'string' || !source) return false;
  const owner = accountId();
  const version = versionOf(track);
  const same = active && active.trackId === String(track.id) && active.accountId === owner && active.mode === mode && active.version === version;
  if (same && !active.error && !active.stopped && active.source === source && !active.completed) {
    active.access = access || null;
    engine().play();
    return true;
  }
  checkpoint();
  const saved = getProgress(track, mode);
  if (same && active.completed && !options.restart) return false;
  if (saved && saved.completed && !options.restart) return false;
  const previousPosition = same && !active.completed ? active.position : (saved && !saved.completed ? saved.position : 0);
  const audio = engine();
  suppressErrors = true;
  audio.stop();
  suppressErrors = false;
  clearStartTimer();
  const previewLimit = Math.min(60, Math.max(1, Number(options.previewSeconds) || 60));
  const duration = mode === 'preview' ? previewLimit : Math.max(0, Number(track.durationSeconds) || (saved && saved.duration) || 0);
  const position = options.restart ? 0 : Math.min(previousPosition, mode === 'preview' ? Math.max(0, previewLimit - 0.25) : (duration || previousPosition));
  active = { trackId: String(track.id), accountId: owner, mode, version, source, access: access || null, duration, position, completed: false, playing: false, loading: true, error: '', playbackRate: Number(options.playbackRate) || 1, previewLimit, previewVerified: false };
  pendingSeek = position > 0 ? position : null;
  audio.title = options.title || track.title || 'Audio';
  audio.epname = options.albumTitle || '';
  audio.coverImgUrl = options.cover || track.cover || '';
  audio.playbackRate = active.playbackRate;
  audio.startTime = position;
  emit();
  const session = active;
  startTimer = setTimeout(() => {
    if (active === session && !active.completed && (active.loading || (!audio.paused && Number(audio.currentTime) <= position + 0.25))) fail({ code: 'start-timeout' });
  }, 10000);
  // BackgroundAudioManager starts automatically when a new src is assigned.
  audio.src = source;
  return true;
}
function pause() { if (manager && active) { checkpoint(); manager.pause(); active.playing = false; active.loading = false; emit(); } }
function stop(trackId) {
  if (!active || (trackId && active.trackId !== String(trackId))) return;
  checkpoint(); clearStartTimer(); pendingSeek = null;
  suppressErrors = true; manager.stop(); suppressErrors = false;
  active.playing = false; active.loading = false; active.stopped = true; active.access = null; active.source = ''; emit();
}
function seek(position) {
  if (!active || !manager || active.accountId !== accountId()) return false;
  if (active.mode === 'full' && !fresh(active.access)) { pause(); return false; }
  const max = active.mode === 'preview' ? Math.min(active.duration, active.previewLimit - 0.25) : active.duration;
  const target = Math.max(0, Math.min(Number(position) || 0, max));
  active.position = target; active.completed = false;
  if (active.loading && !(Number(manager.duration) > 0)) pendingSeek = target;
  else { pendingSeek = null; manager.seek(target); }
  checkpoint(); emit(); return true;
}
function setRate(value) { if (manager && active) { manager.playbackRate = value; active.playbackRate = value; emit(); } }
function subscribe(fn) { listeners.add(fn); fn(snapshot()); return () => listeners.delete(fn); }
function getAccess(trackId) { return active && active.trackId === String(trackId) && active.accountId === accountId() ? active.access : null; }
function onHide() {
  foreground = false;
  checkpoint();
  // Unverified/long previews cannot rely on JS timers after the app is suspended.
  if (active && active.mode === 'preview' && !active.previewVerified) pause();
}
function onShow() {
  foreground = true;
  if (active && active.accountId !== accountId()) { stop(); active = null; emit(); return; }
  if (manager && active) {
    ready();
    if (!active.completed && !active.stopped && !active.error && pendingSeek === null && Number.isFinite(Number(manager.currentTime))) active.position = Number(manager.currentTime);
    active.playing = !manager.paused && !active.completed && !active.error;
    if (active.playing) { active.loading = false; clearStartTimer(); }
    checkpoint(); emit();
  }
}
module.exports = { engine, play, pause, stop, seek, setRate, subscribe, snapshot, checkpoint, getProgress, getAccess, onHide, onShow, versionOf };
