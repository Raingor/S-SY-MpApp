// 独立视频内页的嵌入式播放器/购买区（沿用旧组件名）；不再使用浮层。
const auth = require('../../utils/auth');
const paid = require('../../utils/paid-content');
const guideVideo = require('../../utils/guide-video');
const i18n = require('../../utils/i18n');

// 年会员专属内容：服务端用 ANNUAL_MEMBERSHIP_REQUIRED / MEMBERSHIP_REQUIRED 等 reason 拒绝播放，统一按 MEMBER 识别。
function isMemberLock(reason) {
  return /MEMBER/i.test(String(reason || ''));
}

Component({
  properties: {
    video: {
      type: Object,
      value: null,
      observer(value) {
        this._requestId = (this._requestId || 0) + 1;
        this._video = value;
        if (!value) return this.setData({ state: 'idle', reloading: false, playUrl: '', access: null });
        this._videoPosition = 0;
        this.setData({
          i18n: i18n.getMessages(), state: 'loading', reloading: false, price: '', purchaseLoading: false, authLoading: false, simulationLoading: false,
          playUrl: '', access: null, position: 0, order: null,
          displayTitle: value.displayTitle || value.title || '',
          displayDescription: value.displayDescription || value.description || '',
          cover: value.cover || ''
        });
        this.reload();
      }
    },
    // 景区讲解可单独购买；人文影集（漫游希腊）随年会员观看，不出现购买入口。
    purchaseAllowed: {
      type: Boolean,
      value: true
    }
  },
  data: { i18n: i18n.getMessages(), state: 'idle', price: '', purchaseLoading: false, authLoading: false, simulationLoading: false, playUrl: '', position: 0, order: null, displayTitle: '', displayDescription: '', cover: '' },
  lifetimes: {
    detached() { this._requestId = (this._requestId || 0) + 1; }
  },
  pageLifetimes: {
    hide() {
      const context = wx.createVideoContext && wx.createVideoContext('guide-video', this);
      if (context && context.pause) context.pause();
    }
  },
  methods: {
    onMediaPlay() {
      const app = getApp();
      if (app.pauseAudioForVideo) app.pauseAudioForVideo();
    },
    setAccessState(next) {
      this.setData(next);
      this.triggerEvent('accesschange', { state: next.state, videoId: this._video && this._video.id });
    },
    play() {
      if (this.data.state !== 'ready') return;
      if (!this.data.access || this.data.access.validUntil <= Date.now()) {
        this.setData({ position: this._videoPosition || 0 });
        return this.reload();
      }
      const context = wx.createVideoContext && wx.createVideoContext('guide-video', this);
      if (context && context.play) context.play();
    },
    reload() {
      const video = this._video || this.properties.video;
      if (!video || this.data.reloading) return;
      const requestId = (this._requestId || 0) + 1;
      this._requestId = requestId;
      this.setAccessState({ state: 'loading', reloading: true, playUrl: '' });
      guideVideo.fetchAccess(video, (ok, result) => {
        if (requestId !== this._requestId) return;
        if (!ok || !result) return this.setAccessState({ state: 'error', reloading: false });
        if (result.access === 'full' && result.playUrl && result.validUntil > Date.now()) {
          return this.setAccessState({ state: 'ready', reloading: false, access: result, playUrl: result.playUrl });
        }
        if (result.access === 'locked' && result.reason === 'MINIPROGRAM_LOGIN_REQUIRED') {
          return this.setAccessState({ state: 'login', reloading: false, access: result });
        }
        // 人文影集（漫游希腊）为年会员权益：锁定且非登录/单独购买原因时给出开通入口，绝不提示购买。
        if (result.access === 'locked' && (isMemberLock(result.reason) || (this.properties.purchaseAllowed === false && result.reason === 'VIDEO_PURCHASE_REQUIRED'))) {
          return this.setAccessState({ state: 'member', reloading: false, access: result });
        }
        if (result.access === 'locked' && result.reason === 'VIDEO_PURCHASE_REQUIRED' && result.product && this.properties.purchaseAllowed !== false) {
          return this.setAccessState({ state: 'purchase', reloading: false, access: result, price: guideVideo.priceDisplay(result.product) });
        }
        this.setAccessState({ state: 'error', reloading: false });
      });
    },
    onLogin() {
      if (this.data.authLoading) return;
      this.setData({ authLoading: true });
      const requestId = this._requestId;
      auth.login((loggedIn) => {
        if (requestId !== this._requestId) return;
        this.setData({ authLoading: false });
        if (loggedIn) this.reload();
      });
    },
    onMember() {
      wx.navigateTo({ url: '/pages/membership/shop' });
    },
    onBuy() {
      const video = this._video || this.properties.video;
      if (!video || this.data.purchaseLoading) return;
      this.setData({ purchaseLoading: true });
      const requestId = this._requestId;
      paid.createOrder('guideVideo', video.id, (created, result) => {
        if (requestId !== this._requestId) return;
        const code = result && result.code;
        if (code === 'PAYMENT_CANCELLED') return this.setData({ purchaseLoading: false });
        if (result && result.pendingSimulation) {
          return this.setAccessState({ state: 'simulation', purchaseLoading: false, order: result.order || null });
        }
        if (!created) {
          wx.showModal({ title: i18n.getMessages().submitFailed, content: (result && (result.error || result.message)) || i18n.getMessages().heritage.guideVideoUnavailable, confirmText: i18n.getMessages().know, showCancel: false });
          return this.setData({ purchaseLoading: false });
        }
        // 支付成功/待确认都重新鉴权：服务端是唯一权益来源。
        this.setData({ purchaseLoading: false });
        this.reload();
      });
    },
    onSimulation(event) {
      const order = this.data.order;
      if (!order || !order.id || this.data.simulationLoading) return;
      this.setData({ simulationLoading: true });
      const requestId = this._requestId;
      paid.simulateOrderResult(order.id, event.currentTarget.dataset.outcome, () => {
        if (requestId !== this._requestId) return;
        this.setData({ simulationLoading: false });
        this.reload();
      });
    },
    // 签名 URL 过期或播放失败：记住断点重新鉴权，换新 URL 后从原位置续播。
    onTimeUpdate(event) {
      this._videoPosition = Math.floor(Number(event.detail && event.detail.currentTime) || 0);
    },
    onError() {
      if (this.data.state !== 'ready') return;
      this.setData({ position: this._videoPosition || 0 });
      this.reload();
    },
    close() {
      if (this.data.state === 'ready') {
        const context = wx.createVideoContext && wx.createVideoContext('guide-video', this);
        if (context) context.stop();
      }
      this.triggerEvent('close');
    }
  }
});
