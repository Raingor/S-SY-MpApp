// 城市介绍页（截图2：深色背景 + 拼贴 Mosaic + 统计 + 购买/查看双 CTA）
const app = getApp();
const content = require('../../data/content');
const { buildShareCard } = require('../../utils/share');
const { goBack } = require('../../utils/navigation');
const i18n = require('../../utils/i18n');
const auth = require('../../utils/auth');
const paid = require('../../utils/paid-content');
const cityCommerce = require('../../utils/city-commerce');

function cityInsideCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? String(value) : '';
}

// 内容卡标题只读 city.stats 实时统计。缺失时留空，不回退 ×、100 或手填的 museumCount／guidePointCount／audioMinutes。
function formatCityInsideKicker(city, locale) {
  const stats = city && city.stats;
  const attractionCount = cityInsideCount(stats && stats.attractionCount);
  const highlightCount = cityInsideCount(stats && stats.highlightCount);
  const audioMinutes = cityInsideCount(stats && stats.audioMinutes);
  if (attractionCount === '' || highlightCount === '' || audioMinutes === '') return '';
  const template = (i18n.getMessages(locale).contentPage || {}).cityInsideKicker || '';
  return template
    .replace(/\{attractionCount\}/g, attractionCount)
    .replace(/\{highlightCount\}/g, highlightCount)
    .replace(/\{audioMinutes\}/g, audioMinutes);
}

Page({
  data: {
    statusBarHeight: 20,
    locale: 'zh-CN',
    i18n: i18n.getMessages(),
    city: null,
    stats: [],
    cityInsideKicker: '',
    cityPriceDisplay: '',
    cityUnlocked: false,
    cityMember: false,
    cityPurchaseOptions: [],
    showCityPaywall: false,
    selectedCityProductTitle: '',
    purchaseLoading: false,
    simulationMode: false,
    pendingSimulationOrder: null
  },

  onLoad(options) {
    const sys = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    i18n.apply(this);
    this.cityId = String((options && options.id) || '').trim();
    const cities = content.getCities();
    const city = cities.find((item) => item.id === this.cityId) || null;
    if (city) this.applyCity(city, sys.statusBarHeight || 20);
    else this.setData({ city: null, stats: [], cityInsideKicker: '' });
    this.refreshCityCommerce();
    this.reload();
  },

  // 后台补录后进入或返回本页都重新拉取，避免内存缓存导致新城市/新统计不显示。
  reload() {
    content.loadContent((data) => {
      const fresh = content.getCities(data);
      const updated = fresh.find((item) => item.id === this.cityId) || null;
      if (updated) this.applyCity(updated);
      else this.setData({ city: null, stats: [], cityInsideKicker: '' });
      this.refreshCityCommerce();
    }, true);
  },

  onShow() {
    i18n.apply(this);
    if (this._hasShown) { this.reload(); this.refreshCityCommerce(); }
    this._hasShown = true;
  },

  applyCity(city, statusBarHeight) {
    const locale = this.data.locale || i18n.getLocale();
    const labels = locale === 'en' ? ['museums', 'guide points', 'audio minutes'] : (locale === 'zh-TW' ? ['座博物館', '個講解點', '分鐘語音'] : ['座博物館', '個講解點', '分鐘語音']);
    // 数字均来自后台 city 自定义字段；管理员留空的项直接不展示，避免 undefined/NaN。
    const rawValues = [city.museumCount, city.guidePointCount, city.audioMinutes];
    const stats = rawValues
      .map((value, index) => ({ value, label: labels[index] }))
      .filter((item) => item.value !== undefined && item.value !== null && String(item.value).trim() !== '')
      .map((item) => ({
        label: item.label,
        value: typeof item.value === 'number'
          ? (Number.isInteger(item.value) ? String(item.value).replace(/\B(?=(\d{3})+(?!\d))/g, ',') : String(item.value))
          : String(item.value)
      }));
    this.setData({
      statusBarHeight: statusBarHeight || this.data.statusBarHeight,
      city,
      stats,
      cityInsideKicker: formatCityInsideKicker(city, locale)
    });
  },

  refreshCityCommerce() {
    if (!this.cityId) return;
    const cityId = this.cityId;
    cityCommerce.loadCityState(cityId, (state) => {
      if (this.cityId !== cityId) return;
      this.setData({ cityPriceDisplay: state.priceDisplay, cityUnlocked: state.unlocked, cityMember: state.member, simulationMode: state.simulation, cityPurchaseOptions: cityCommerce.buildPurchaseOptions(state.products, this.data.city && this.data.city.name, this.data.i18n.contentPage) });
    });
  },

  onShareAppMessage() {
    const city = this.data.city;
    return buildShareCard('/pages/city/index?id=' + encodeURIComponent(city ? city.id : ''), this);
  },

  onBack() {
    goBack();
  },

  onBackToDestinations() {
    wx.switchTab({ url: '/pages/index/index' });
  },

  noop() {},

  // 了解导览讲解的不同之处
  onAboutGuide() {
    wx.showModal({
      title: '导览讲解的不同之处',
      content: '专业编写的图文与语音讲解，按景点逐层展开：先看亮点，再看参观指南，最后深入历史、神话与建筑。内容由常驻希腊的人文顾问编写，区别于机器翻译的景点介绍。',
      confirmText: '知道了',
      showCancel: false
    });
  },

  // 统一开通年会员，解锁全平台内容。
  onBuy() {
    const city = this.data.city;
    if (!city) return;
    if (this.data.cityUnlocked) return wx.showToast({ title: this.data.i18n.contentPage.cityUnlocked, icon: 'none' });
    if (this.data.purchaseLoading) return;
    const fallbackOptions = cityCommerce.buildPurchaseOptions({}, city.name, this.data.i18n.contentPage);
    this.setData({ showCityPaywall: true, pendingSimulationOrder: null, cityPurchaseOptions: this.data.cityPurchaseOptions.length ? this.data.cityPurchaseOptions : fallbackOptions });
    cityCommerce.loadCityState(city.id, (state) => {
      const cityPurchaseOptions = cityCommerce.buildPurchaseOptions(state.products, city.name, this.data.i18n.contentPage);
      this.setData({ cityPurchaseOptions, simulationMode: state.simulation });
    });
  },

  onCityProductTap(e) {
    const productType = e.currentTarget.dataset.product;
    if (!this.data.cityPurchaseOptions.some((item) => item.product === productType && item.available) || this.data.purchaseLoading) {
      return wx.showToast({ title: this.data.i18n.paidContent.payUnavailable, icon: 'none' });
    }
    auth.ensurePhoneBound(() => {
      const city = this.data.city;
      if (!city) return;
      const selectedOption = this.data.cityPurchaseOptions.find((item) => item.product === productType);
      this.setData({ purchaseLoading: true, selectedCityProductTitle: selectedOption.title });
      paid.fetchConfig((ok, config) => {
        const product = config && config.products && config.products[productType];
        if (!ok || !paid.annualProductAvailable(product)) {
          this.setData({ purchaseLoading: false });
          return wx.showToast({ title: this.data.i18n.paidContent.payUnavailable, icon: 'none' });
        }
        const target = '';
        paid.createOrder(productType, target, (created, result) => {
          this.setData({ purchaseLoading: false, simulationMode: Boolean(config.simulation) });
          if (result && result.pendingSimulation && result.order) return this.setData({ pendingSimulationOrder: result.order });
          if (result && result.code === 'PAYMENT_CANCELLED') return;
          if (!created) return wx.showModal({ title: this.data.i18n.submitFailed, content: result && (result.error || result.message) || this.data.i18n.contentPage.cityPurchaseFailed, confirmText: this.data.i18n.know, showCancel: false });
          if (result && result.paymentStatus === 'pending') {
            this.setData({ showCityPaywall: false });
            this.refreshCityCommerce();
            return wx.showToast({ title: this.data.i18n.paidContent.paymentPending, icon: 'none' });
          }
          this.setData({ showCityPaywall: false, pendingSimulationOrder: null });
          this.refreshCityCommerce();
          wx.showToast({ title: productType === 'annualMembership' ? this.data.i18n.paidContent.memberUnlocked : this.data.i18n.paidContent.purchased, icon: 'success' });
        });
      });
    });
  },

  onCityPaywallClose() {
    if (!this.data.purchaseLoading) this.setData({ showCityPaywall: false, pendingSimulationOrder: null });
  },

  onSimulationPay(e) {
    const order = this.data.pendingSimulationOrder;
    const outcome = e.currentTarget.dataset.outcome;
    if (!order || !this.data.simulationMode || this.data.purchaseLoading) return;
    this.setData({ purchaseLoading: true });
    paid.simulateOrderResult(order.id, outcome, (ok, result) => {
      this.setData({ purchaseLoading: false });
      if (!ok) return wx.showToast({ title: this.data.i18n.submitFailed, icon: 'none' });
      this.setData({ pendingSimulationOrder: null });
      if (outcome === 'failed') return wx.showToast({ title: this.data.i18n.paidContent.simulationFailure, icon: 'none' });
      this.setData({ showCityPaywall: false });
      this.refreshCityCommerce();
      wx.showToast({ title: order.productType === 'annualMembership' ? this.data.i18n.paidContent.memberUnlocked : this.data.i18n.paidContent.purchased, icon: 'success' });
    });
  },

  // 查看：进入城市景点列表
  onView() {
    if (!this.data.city || !this.data.city.id) return;
    wx.navigateTo({ url: '/pages/city/spots?id=' + encodeURIComponent(this.data.city.id) });
  }
});
