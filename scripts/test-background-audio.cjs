const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../utils/audio-player.js'), 'utf8');
const KEY = 'sy_mp_' + 'audio_progress_v1';
function harness(storage = new Map()) {
  const events = {};
  const calls = [];
  const timers = new Map();
  let nextTimer = 0;
  let src = '';
  let user = { id: 'alice' };
  const app = { globalData: { auth: {} } };
  const audio = { currentTime: 0, duration: 300, paused: true,
    play() { calls.push(['play']); this.paused = false; events.Play(); },
    pause() { calls.push(['pause']); this.paused = true; events.Pause(); },
    stop() { calls.push(['stop']); this.paused = true; this.currentTime = 0; events.Stop(); },
    seek(position) { calls.push(['seek', position]); this.currentTime = position; }
  };
  ['Play', 'Pause', 'Stop', 'Waiting', 'TimeUpdate', 'Canplay', 'Ended', 'Error'].forEach((name) => { audio['on' + name] = (fn) => { events[name] = fn; }; });
  Object.defineProperty(audio, 'src', { get: () => src, set(value) {
    src = value; calls.push(['src', value]); audio.currentTime = audio.startTime || 0;
    if (h.autoReady) events.Canplay();
    if (h.autoPlay) audio.play();
  } });
  let created = 0;
  const wx = { getBackgroundAudioManager() { created++; return audio; },
    getStorageSync(key) { return key === 'sy_mp_user' ? user : storage.get(key); },
    setStorageSync(key, value) { storage.set(key, JSON.parse(JSON.stringify(value))); }
  };
  const module = { exports: {} };
  const h = { audio, calls, storage, events, timers, autoReady: true, autoPlay: true, setUser(value) { user = value; }, created: () => created };
  vm.runInNewContext(source, { module, wx, getApp: () => app, Date,
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; }, clearTimeout(id) { timers.delete(id); }
  });
  h.player = module.exports;
  h.tick = (position) => { audio.currentTime = position; events.TimeUpdate(); };
  return h;
}
const track = { id: 'track-1', title: 'A guide', durationSeconds: 300, audioVersion: 'v1' };
const access = () => ({ access: 'full', fullUrl: 'https://fixture.invalid/full?signature=private', fullUrlValidUntil: Date.now() + 60000 });
const full = (extra = {}) => ({ track, mode: 'full', access: access(), ...extra });
const preview = (extra = {}) => ({ track, mode: 'preview', source: 'https://fixture.invalid/preview-60.m4a', previewSeconds: 60, ...extra });

const h = harness(); const p = h.player;
assert.equal(h.created(), 0, 'import and subscribe do not create an engine');
let notifications = 0;
const unsubscribe = p.subscribe(() => notifications++);
assert(p.play(full()));
assert.equal(h.created(), 1);
h.tick(75); p.pause();
const sourcesBeforeResume = h.calls.filter(([name]) => name === 'src').length;
assert(p.play(full()));
assert.equal(h.calls.filter(([name]) => name === 'src').length, sourcesBeforeResume, 'same valid source resumes without reassignment');
assert.equal(h.audio.currentTime, 75);
p.onHide(); h.audio.currentTime = 120; p.onShow();
assert.equal(p.snapshot().position, 120, 'foreground reconciles progress after background without time callbacks');
assert.equal(p.snapshot().playing, true);
const beforeUnsubscribe = notifications; unsubscribe(); h.tick(125); assert.equal(notifications, beforeUnsubscribe);
p.checkpoint();
const encoded = JSON.stringify([...h.storage.values()]);
assert(!encoded.includes('signature') && !encoded.includes('https:') && !encoded.includes('token'), 'storage contains no signed URLs or tokens');
const h2 = harness(h.storage); const p2 = h2.player;
assert.equal(p2.getProgress(track, 'full').position, 125);
assert.equal(h2.created(), 0, 'reopening only reads checkpoint and never auto-plays');
h2.autoReady = false;
assert(p2.play(full()));
assert.equal(h2.calls.filter(([name]) => name === 'seek').length, 0, 'wait for a playable resource before seeking');
h2.events.Canplay(); assert(h2.calls.some(([name, seconds]) => name === 'seek' && seconds === 125));
const refreshed = access(); refreshed.fullUrl += '-renewed';
p2.pause(); assert(p2.play(full({ access: refreshed })));
assert.equal(p2.snapshot().position, 125, 'a changed signature retains the checkpoint');
assert.equal(h2.created(), 1);

const otherTrack = { ...track, id: 'track-2' };
p2.play(full({ track: otherTrack })); h2.events.Canplay(); h2.tick(35); p2.checkpoint();
assert.equal(p2.getProgress(track, 'full').position, 125);
assert.equal(p2.getProgress(otherTrack, 'full').position, 35);
h2.audio.duration = 60; p2.play(preview()); h2.events.Canplay(); h2.tick(12); p2.checkpoint();
assert.equal(p2.getProgress(track, 'preview').position, 12);
assert.equal(p2.getProgress(track, 'full').position, 125, 'preview never overwrites full progress');
p2.seek(250); assert(h2.audio.currentTime < 60, 'preview seek cannot enter the full recording');
p2.onHide(); assert.equal(p2.snapshot().playing, true, 'confirmed cropped preview can continue in background');
p2.onShow(); h2.events.Ended();
assert.equal(p2.getProgress(track, 'preview').completed, true);
assert.equal(p2.play(preview()), false, 'a completed recording never silently restarts');
assert(p2.play(preview({ restart: true })), 'explicit replay starts at zero');
assert.equal(p2.snapshot().position, 0);
h2.audio.duration = 300; p2.play(full()); h2.events.Canplay(); h2.tick(299); h2.events.Ended();
assert.equal(p2.getProgress(track, 'full').completed, true);
assert.equal(p2.getProgress(track, 'full').position, 300);
const h3 = harness(h2.storage);
assert.equal(h3.player.getProgress(track, 'full').completed, true);
assert.equal(h3.created(), 0);
assert.equal(h3.player.play(full()), false);
assert(h3.player.play(full({ restart: true })));

assert.equal(h3.player.play(full({ access: null })), false);
assert.equal(h3.player.play(full({ access: { ...access(), access: 'preview' } })), false);
assert.equal(h3.player.play(full({ access: { ...access(), fullUrlValidUntil: 0 } })), false);
assert.equal(h3.player.play(full({ access: { ...access(), fullUrlValidUntil: Date.now() - 1 } })), false);
assert(h3.player.play(full({ restart: true })));
h3.tick(90); h3.events.Error({ errMsg: 'HTTP 403' });
assert.equal(h3.player.snapshot().error, 'playback-failed');
assert.equal(h3.player.getAccess(track.id), null, 'media failure discards authorization');
assert.equal(h3.player.getProgress(track, 'full').position, 90);
h3.events.Ended(); h3.tick(0);
assert.equal(h3.player.getProgress(track, 'full').position, 90, 'late end/time events after failure cannot destroy the checkpoint');
assert.equal(h3.player.getProgress(track, 'full').completed, false);
h3.audio.duration = 60;
assert(h3.player.play(preview()), 'revoked membership can only select the preview resource');
assert(h3.player.snapshot().position < 60, 'full position is not reused after entitlement downgrade');
h3.setUser({ id: 'bob' }); h3.player.onShow();
assert.equal(h3.player.snapshot(), null);
assert.equal(h3.player.getProgress(track, 'full'), null, 'account histories are isolated');
h3.setUser({ id: 'alice' });
assert.equal(h3.player.getProgress({ ...track, audioVersion: 'v2' }, 'full'), null, 'new content version does not inherit an old checkpoint');

const unknown = harness(); unknown.audio.duration = 0; unknown.player.play(preview()); unknown.player.onHide();
assert.equal(unknown.player.snapshot().playing, false, 'unknown preview duration cannot play in background');
const tooLong = harness(); tooLong.player.play(preview());
assert.equal(tooLong.player.snapshot().error, 'preview-not-clipped', 'a full-length resource passed as a preview fails closed');
assert.equal(tooLong.audio.paused, true);
const absent = harness(); absent.autoPlay = false; absent.player.play(full());
const timeout = [...absent.timers.values()].find((entry) => entry.ms === 10000); timeout.fn();
assert.equal(absent.player.snapshot().error, 'start-timeout');
const stalled = harness(); stalled.player.play(full());
const stalledTimeout = [...stalled.timers.values()].find((entry) => entry.ms === 10000); stalledTimeout.fn();
assert.equal(stalled.player.snapshot().error, 'start-timeout', 'an early play event without media progress still times out');
const reentrant = harness(); reentrant.player.play(full());
reentrant.audio.stop = () => reentrant.events.Error({ errMsg: 'stop interrupted' });
reentrant.events.Error({ errMsg: 'real error' });
assert.equal(reentrant.player.snapshot().error, 'playback-failed', 'stop errors cannot recurse');

for (const bad of [null, [], 'broken', 8, { bad: { position: -1 } }, { bad: { position: 20, duration: 10 } }]) {
 const corrupt = harness(new Map([[KEY, bad]]));
 assert.equal(corrupt.player.getProgress(track, 'full'), null);
 assert(corrupt.player.play(full())); corrupt.tick(5); corrupt.player.checkpoint();
 assert.equal(corrupt.player.getProgress(track, 'full').position, 5, 'corrupt storage cannot prevent a valid new checkpoint');
}
const partial = harness(h.storage);
const all = partial.storage.get(KEY);
const firstKey = Object.keys(all).find((key) => all[key].trackId === track.id && all[key].mode === 'full');
assert(firstKey); delete all[firstKey].completed;
assert.equal(partial.player.getProgress(track, 'full'), null, 'missing required fields are rejected');
const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../app.json'), 'utf8'));
assert.deepEqual(config.requiredBackgroundModes, ['audio']);
for (const page of ['pages/audio/detail.js', 'pages/index/index.js']) {
 const js = fs.readFileSync(path.join(__dirname, '..', page), 'utf8');
 assert(!js.includes('createInnerAudioContext'), page + ' uses the shared background engine');
}
console.log('PASS: one background engine, hide/show and detached UI, stable src resume, durable/versioned/account-isolated progress, mode boundaries, completion/replay, expired and revoked access, cropped-preview guard, corruption and timeout/error recovery');
