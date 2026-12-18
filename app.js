// 希腊旅行管家 · 小程序全局逻辑
// 生产默认使用官网接口；本地联调时可替换为测试环境地址。
const API_BASE = 'https://sy-greece.com';
const i18n = require('./utils/i18n');
const audioPlayer = require('./utils/audio-player');
const audioAccess = require('./utils/audio-access');

App({
  onLaunch() {
    this.globalData.locale = i18n.getLocale();
    this.globalData.countryId = wx.getStorageSync('sy_mp_country_id') || 'greece';
    this.globalData.auth.accessToken = wx.getStorageSync('sy_mp_access_token') || '';
    this.globalData.auth.user = wx.getStorageSync('sy_mp_user') || null;
  },
  pauseAudioForVideo() {
    audioPlayer.pause();
  },
  onHide() {
    audioPlayer.onHide();
  },
  onShow() {
    audioPlayer.onShow();
    // Recheck full access even if the listener returns to a different page.
    const state = audioPlayer.snapshot();
    const previousAccess = state && audioPlayer.getAccess(state.trackId);
    if (state && state.mode === 'full' && previousAccess) {
      const requestId = this._audioAuthRequestId = (this._audioAuthRequestId || 0) + 1;
      audioAccess.getAccess(state.trackId, (ok, access) => {
        const current = audioPlayer.snapshot();
        if (requestId !== this._audioAuthRequestId || !current || current.accountId !== state.accountId || current.trackId !== state.trackId || audioPlayer.getAccess(state.trackId) !== previousAccess) return;
        if (!ok || !access || access.access !== 'full' || !access.fullUrl || !Number.isFinite(access.fullUrlValidUntil) || Date.now() >= access.fullUrlValidUntil - 5000) audioPlayer.stop(state.trackId);
      });
    }
    // 小程序回到前台时让内容缓存失效，后台改动（导游/目的地/路线等）下次进入页面即同步。
    try {
      const content = require('./data/content');
      if (content && typeof content.invalidate === 'function') content.invalidate();
    } catch (e) { /* 内容模块尚未加载则忽略 */ }
  },
  globalData: {
    apiBase: API_BASE,
    plannerPaymentTestMode: false,
    auth: {
      accessToken: '',
      user: null
    },
    contentSettings: {},
    pendingAudioAlbum: null,
    pendingLeadType: '',
    locale: 'zh-CN',
    countryId: 'greece',
    brand: '希腊旅行管家',
    brandEn: 'Greece Travel Butler',
    site: 'sy-greece.com',
    consultant: {
      name: 'Elena · 希腊行程顾问',
      wechat: 'SY-Greece-Service',
      slogan: '只为一生美好回忆'
    }
  }
});
