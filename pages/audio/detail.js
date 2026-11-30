const content = require('../../data/content');
const i18n = require('../../utils/i18n');
const accessApi = require('../../utils/audio-access');
const player = require('../../utils/audio-player');
const paid = require('../../utils/paid-content');
const guideVideo = require('../../utils/guide-video');
const auth = require('../../utils/auth');
const { goBack } = require('../../utils/navigation');
const { buildShareCard } = require('../../utils/share');

function localized(item, key, locale) {
  const suffix = locale === 'en' ? 'En' : locale === 'zh-TW' ? 'Tw' : '';
  return item && (item[key + suffix] || item[key]) || '';
}
function duration(value) { const seconds = Number(value); return Number.isFinite(seconds) && seconds > 0 ? `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}` : ''; }
function formatTime(value) { const seconds = Math.max(0, Math.floor(Number(value) || 0)); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`; }
function fullActionText(track, access, messages) {
  const heritage = messages && messages.heritage || {};
  const paidContent = messages && messages.paidContent || {};
  if (access && access.access === 'full') return heritage.full || '';
  return paidContent.member || heritage.unlockRequired || '';
}

// 所有已发布内容统一由年会员解锁，兼容旧内容的 unlockMode 字段。
function unlockProducts() { return ['annualMembership']; }
function productAvailable(product) { return paid.annualProductAvailable(product); }
function unlockExplanation(copy) { return copy.memberDesc || ''; }

Page({
  data: {
    statusBarHeight: 20, locale: 'zh-CN', i18n: i18n.getMessages(), title: '', description: '', cover: '',
    track: null, point: null, pointTracks: [], access: null, accessError: false, accessLoading: false, unavailable: false,
    loading: true, playing: false, audioLoading: false, previewEnded: false, currentSeconds: 0, currentTime: '0:00', remainingTime: '0:00', durationSeconds: 0, progressPercent: 0, playbackRate: 1,
    fullPlayback: false, resumeAvailable: false, completed: false, fullActionText: '', paidConfig: null, purchaseLoading: false, pendingOrder: null, simulation: false, demoMode: false, demoCategory: 'online',
    showUnlockPaywall: false, paywallLoading: false, unlockOptions: [], unlockExplanation: '',
    guideVideos: [], videoOpen: null, mapZoomOpen: false, mapZoomImage: '',
    paywallAuthState: 'checking', paywallAuthLoading: false, paywallAuthError: ''
  },
  onShareAppMessage() {
    const params = this.params || {};
    const query = ['attractionId', 'pointId', 'trackId', 'albumId', 'episodeId', 'category'].filter((key) => params[key]).map((key) => key + '=' + encodeURIComponent(params[key])).join('&');
    return buildShareCard('/pages/audio/detail' + (query ? '?' + query : ''), this);
  },
  onLoad(options) {
    const windowInfo = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this.setData({ statusBarHeight: windowInfo.statusBarHeight || 20 });
    this._visible = true;
    this.params = options || {};
    this.params.attractionId = this.params.attractionId || '';
    this.params.pointId = this.params.pointId || '';
    this.params.trackId = this.params.trackId || '';
    this.params.albumId = this.params.albumId || '';
    this.params.episodeId = this.params.episodeId || '';
    this.autoPlayRequested = this.params.autoplay === '1';
    this.params.category = ['expert', 'route'].includes(this.params.category) ? this.params.category : 'online';
    this.loadData();
  },
  ensureAudioContext() {
    this.audio = player.engine();
    this._bindPlayer();
    return this.audio;
  },
  _bindPlayer() {
    if (this._unsubscribePlayer || this._visible === false) return;
    this._unsubscribePlayer = player.subscribe((state) => this._applyPlayerState(state));
  },
  _applyPlayerState(state) {
    const track = this.data.track;
    if (!track) return;
    if (!state || state.trackId !== String(track.id) || state.version !== player.versionOf(track)) {
      this.setData({ playing: false, audioLoading: false });
      return;
    }
    const seconds = state.position || 0;
    const total = Number(track.durationSeconds) || state.duration || 0;
    const access = state.error ? null : player.getAccess(track.id);
    this.setData({ playing: state.playing, audioLoading: state.loading, fullPlayback: state.mode === 'full' && !state.error && Boolean(access && access.access === 'full'), access: access || (state.mode === 'preview' && !state.error ? this.data.access : null), accessError: Boolean(state.error), currentSeconds: Math.floor(seconds), currentTime: formatTime(seconds), remainingTime: formatTime(Math.max(0, total - seconds)), progressPercent: total ? Math.min(100, seconds / total * 100) : 0, playbackRate: state.playbackRate, completed: state.completed, resumeAvailable: seconds > 0 && !state.completed, previewEnded: state.mode === 'preview' && state.completed });
    if (state.error && this._lastPlayerError !== state.error) {
      this._lastPlayerError = state.error;
      wx.showToast({ title: state.error === 'preview-not-clipped' ? this.data.i18n.heritage.previewUnavailable : this.data.i18n.heritage.networkFailed, icon: 'none' });
    }
    if (!state.error) this._lastPlayerError = '';
    if (state.mode === 'preview' && state.completed && !this.data.showUnlockPaywall) this.openUnlockPaywall();
  },
  _restorePlayerState() {
    this._bindPlayer();
    const track = this.data.track;
    if (!track) return;
    const state = player.snapshot();
    if (state && state.trackId === String(track.id) && state.version === player.versionOf(track)) return this._applyPlayerState(state);
    const saved = player.getProgress(track, 'full') || player.getProgress(track, 'preview');
    const seconds = saved ? saved.position : 0;
    const total = Number(track.durationSeconds) || (saved && saved.duration) || 0;
    this.setData({ playing: false, audioLoading: false, fullPlayback: false, completed: Boolean(saved && saved.completed), resumeAvailable: seconds > 0 && !saved.completed, currentSeconds: Math.floor(seconds), currentTime: formatTime(seconds), remainingTime: formatTime(Math.max(0, total - seconds)), progressPercent: total ? Math.min(100, seconds / total * 100) : 0 });
  },
  _stopAudio() {
    player.stop(this.data.track && this.data.track.id);
  },
  onShow() {
    this._visible = true;
    player.onShow();
    i18n.apply(this);
    this._restorePlayerState();
    if (this._hasShown) this.loadData();
    else this.localize();
    this._hasShown = true;
    const state = player.snapshot();
    if (state && this.data.track && state.trackId === String(this.data.track.id) && state.mode === 'full' && !state.error) this.refreshAccess();
  },
  onHide() {
    this._visible = false;
    player.checkpoint();
    if (this._unsubscribePlayer) this._unsubscribePlayer();
    this._unsubscribePlayer = null;
  },
  onUnload() {
    this.onHide();
    this._unloaded = true;
    this._accessRequestId = (this._accessRequestId || 0) + 1;
    this._accessWaiters = [];
  },
  stop() { this._stopAudio(); this.setData({ playing: false, audioLoading: false, fullPlayback: false, currentSeconds: 0, currentTime: '0:00', remainingTime: formatTime(this.data.durationSeconds), progressPercent: 0, access: null, completed: false, resumeAvailable: false }); },
  openUnlockPaywall() {
    this._paywallAuthRequestId = (this._paywallAuthRequestId || 0) + 1;
    const authRequestId = this._paywallAuthRequestId;
    this.setData({ showUnlockPaywall: true, paywallLoading: true, unlockOptions: [], paywallAuthState: 'checking', paywallAuthLoading: false, paywallAuthError: '' });
    auth.getUserState((loggedIn, user) => {
      if (authRequestId !== this._paywallAuthRequestId || !this.data.showUnlockPaywall) return;
      this.setData({ paywallAuthState: loggedIn ? (user && user.phoneBound ? 'ready' : 'phone') : 'login' });
    });
    paid.fetchConfig((ok, config) => {
      if (authRequestId !== this._paywallAuthRequestId || !this.data.showUnlockPaywall) return;
      const choices = unlockProducts();
      const messages = this.data.i18n.paidContent || {};
      const products = ok && config && config.products || {};
      const unlockOptions = choices.filter((product) => productAvailable(products[product]))
        .map((product) => ({
          product,
          title: messages.memberAnnual || messages.member,
          description: messages.memberDesc,
          priceDisplay: paid.productPriceDisplay(products[product]),
          featured: product === 'annualMembership'
        }));
      this.setData({ paywallLoading: false, unlockOptions, unlockExplanation: unlockExplanation(messages), paidConfig: ok ? config : null, simulation: Boolean(ok && config && config.simulation) });
    });
  },
  onUnlockPaywallClose() {
    this._paywallAuthRequestId = (this._paywallAuthRequestId || 0) + 1;
    this.setData({ showUnlockPaywall: false });
  },
  onUnlockOptionTap(e) {
    const product = e.currentTarget.dataset.product;
    if (!this.data.unlockOptions.some((item) => item.product === product) || this.data.purchaseLoading) return;
    if (this.data.paywallAuthState === 'checking' || this.data.paywallAuthState === 'login') return this.setData({ paywallAuthState: 'login' });
    if (this.data.paywallAuthState === 'phone') return;
    this.setData({ showUnlockPaywall: false });
    this.onUnlock(product);
  },
  onPaywallLogin() {
    if (this.data.paywallAuthLoading) return;
    this._paywallAuthRequestId = (this._paywallAuthRequestId || 0) + 1;
    const authRequestId = this._paywallAuthRequestId;
    this.setData({ paywallAuthLoading: true, paywallAuthError: '' });
    auth.login((ok, user, message) => {
      if (authRequestId !== this._paywallAuthRequestId || !this.data.showUnlockPaywall) return;
      this.setData({
        paywallAuthLoading: false,
        paywallAuthState: ok ? (user && user.phoneBound ? 'ready' : 'phone') : 'login',
        paywallAuthError: ok ? '' : (message || this.data.i18n.profile.loginFailed)
      });
    });
  },
  onPaywallGetPhoneNumber(e) {
    const code = e.detail && e.detail.code;
    if (!code || !/^getPhoneNumber:ok/.test(e.detail.errMsg || '')) {
      return this.setData({ paywallAuthError: this.data.i18n.validation.phoneAuthRequired });
    }
    if (this.data.paywallAuthLoading) return;
    this._paywallAuthRequestId = (this._paywallAuthRequestId || 0) + 1;
    const authRequestId = this._paywallAuthRequestId;
    this.setData({ paywallAuthLoading: true, paywallAuthError: '' });
    auth.bindPhone(code, (ok, user, message) => {
      if (authRequestId !== this._paywallAuthRequestId || !this.data.showUnlockPaywall) return;
      this.setData({
        paywallAuthLoading: false,
        paywallAuthState: ok && user && user.phoneBound ? 'ready' : 'phone',
        paywallAuthError: ok ? '' : (message || this.data.i18n.profile.phoneBindFailed)
      });
    });
  },
  noop() {},
  onBack() {
    this._accessRequestId = (this._accessRequestId || 0) + 1;
    player.checkpoint();
    this.setData({ accessLoading: false, videoOpen: null });
    goBack();
  },

  // ===== 游览攻略视频：列表入口；播放/购买逻辑在 guide-video-sheet 组件 =====
  onGuideVideoTap(event) {
    const id = event.currentTarget.dataset.id;
    const video = this.data.guideVideos.find((item) => String(item.id) === String(id));
    if (!video || this.data.videoOpen) return;
    // 与音频播放互斥：先暂停当前音频，再进入视频介绍/节目页。
    player.pause();
    wx.navigateTo({ url: '/pages/video/detail?id=' + encodeURIComponent(video.id) + '&attractionId=' + encodeURIComponent(video.attractionId) });
  },

  onGuideVideoClose() {
    this.setData({ videoOpen: null });
  },

  // 未购显示锁标（年会员不自动含视频）；资格最终以 access=full 为准。
  markGuideVideoPurchases() {
    if (!this.data.guideVideos.length) return;
    paid.fetchEntitlements((ok, entitlements) => {
      if (!ok || !this.data.guideVideos.length) return;
      this.setData({ guideVideos: this.data.guideVideos.map((item) => ({ ...item, purchased: guideVideo.isPurchased(entitlements, item.id) })) });
    });
  },

  loadData() {
    this._accessRequestId = (this._accessRequestId || 0) + 1;
    this._accessWaiters = [];
    const requestId = this._contentRequestId = (this._contentRequestId || 0) + 1;
    this.setData({ loading: true, unavailable: false, accessError: false, accessLoading: false, demoMode: false, showUnlockPaywall: false, paywallLoading: false, unlockOptions: [] });
    content.loadContent((data, state) => {
      if (this._unloaded || requestId !== this._contentRequestId) return;
      let track = null; let point = null; let pointTracks = []; let spot = null;
      this.albumCover = '';
      if (this.params.albumId || this.params.episodeId) {
        if (this.params.albumId && this.params.episodeId && state && state.source === 'remote') {
          const album = content.getAudioAlbums(data).find((item) => String(item.id) === String(this.params.albumId));
          this.album = album || null;
          this.albumCover = album && album.cover || '';
          track = album && (album.episodes || []).find((item) => String(item.id) === String(this.params.episodeId) &&
            String(item.albumId) === String(album.id) && item.category === 'heritage' && !item.attractionId && item.previewUrl && item.isDemo !== true);
        }
      } else {
        spot = state && state.source === 'remote' && state.status === 'ready' ? content.getAttraction(this.params.attractionId, data) : null;
        point = spot && (spot.exhibits || []).find((item) => String(item.id) === String(this.params.pointId));
        if (spot && state && state.source === 'remote') {
          const belongsToSpot = (item) => String(item.attractionId) === String(spot.id) &&
            ['route', 'online', 'expert'].includes(item.category) && !item.albumId;
          pointTracks = point ? (spot.audioGuides || []).filter((item) => belongsToSpot(item) && item.category === this.params.category && String(item.exhibitId) === String(point.id) && item.previewUrl && item.isDemo !== true) : [];
          track = this.params.trackId
            ? (spot.audioGuides || []).find((item) => belongsToSpot(item) && String(item.id) === String(this.params.trackId) && (item.isDemo === true || item.previewUrl))
            : pointTracks[0] || null;
          if (track && this.params.pointId && String(track.exhibitId) !== String(this.params.pointId)) track = null;
          if (track && !point && track.exhibitId) point = (spot.exhibits || []).find((item) => String(item.id) === String(track.exhibitId)) || null;
        }
      }
      if (track && track.attractionId && !this.params.attractionId) this.params.attractionId = track.attractionId;
      this.spot = spot;
      const demoMode = Boolean(track && track.isDemo === true);
      this.setData({ track: track || null, point: point || null, pointTracks: pointTracks.map((item) => ({ ...item, displayTitle: localized(item, 'title', this.data.locale) })), loading: false, unavailable: !track || !track.id, demoMode, demoCategory: this.params.albumId ? 'heritage' : this.params.category });
      // 游览攻略视频按景点挂载：仅当前曲目所属景点有视频时展示入口。
      this.setData({ guideVideos: content.getGuideVideos(data, (track && track.attractionId) || this.params.attractionId).map((item) => ({ ...item, displayTitle: localized(item, 'title', this.data.locale), displayDescription: localized(item, 'description', this.data.locale), displayDuration: item.durationSeconds ? Math.max(1, Math.round(item.durationSeconds / 60)) + ' ' + this.data.i18n.heritage.minutes : '' })) });
      this.markGuideVideoPurchases();
      this.localize();
      this._restorePlayerState();
      if (this.autoPlayRequested) {
        this.autoPlayRequested = false;
        if (track && track.previewUrl && !demoMode && !this.data.resumeAvailable && !this.data.completed && this._visible !== false) this.playPreview();
      }
    }, true);
  },
  localize() {
    const { track, point, locale } = this.data;
    if (this.data.guideVideos.length) {
      this.setData({ guideVideos: this.data.guideVideos.map((item) => ({ ...item, displayTitle: localized(item, 'title', locale), displayDescription: localized(item, 'description', locale), displayDuration: item.durationSeconds ? Math.max(1, Math.round(item.durationSeconds / 60)) + ' ' + this.data.i18n.heritage.minutes : '' })) });
    }
    const location = point && point.location;
    const displayLocation = typeof location === 'string' ? location : [location && location.hall, location && location.floor].filter(Boolean).join(' · ');
    this.setData({
      title: localized(track && track.isDemo ? track : (point || track), track && track.isDemo ? 'title' : (point ? 'name' : 'title'), locale),
      description: localized(track && track.isDemo ? track : (point || track), 'description', locale),
      cover: (track && track.cover) || (point && point.image) || this.albumCover || (this.spot && this.spot.image) || '',
      fullActionText: fullActionText(track, this.data.access, this.data.i18n),
      unlockExplanation: unlockExplanation(this.data.i18n.paidContent || {}),
      duration: duration(track && track.durationSeconds),
      durationSeconds: Number(track && track.durationSeconds) || 0,
      remainingTime: formatTime(Math.max(0, (Number(track && track.durationSeconds) || 0) - this.data.currentSeconds)),
      pointTracks: (this.data.pointTracks || []).map((item) => ({ ...item, displayTitle: localized(item, 'title', locale) })),
      displayLocation,
      // 专辑节目页：显示该集简介（后台每集已录入），无则回退专辑简介。
      trackIntro: localized(track && track.description ? track : (this.album || null), 'description', locale)
    });
  },
  onPointTrackTap(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || !this.data.pointTracks.some((item) => String(item.id) === String(id))) return;
    this._accessRequestId = (this._accessRequestId || 0) + 1;
    this._accessWaiters = [];
    this.params.trackId = String(id);
    this.stop();
    const track = this.data.pointTracks.find((item) => String(item.id) === String(id));
    this.setData({ track, access: null, accessLoading: false, previewEnded: false, showUnlockPaywall: false, unlockOptions: [], fullActionText: fullActionText(track, null, this.data.i18n) });
    this.localize();
    this._restorePlayerState();
  },
  refreshAccess(onReady, preservePreviewTime) {
    const track = this.data.track;
    if (!track || !track.id || track.isDemo === true) return;
    if (this.data.accessLoading) {
      if (typeof onReady === 'function') {
        this._accessWaiters = this._accessWaiters || [];
        this._accessWaiters.push(onReady);
      }
      return;
    }
    this._accessWaiters = typeof onReady === 'function' ? [onReady] : [];
    const requestId = (this._accessRequestId || 0) + 1;
    this._accessRequestId = requestId;
    // Refresh authorization without clearing progress or restarting the engine.
    // 点击时重新请求签名；不复用可能过期的完整播放 URL。
    this.setData({ access: null, accessError: false, accessLoading: true });
    accessApi.getAccess(track.id, (ok, result, status) => {
      if (requestId !== this._accessRequestId || !this.data.track || String(this.data.track.id) !== String(track.id)) return;
      if (!ok) {
        const state = player.snapshot();
        if (state && state.trackId === String(track.id) && state.mode === 'full') player.stop(track.id);
        this.setData({ accessError: true, accessLoading: false, unavailable: status === 404, access: null });
        const waiters = this._accessWaiters || [];
        this._accessWaiters = [];
        waiters.forEach((waiter) => waiter(null));
        return;
      }
      const state = player.snapshot();
      if (state && state.trackId === String(track.id) && state.mode === 'full' && !this._fullUrlIsFresh(result)) player.stop(track.id);
      this.setData({ access: result, fullPlayback: Boolean(state && state.mode === 'full' && state.playing && this._fullUrlIsFresh(result)), accessLoading: false, unavailable: !result.previewUrl && !result.fullUrl, fullActionText: fullActionText(track, result, this.data.i18n) });
      const waiters = this._accessWaiters || [];
      this._accessWaiters = [];
      waiters.forEach((waiter) => waiter(result));
    });
  },
  onPlayerToggle() {
    if (this.data.audioLoading) return;
    if (this.data.playing && this.audio) {
      player.pause();
      return this.setData({ playing: false });
    }
    if (this.data.fullPlayback) return this.playFull();
    this.playPreview();
  },
  onFullAccessTap() {
    if (this.data.accessLoading || this.data.purchaseLoading) return;
    this.playFull();
  },
  onSeekChange(e) {
    if (!this.audio || !this.data.access || !this.data.track) return;
    const total = Number(this.data.durationSeconds) || 0;
    const previewLimit = Math.max(0, Number(this.data.access.previewSeconds) || Number(this.data.track.previewSeconds) || 60);
    const max = this.data.fullPlayback ? total : Math.min(total || previewLimit, Math.max(0, previewLimit - 1));
    const seconds = Math.min(max, Math.max(0, Number(e.detail.value) || 0));
    player.seek(seconds);
  },
  onSeekOffset(e) {
    if (!this.audio || !this.data.access || !this.data.track) return;
    const total = Number(this.data.durationSeconds) || 0;
    const previewLimit = Math.max(0, Number(this.data.access.previewSeconds) || Number(this.data.track.previewSeconds) || 60);
    const max = this.data.fullPlayback ? total : Math.min(total || previewLimit, Math.max(0, previewLimit - 1));
    const offset = Number(e.currentTarget.dataset.offset) || 0;
    const seconds = Math.min(max, Math.max(0, this.data.currentSeconds + offset));
    player.seek(seconds);
  },
  onSpeedTap() {
    const speeds = [1, 1.25, 1.5, 2];
    const index = speeds.indexOf(Number(this.data.playbackRate));
    const playbackRate = speeds[(index + 1) % speeds.length];
    player.setRate(playbackRate);
    this.setData({ playbackRate });
  },
  playPreview() {
    if (!this.data.track || this.data.demoMode || !this.data.track.previewUrl) return;
    if (this.data.playing && !this.data.fullPlayback) { player.pause(); return this.setData({ playing: false }); }
    const start = (access) => {
      if (!access) return;
      if (!access.previewUrl) return;
      if (access.access === 'full') {
        if (!this._fullUrlIsFresh(access)) return this._handleNoPlayableAccess();
        if (!access.fullUrl) return this._handleNoPlayableAccess();
        return this._playSource(access.fullUrl, true);
      }
      this._playSource(access.previewUrl, false);
    };
    const access = this.data.access;
    if (access && access.previewUrl && (access.access !== 'full' || this._fullUrlIsFresh(access))) return start(access);
    this.refreshAccess(start, true);
  },
  playFull() {
    if (!this.data.track || this.data.demoMode || !this.data.track.previewUrl) return;
    if (this.data.audioLoading) return;
    if (this.data.playing && this.data.fullPlayback) { player.pause(); return this.setData({ playing: false }); }
    const start = (access) => {
      if (!access) return;
      if (!access.fullUrl) return this.openUnlockPaywall();
      if (!this._fullUrlIsFresh(access)) return this._handleNoPlayableAccess();
      this._playSource(access.fullUrl, true);
    };
    const access = this.data.access;
    if (access && access.fullUrl && this._fullUrlIsFresh(access)) return start(access);
    this.refreshAccess(start);
  },
  _fullUrlIsFresh(access) {
    // fullUrlValidUntil 为 0/-1（服务端未给出有效 expiresIn 或非 full）视为不新鲜，重新回查 access。
    return Boolean(access && access.access === 'full' && access.fullUrl && Number.isFinite(access.fullUrlValidUntil) && Date.now() < access.fullUrlValidUntil - 5000);
  },
  _playSource(source, fullPlayback) {
    if (this._visible === false || this._unloaded) return;
    const access = this.data.access;
    const mode = fullPlayback ? 'full' : 'preview';
    const saved = player.getProgress(this.data.track, mode);
    const state = player.snapshot();
    const restart = Boolean((saved && saved.completed) || (state && state.trackId === String(this.data.track.id) && state.mode === mode && state.completed));
    this.ensureAudioContext();
    const started = player.play({ track: this.data.track, mode: fullPlayback ? 'full' : 'preview', source, access, title: this.data.title, cover: this.data.cover, previewSeconds: access && access.previewSeconds, playbackRate: this.data.playbackRate, restart });
    if (!started) this._handleNoPlayableAccess();
  },
  _handleNoPlayableAccess() {
    this.setData({ playing: false, audioLoading: false, accessError: true });
    wx.showToast({ title: this.data.i18n.heritage.networkFailed, icon: 'none' });
  },
  onUnlock(productChoice) {
    const access = this.data.access;
    if (!access) {
      const title = this.data.i18n.heritage.unlockRequired;
      return wx.showToast({ title, icon: 'none' });
    }
    const allowedProducts = unlockProducts();
    const product = typeof productChoice === 'string' ? productChoice : allowedProducts[0];
    if (!allowedProducts.includes(product)) return wx.showToast({ title: this.data.i18n.heritage.unlockRequired, icon: 'none' });
    const trackId = this.data.track && this.data.track.id;
    const stillCurrent = () => this.data.track && this.data.track.id === trackId && this.data.access && this.data.access.mode === access.mode;
    if (!auth.getAccessToken()) {
      this.setData({ showUnlockPaywall: true, paywallAuthState: 'login' });
      return;
    }
    auth.getUserState((loggedIn, user) => {
      if (!stillCurrent()) return;
      if (!loggedIn) return this.setData({ showUnlockPaywall: true, paywallAuthState: 'login' });
      if (!user || !user.phoneBound) return this.setData({ showUnlockPaywall: true, paywallAuthState: 'phone' });
      paid.fetchConfig((ok, config) => {
        if (!stillCurrent()) return;
        if (!ok || !config || !config.products || !productAvailable(config.products[product])) return wx.showToast({ title: this.data.i18n.paidContent.payUnavailable, icon: 'none' });
        this.setData({ paidConfig: config, simulation: Boolean(config.simulation) });
        this.createOrder(product);
      });
    });
  },
  createOrder(product) {
    if (this.data.purchaseLoading) return;
    if (!unlockProducts().includes(product)) return;
    this.setData({ purchaseLoading: true });
    const target = '';
    paid.createOrder(product, target, (ok, result) => {
      this.setData({ purchaseLoading: false });
      if (result && result.code === 'PAYMENT_CANCELLED') return;
      if (result && result.pendingSimulation && result.order) return this.setData({ pendingOrder: result.order });
      if (!ok) return wx.showToast({ title: this.data.i18n.submitFailed, icon: 'none' });
      this.refreshAccess();
      if (result && result.paymentStatus === 'pending') wx.showToast({ title: this.data.i18n.paidContent.paymentPending, icon: 'none' });
    });
  },
  onSimulationPay(e) {
    if (!this.data.simulation || !this.data.pendingOrder || this.data.purchaseLoading) return;
    this.setData({ purchaseLoading: true });
    paid.simulateOrderResult(this.data.pendingOrder.id, e.currentTarget.dataset.outcome, (ok) => {
      this.setData({ purchaseLoading: false, pendingOrder: null });
      if (!ok) return wx.showToast({ title: this.data.i18n.submitFailed, icon: 'none' });
      this.refreshAccess();
    });
  }
});
