const i18n = require('../../utils/i18n');
const content = require('../../data/content');
const auth = require('../../utils/auth');
const payment = require('../../utils/planner-payment');
const { goBack } = require('../../utils/navigation');

const STATUS_TERMINAL = ['paid', 'closed', 'payment_failed', 'review_required'];

function validFees(fees) {
  return Array.isArray(fees) && fees.length === 4 && fees.every((amount) => Number.isSafeInteger(amount) && amount > 0);
}

function formatAmountFen(amountFen) {
  const amount = (amountFen / 100).toFixed(2);
  return '¥' + (amount.endsWith('.00') ? amount.slice(0, -3) : amount);
}

function orderDisplay(order) {
  return {
    order,
    orderAmountText: order && Number.isSafeInteger(order.amountFen) && order.amountFen > 0 ? formatAmountFen(order.amountFen) : ''
  };
}

Page({
  data: { statusBarHeight: 20, locale: 'zh-CN', i18n: i18n.getMessages(), detail: null, tier: null, paymentEnabled: false, paymentBusy: false, order: null, paymentMessage: '' },

  onLoad(options) {
    const sys = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    const index = Number(options && options.index);
    this._tierIndex = Number.isInteger(index) && index >= 0 && index < 4 ? index : 0;
    this._hasConfig = false;
    this._config = null;
    this._serviceFees = null;
    this._plannerDepositTiers = null;
    this._order = null;
    this._busy = false;
    this.setData({ statusBarHeight: sys.statusBarHeight || 20 });
    this.applyLocale();
  },

  onShow() {
    this._hasConfig = false;
    this._config = null;
    this.applyLocale();
    content.loadContent((data) => {
      const fees = data && data.serviceFlow && data.serviceFlow.fees;
      this._serviceFees = validFees(fees) ? fees : null;
      this._plannerDepositTiers = Array.isArray(data && data.serviceFlow && data.serviceFlow.plannerDepositTiers) ? data.serviceFlow.plannerDepositTiers : null;
      this.applyLocale();
    }, true);
    payment.fetchConfig((ok, config) => {
      this._hasConfig = Boolean(ok);
      this._config = ok ? config : null;
      this.applyLocale();
      const intent = payment.getIntent();
      if (intent && intent.orderId) this._refreshOrder(intent.orderId, false);
      else if (intent) this._showPaymentMessage(this.data.detail.unresolved);
      else if (this._order && this._order.id) this._refreshOrder(this._order.id, false);
    });
    // 页面恢复只读取配置和已有订单，不自动创建订单或打开收银台。
  },

  applyLocale() {
    const locale = i18n.getLocale();
    const copy = i18n.getMessages(locale).serviceFlow;
    const fee = copy.feeList[this._tierIndex];
    const tierId = payment.EXPECTED_IDS[this._tierIndex];
    const remoteTier = this._config && Array.isArray(this._config.tiers) && this._config.tiers.find((item) => item && item.id === tierId);
    const validServerQuote = Boolean(this._hasConfig && this._config && this._config.quoteValid && this._config.environmentValid === true && remoteTier && Number.isSafeInteger(remoteTier.amountFen) && remoteTier.amountFen > 0);
    const fallbackAmount = this._serviceFees ? this._serviceFees[this._tierIndex] : Number(String(fee[1]).replace(/^¥/, ''));
    const amount = validServerQuote ? remoteTier.amountFen / 100 : fallbackAmount;
    const amountText = validServerQuote ? formatAmountFen(remoteTier.amountFen) : '¥' + amount;
    const paymentEnabled = Boolean(validServerQuote && this._config.enabled === true);
    const detail = { ...copy.feeDetail };
    const tierContent = locale === 'zh-CN' && this._config && this._config.content && Array.isArray(this._config.content.tiers)
      ? this._config.content.tiers.find((item) => item && item.id === tierId)
      : null;
    const sharedContent = locale === 'zh-CN' && this._config && this._config.content && this._config.content.shared;
    if (sharedContent) Object.assign(detail, sharedContent);
    if (tierContent) {
      if (typeof tierContent.title === 'string') detail.title = tierContent.title;
      if (typeof tierContent.intro === 'string') detail.tierIntro = tierContent.intro;
      if (typeof tierContent.purposeTitle === 'string') detail.purposeTitle = tierContent.purposeTitle;
      if (typeof tierContent.purpose === 'string') detail.purpose = tierContent.purpose;
    }
    this.setData({
      locale,
      detail,
      tier: { id: tierId, days: (tierContent && tierContent.label) || fee[0], amount: amountText },
      paymentEnabled,
      paymentMessage: this.data.paymentMessage === copy.feeDetail.quoteMismatch && !paymentEnabled ? copy.feeDetail.quoteMismatch : ''
    });
  },

  onBack() { goBack(); },

  _showPaymentMessage(message) { this.setData({ paymentMessage: message || '' }); },

  _statusText(kind, value) {
    const labels = this.data.detail.statuses[kind] || {};
    return labels[value] || this.data.detail.statusUnknown;
  },

  onPayTap() {
    if (this._busy || !this.data.paymentEnabled || !this._config || !this._config.enabled) return;
    if (this._order && this._order.status === 'paid') return this._goFollowUp();
    const existing = payment.getIntent();
    if (existing) {
      if (existing.tierId !== this.data.tier.id || existing.quoteVersion !== this._config.quoteVersion) {
        this._showPaymentMessage(this.data.detail.unresolved);
        return;
      }
      wx.showModal({
        title: this.data.detail.resumeTitle,
        content: this.data.detail.resumeText + ' ' + this.data.tier.amount + '。' + this.data.detail.depositEmphasis,
        confirmText: this.data.detail.confirmPay,
        cancelText: this.data.detail.cancel,
        success: (result) => { if (result.confirm) this._submitIntent(true); }
      });
      return;
    }
    wx.showModal({
      title: this.data.detail.confirmTitle,
      content: this.data.detail.confirmText + ' ' + this.data.tier.amount + '。' + this.data.detail.depositEmphasis,
      confirmText: this.data.detail.confirmPay,
      cancelText: this.data.detail.cancel,
      success: (result) => { if (result.confirm) this._startNewIntent(); }
    });
  },

  _startNewIntent() {
    if (this._busy || !this.data.paymentEnabled || !this._config || !this._config.enabled) return;
    if (payment.getIntent()) return this._submitIntent(false);
    const tier = this._config.tiers.find((item) => item.id === this.data.tier.id);
    if (!tier || formatAmountFen(tier.amountFen) !== this.data.tier.amount) return this._showPaymentMessage(this.data.detail.quoteMismatch);
    this._busy = true;
    this.setData({ paymentBusy: true, paymentMessage: '' });
    payment.createOrder(tier, this._config, (ok, body, code, meta) => {
      this._busy = false;
      this.setData({ paymentBusy: false });
      const latest = body && body.details && body.details.latestConfig;
      if (code === 'PLANNER_QUOTE_CHANGED' && latest) return this._confirmUpdatedQuote(latest);
      if (!ok) {
        const unresolved = body && body.details && body.details.order;
        if ((code === 'PLANNER_PAYMENT_UNRESOLVED' || (body && body.code === 'PLANNER_PAYMENT_UNRESOLVED')) && unresolved) {
          this._order = unresolved;
          const storedIntent = payment.getIntent();
          if (storedIntent) payment.saveIntent({ ...storedIntent, orderId: unresolved.id });
          this.setData({ order: unresolved, paymentEnabled: false, paymentMessage: this.data.detail.unresolved });
          return this._refreshOrder(unresolved.id, false);
        }
        return this._handlePaymentError(code || (body && body.code));
      }
      this._acceptOrder(body && body.order, body && body.payment, body && body.paymentState, true, Boolean(meta && meta.statusCode === 201 && body.idempotent !== true && body.recovered !== true), body);
    });
  },

  _submitIntent(allowExplicitRetry) {
    const intent = payment.getIntent();
    if (!intent || this._busy) return;
    this._busy = true;
    this.setData({ paymentBusy: true, paymentMessage: '' });
    payment.retryIntent((ok, body, code, meta) => {
      this._busy = false;
      this.setData({ paymentBusy: false });
      const latest = body && body.details && body.details.latestConfig;
      if (code === 'PLANNER_QUOTE_CHANGED' && latest) return this._confirmUpdatedQuote(latest);
      if (!ok) {
        const unresolved = body && body.details && body.details.order;
        if ((code === 'PLANNER_PAYMENT_UNRESOLVED' || (body && body.code === 'PLANNER_PAYMENT_UNRESOLVED')) && unresolved) {
          this._order = unresolved;
          const storedIntent = payment.getIntent();
          if (storedIntent) payment.saveIntent({ ...storedIntent, orderId: unresolved.id });
          this.setData({ order: unresolved, paymentEnabled: false, paymentMessage: this.data.detail.unresolved });
          return this._refreshOrder(unresolved.id, false);
        }
        return this._handlePaymentError(code || (body && body.code));
      }
      const order = body && body.order;
      if (!order) return this._showPaymentMessage(this.data.detail.pendingCheck);
      if (order.status === 'paid') {
        payment.clearIntent();
        return this._acceptOrder(order, null, 'paid', false, false);
      }
      if (order.id && payment.getIntent()) payment.saveIntent({ ...payment.getIntent(), orderId: order.id });
      this._acceptOrder(order, body.payment, body.paymentState, allowExplicitRetry === true, allowExplicitRetry === true && meta && (meta.statusCode === 200 || meta.statusCode === 201), body);
    });
  },

  _confirmUpdatedQuote(latest) {
    if (!payment.isConfigValid(latest)) return this.setData({ paymentEnabled: false, paymentMessage: this.data.detail.unavailable });
    const environment = payment.paymentEnvironmentForApi();
    this._config = { ...latest, quoteValid: payment.isQuoteConfigValid(latest), environmentValid: Boolean(environment && latest.paymentEnvironment === environment) };
    this._hasConfig = true;
    this.applyLocale();
    wx.showModal({
      title: this.data.detail.quoteChangedTitle,
      content: this.data.detail.quoteChangedText + ' ' + this.data.tier.amount,
      confirmText: this.data.detail.confirmPay,
      cancelText: this.data.detail.cancel,
      success: (result) => {
        if (!result.confirm) return;
        payment.clearIntent();
        this._startNewIntent();
      }
    });
  },

  _acceptOrder(order, payArgs, paymentState, mayLaunch, isNewIntent, response) {
    if (!order) return this.setData({ paymentEnabled: false, paymentMessage: this.data.detail.pendingCheck });
    this._order = order;
    const intent = payment.getIntent();
    if (intent && order.id) payment.saveIntent({ ...intent, orderId: order.id });
    this.setData({ ...orderDisplay(order), paymentEnabled: false, serviceStatusText: this._statusText('service', order.serviceStatus), fulfillmentStatusText: this._statusText('fulfillment', order.fulfillmentStatus), offsetStatusText: this._statusText('offset', order.offsetStatus) });
    if (order.status === 'paid') {
      payment.clearIntent();
      return this._refreshOrder(order.id, false);
    }
    if (!mayLaunch || !isNewIntent || order.status !== 'pending_payment') {
      this._showPaymentMessage(this.data.detail.pendingCheck);
      return;
    }
    if (paymentState !== 'pending' || !payArgs || !payment.isPaymentPayloadValid(payArgs)) return this._showPaymentMessage(this.data.detail.unavailable);
    const tier = this._config && this._config.tiers.find((item) => item.id === this.data.tier.id);
    if (!payment.validateOrder(order, tier, this._config)) return this._showPaymentMessage(this.data.detail.unavailable);
    if (!payment.isPaymentEnvironmentAllowed(this._config, response)) return this._showPaymentMessage(this.data.detail.unavailable);
    if (typeof wx.requestPayment !== 'function') return this._showPaymentMessage(this.data.detail.unavailable);
    this._showPaymentMessage('');
    wx.requestPayment({
      timeStamp: payArgs.timeStamp,
      nonceStr: payArgs.nonceStr,
      package: payArgs.package,
      signType: payArgs.signType,
      paySign: payArgs.paySign,
      success: () => this._refreshOrder(order.id, true),
      fail: () => this._refreshOrder(order.id, true)
    });
  },

  _refreshOrder(orderId, poll) {
    payment.fetchOrder(orderId, (ok, body) => {
      if (!ok || !body.order) return this._showPaymentMessage(this.data.detail.pendingCheck);
      const order = body.order;
      this._order = order;
      this.setData({ ...orderDisplay(order), paymentEnabled: false, serviceStatusText: this._statusText('service', order.serviceStatus), fulfillmentStatusText: this._statusText('fulfillment', order.fulfillmentStatus), offsetStatusText: this._statusText('offset', order.offsetStatus) });
      if (order.status === 'paid') {
        payment.clearIntent();
        this._showPaymentMessage('');
        return;
      }
      if (poll && order.status === 'pending_payment') return payment.pollOrder(orderId, 6, (settled, finalOrder) => {
        if (!finalOrder) return this._showPaymentMessage(this.data.detail.pendingCheck);
        this._order = finalOrder;
        this.setData({ ...orderDisplay(finalOrder), serviceStatusText: this._statusText('service', finalOrder.serviceStatus), fulfillmentStatusText: this._statusText('fulfillment', finalOrder.fulfillmentStatus), offsetStatusText: this._statusText('offset', finalOrder.offsetStatus) });
        if (finalOrder.status === 'paid') {
          payment.clearIntent();
          this._showPaymentMessage('');
        } else if (settled && STATUS_TERMINAL.includes(finalOrder.status)) this._handlePaymentError(finalOrder.status);
        else this._showPaymentMessage(this.data.detail.pendingCheck);
      });
      if (STATUS_TERMINAL.includes(order.status) && order.status !== 'paid') this._handlePaymentError(order.status);
    });
  },

  _handlePaymentError(code) {
    const copy = this.data.detail;
    const messages = {
      MINIPROGRAM_LOGIN_REQUIRED: copy.loginRequired,
      PHONE_BIND_REQUIRED: copy.phoneRequired,
      MINIPROGRAM_PHONE_BINDING_REQUIRED: copy.phoneRequired,
      PLANNER_PAYMENT_MISMATCH: copy.pendingCheck,
      WECHAT_PAY_PREPAY_FAILED: copy.pendingCheck,
      WECHAT_PAY_STATUS_UNRESOLVED: copy.pendingCheck,
      PLANNER_DEPOSIT_UNAVAILABLE: copy.unavailable,
      PLANNER_PAYMENT_API_REJECTED: copy.unavailable,
      PLANNER_TIER_INVALID: copy.unavailable,
      PLANNER_IDEMPOTENCY_CONFLICT: copy.unresolved,
      PLANNER_PAYMENT_UNRESOLVED: copy.unresolved
    };
    this._showPaymentMessage(messages[code] || copy.pendingCheck);
    if (code === 'MINIPROGRAM_LOGIN_REQUIRED' || code === 'PHONE_BIND_REQUIRED' || code === 'MINIPROGRAM_PHONE_BINDING_REQUIRED') auth.ensurePhoneBound(() => {}, () => {});
  },

  _goFollowUp() {
    wx.showToast({ title: this.data.detail.paidToast, icon: 'success' });
    setTimeout(() => wx.switchTab({ url: '/pages/customize/customize' }), 350);
  }
});
