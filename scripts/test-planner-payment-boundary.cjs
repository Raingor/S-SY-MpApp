// Production/test payment boundary for the planner deposit flow.
// Every request and wx.requestPayment is mocked locally; no real network or charge.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const clone = (value) => JSON.parse(JSON.stringify(value));
const TERMS = { isDeposit: true, refundable: false, fullServiceFeeOffset: true, serviceStartsAfterVerifiedPayment: true };
const TIER_IDS = ['tier-1d', 'tier-2-5d', 'tier-6-9d', 'tier-10d-plus'];
const TIER_AMOUNTS = [16800, 36800, 56800, 66800];

function fixtureConfig(environment = 'production', overrides = {}) {
  return {
    enabled: true,
    paymentEnvironment: environment,
    quoteVersion: 'quote-prod-v1',
    currency: 'CNY',
    amountUnit: 'fen',
    terms: { ...TERMS },
    tiers: TIER_IDS.map((id, index) => ({ id, label: ['1 天', '2–5 天', '6–9 天', '10 天以上'][index], amountFen: TIER_AMOUNTS[index], quoteVersion: 'quote-prod-v1' })),
    ...overrides
  };
}

function pendingOrder(overrides = {}) {
  return {
    id: 'order-prod-1', orderNo: 'SYPLPROD001', status: 'pending_payment', tierId: 'tier-2-5d', tierLabel: '2–5 天',
    quoteVersion: 'quote-prod-v1', amountFen: 36800, currency: 'CNY', termsSnapshot: { ...TERMS },
    serviceStatus: 'not_started', fulfillmentStatus: 'not_started', offsetStatus: 'not_created',
    ...overrides
  };
}

function paidOrder(overrides = {}) {
  return pendingOrder({
    status: 'paid', transactionId: 'wx-txn-001', paidAt: '2026-12-18T07:30:00.000Z',
    paymentRecord: { transactionId: 'wx-txn-001', orderNo: 'SYPLPROD001', amountFen: 36800, currency: 'CNY', tierId: 'tier-2-5d', status: 'success', paidAt: '2026-12-18T07:30:00.000Z' },
    serviceStatus: 'ready', fulfillmentStatus: 'queued', offsetStatus: 'available',
    ...overrides
  });
}

const validPayment = { timeStamp: '1766043000', nonceStr: 'nonce-prod', package: 'prepay_id=wx-prepay-001', signType: 'RSA', paySign: 'signature-prod' };

// ---- 1. utils/planner-payment.js environment and gating checks ----
const state = {
  apiBase: 'https://sy-greece.com', testMode: false, token: 'prod-token',
  storage: new Map(), requests: [], requestHandler: null,
  paymentCalls: [], modals: [], timers: [], ensurePhoneBoundCalls: 0, autoConfirmModal: true
};
const auth = { getAccessToken: () => state.token, ensurePhoneBound: () => { state.ensurePhoneBoundCalls++; } };
const app = () => ({ globalData: { apiBase: state.apiBase, plannerPaymentTestMode: state.testMode, auth: { accessToken: state.token } } });
const wx = {
  getWindowInfo: () => ({ statusBarHeight: 24 }),
  getStorageSync: (key) => state.storage.get(key),
  setStorageSync: (key, value) => { state.storage.set(key, value); },
  removeStorageSync: (key) => { state.storage.delete(key); },
  request(options) {
    state.requests.push({ url: options.url, method: options.method || 'GET', header: options.header || {}, data: options.data });
    if (state.requestHandler) return state.requestHandler(options);
    options.fail({ errMsg: 'no mock handler' });
  },
  requestPayment(options) { state.paymentCalls.push(options); },
  showModal(options) { state.modals.push(options); if (state.autoConfirmModal && options.success) options.success({ confirm: true }); },
  showToast() {},
  switchTab() {}
};
const setTimeoutStub = (fn) => { state.timers.push(fn); return state.timers.length; };
const paymentModule = { exports: {} };
vm.runInNewContext(read('utils/planner-payment.js'), {
  module: paymentModule, exports: paymentModule.exports, wx, getApp: app, require: (id) => id === './auth' ? auth : require(id), setTimeout: setTimeoutStub, clearTimeout() {}
}, { filename: 'utils/planner-payment.js' });
const payment = paymentModule.exports;

function resetPaymentState(patch = {}) {
  Object.assign(state, {
    apiBase: 'https://sy-greece.com', testMode: false, token: 'prod-token',
    requests: [], paymentCalls: [], modals: [], timers: [], ensurePhoneBoundCalls: 0, autoConfirmModal: true, requestHandler: null
  }, patch);
  state.storage.clear();
}

function reply(statusCode, data) { return (options) => options.success({ statusCode, data: clone(data) }); }

// Production default mode: explicitly enabled, valid quote, production environment.
resetPaymentState({ requestHandler: reply(200, fixtureConfig()) });
let fetched;
payment.fetchConfig((ok, data, message, meta) => { fetched = { ok, data, message, meta }; });
assert.equal(fetched.ok, true);
assert.equal(fetched.data.enabled, true);
assert.equal(fetched.data.paymentEnvironment, 'production');
assert.equal(fetched.data.quoteValid, true);
assert.equal(fetched.data.environmentValid, true);
assert.equal(state.requests[0].url, 'https://sy-greece.com/api/miniprogram/planner-deposits/config');
assert.equal(state.requests[0].header.Authorization, 'Bearer prod-token');
assert.equal(payment.paymentEnvironmentForApi(), 'production');

// Disabled switch and invalid quote disable validConfig.
resetPaymentState({ requestHandler: reply(200, fixtureConfig('production', { enabled: false })) });
payment.fetchConfig((ok, data) => { fetched = { ok, data }; });
assert.equal(fetched.data.enabled, false);
resetPaymentState({ requestHandler: reply(200, fixtureConfig('production', { quoteVersion: '' })) });
payment.fetchConfig((ok, data) => { fetched = { ok, data }; });
assert.equal(fetched.data.enabled, false, 'missing quote version must not enable payment');
resetPaymentState({ requestHandler: reply(200, fixtureConfig('production', { tiers: fixtureConfig().tiers.map((tier, index) => index === 0 ? { ...tier, amountFen: 0 } : tier) })) });
payment.fetchConfig((ok, data) => { fetched = { ok, data }; });
assert.equal(fetched.data.enabled, false, 'invalid tier amount must not enable payment');

// Production host with test mode cannot be downgraded to test environment.
resetPaymentState({ testMode: true, requestHandler: reply(200, fixtureConfig('test')) });
payment.fetchConfig((ok, data) => { fetched = { ok, data }; });
assert.equal(payment.paymentEnvironmentForApi(), 'production', 'production host remains production even with test mode flag');
assert.equal(fetched.data.enabled, false, 'test config cannot enable payment on production host');
assert.equal(fetched.data.environmentValid, false);
assert.equal(payment.isPaymentEnvironmentAllowed(fixtureConfig('production'), { paymentEnvironment: 'production' }), true);
assert.equal(payment.isPaymentEnvironmentAllowed(fixtureConfig('production'), { paymentEnvironment: 'test' }), false);
assert.equal(payment.isPaymentEnvironmentAllowed(fixtureConfig('test'), { paymentEnvironment: 'test' }), false, 'test config cannot pass on production host');

// Payment payload validation requires complete valid RSA prepay parameters.
assert.equal(payment.isPaymentPayloadValid(validPayment), true);
assert.equal(payment.isPaymentPayloadValid({ ...validPayment, paySign: '' }), false);
assert.equal(payment.isPaymentPayloadValid({ ...validPayment, signType: 'MD5' }), false);
assert.equal(payment.isPaymentPayloadValid({ ...validPayment, package: 'prepay_id=' }), false);
assert.equal(payment.isPaymentPayloadValid({ ...validPayment, timeStamp: 'soon' }), false);
assert.equal(payment.isPaymentPayloadValid(null), false);

// Order snapshot validation rejects amount/currency/status/quote changes.
const tier2 = fixtureConfig().tiers[1];
const config2 = { ...fixtureConfig(), quoteValid: true, environmentValid: true };
assert.equal(payment.validateOrder(pendingOrder(), tier2, config2), true);
assert.equal(payment.validateOrder(pendingOrder({ amountFen: 1 }), tier2, config2), false);
assert.equal(payment.validateOrder(pendingOrder({ currency: 'USD' }), tier2, config2), false);
assert.equal(payment.validateOrder(pendingOrder({ status: 'paid' }), tier2, config2), false);
assert.equal(payment.validateOrder(pendingOrder({ quoteVersion: 'old-quote' }), tier2, config2), false);

// Production order request uses production host, bearer token and persisted intent IDs before POST.
resetPaymentState({ requestHandler: (options) => {
  if (options.url.endsWith('/orders')) {
    assert.ok(state.storage.get('sy_planner_deposit_intent'), 'intent is persisted before POST');
    options.success({ statusCode: 201, data: { order: pendingOrder(), payment: validPayment, paymentState: 'pending', paymentEnvironment: 'production' } });
  } else {
    options.fail({ errMsg: 'unexpected' });
  }
} });
let created;
payment.createOrder(tier2, config2, (...args) => { created = args; });
assert.equal(created[0], true);
assert.equal(state.requests[0].url, 'https://sy-greece.com/api/miniprogram/planner-deposits/orders');
assert.equal(state.requests[0].method, 'POST');
assert.equal(state.requests[0].header.Authorization, 'Bearer prod-token');
assert.ok(state.requests[0].header['Idempotency-Key']);
assert.equal(state.requests[0].data.tierId, 'tier-2-5d');
assert.equal(payment.getIntent().tierId, 'tier-2-5d');

// Unauthenticated: public config may be read, but creating/retrying an order makes no network call.
resetPaymentState({ token: '', requestHandler: reply(200, fixtureConfig()) });
payment.fetchConfig((ok, data) => { fetched = { ok, data }; });
assert.equal(fetched.ok, true);
assert.equal(fetched.data.enabled, true, 'public config is readable without login');
const beforeUnauthRequests = state.requests.length;
let unauthOrder;
payment.createOrder(tier2, config2, (ok, body, code) => { unauthOrder = { ok, body, code }; });
assert.equal(unauthOrder.ok, false);
assert.equal(unauthOrder.code, 'MINIPROGRAM_LOGIN_REQUIRED');
assert.equal(state.requests.length, beforeUnauthRequests, 'no order POST without login');
assert.equal(state.paymentCalls.length, 0);

// Non-production hosts are rejected unless explicit test mode + test host; production cannot be bypassed.
for (const scenario of [
  { apiBase: 'https://fixture.invalid', testMode: false },
  { apiBase: 'https://fixture.invalid', testMode: true },
  { apiBase: 'http://127.0.0.1:48123', testMode: false },
  { apiBase: 'http://sy-greece.com', testMode: true }
]) {
  resetPaymentState({ ...scenario, requestHandler: reply(200, fixtureConfig('test')) });
  let rejected;
  payment.fetchConfig((ok, config, body, message) => { rejected = { ok, config, body, message }; });
  assert.equal(rejected.ok, false, JSON.stringify(scenario));
  assert.equal(rejected.body.code, 'PLANNER_PAYMENT_API_REJECTED', JSON.stringify(scenario));
  assert.equal(state.requests.length, 0, JSON.stringify(scenario));
  assert.equal(state.paymentCalls.length, 0);
}

// Explicit test path remains limited to test hosts and test environment.
for (const apiBase of ['http://127.0.0.1:48123', 'https://test.sy-greece.example']) {
  resetPaymentState({ apiBase, testMode: true, requestHandler: reply(200, fixtureConfig('test')) });
  payment.fetchConfig((ok, data) => { fetched = { ok, data }; });
  assert.equal(fetched.ok, true, apiBase);
  assert.equal(fetched.data.enabled, true, apiBase);
  assert.equal(payment.paymentEnvironmentForApi(), 'test', apiBase);
  assert.equal(payment.isTestPaymentEnvironment(fixtureConfig('test'), { paymentEnvironment: 'test' }), true, apiBase);
  assert.equal(payment.isPaymentEnvironmentAllowed(fixtureConfig('test'), { paymentEnvironment: 'production' }), false, apiBase);
}
resetPaymentState({ apiBase: 'http://127.0.0.1:48123', testMode: true, requestHandler: reply(200, fixtureConfig('production')) });
payment.fetchConfig((ok, data) => { fetched = { ok, data }; });
assert.equal(fetched.data.enabled, false, 'production config cannot enable payment on test host');

// ---- 2. pages/planner-fee/detail.js real UI flow with mocked transport ----
let currentLocale = 'zh-CN';
const i18nModule = { exports: {} };
vm.runInNewContext(read('utils/i18n.js'), {
  module: i18nModule, exports: i18nModule.exports,
  wx: { getStorageSync: () => currentLocale, setStorageSync() {}, removeStorageSync() {} },
  getApp: () => ({ globalData: {} }), console, setTimeout: setTimeoutStub, clearTimeout() {}
}, { filename: 'utils/i18n.js' });
const i18n = i18nModule.exports;
let pageConfig;
const contentMock = {
  loadContent(callback) {
    callback({ serviceFlow: { fees: [168, 368, 568, 668], plannerDepositTiers: TIER_IDS.map((id, index) => ({ id, label: ['1 天', '2–5 天', '6–9 天', '10 天以上'][index] })) } });
  }
};
vm.runInNewContext(read('pages/planner-fee/detail.js'), {
  Page(config) { pageConfig = config; },
  wx,
  getApp: app,
  setTimeout: setTimeoutStub,
  clearTimeout() {},
  require: (id) => ({
    '../../utils/i18n': i18n,
    '../../data/content': contentMock,
    '../../utils/auth': auth,
    '../../utils/planner-payment': payment,
    '../../utils/navigation': { goBack() {} }
  }[id])
}, { filename: 'pages/planner-fee/detail.js' });

function makeRoutes({ config = fixtureConfig(), create = null, fetch = null, configStatus = 200, createStatus = 201, fetchStatus = 200 } = {}) {
  return (options) => {
    const pathname = new URL(options.url).pathname;
    if (pathname === '/api/miniprogram/planner-deposits/config') return options.success({ statusCode: configStatus, data: clone(config) });
    if (pathname === '/api/miniprogram/planner-deposits/orders' && options.method === 'POST') {
      if (create === 'fail') return options.fail({ errMsg: 'request:fail' });
      const result = typeof create === 'function' ? create(options) : create;
      if (result && result.fail) return options.fail(result.fail);
      return options.success({ statusCode: createStatus, data: clone(result || { order: pendingOrder(), payment: validPayment, paymentState: 'pending', paymentEnvironment: config.paymentEnvironment }) });
    }
    const match = /^\/api\/miniprogram\/planner-deposits\/orders\/([^/]+)$/.exec(pathname);
    if (match) {
      const result = typeof fetch === 'function' ? fetch(options, match[1]) : fetch;
      if (result && result.fail) return options.fail(result.fail);
      return options.success({ statusCode: fetchStatus, data: clone(result || { order: pendingOrder(), paymentState: 'pending', paymentEnvironment: config.paymentEnvironment }) });
    }
    return options.success({ statusCode: 404, data: {} });
  };
}

function openDetail(index, options = {}) {
  resetPaymentState({ token: 'prod-token', requestHandler: makeRoutes(options) });
  if (options.apiBase) state.apiBase = options.apiBase;
  if (options.testMode) state.testMode = true;
  if (options.token !== undefined) state.token = options.token;
  if (options.autoConfirmModal === false) state.autoConfirmModal = false;
  const page = {
    ...pageConfig,
    data: JSON.parse(JSON.stringify(pageConfig.data)),
    setData(next) { Object.assign(this.data, next); }
  };
  page.onLoad({ index: String(index) });
  page.onShow();
  return page;
}

// Production happy path: server-enabled config, auth token, production env + valid params -> one requestPayment.
let page = openDetail(1, {
  create: { order: pendingOrder(), payment: validPayment, paymentState: 'pending', paymentEnvironment: 'production' },
  fetch: { order: paidOrder(), paymentState: 'paid', paymentEnvironment: 'production' }
});
assert.equal(page.data.detail.pay, '支付定金');
assert.equal(page.data.tier.amount, '¥368');
assert.equal(page.data.paymentEnabled, true);
page.onPayTap();
assert.equal(state.requests.filter((r) => r.method === 'POST').length, 1);
assert.equal(state.paymentCalls.length, 1, 'production payment must call wx.requestPayment exactly once');
assert.equal(state.paymentCalls[0].timeStamp, validPayment.timeStamp);
assert.equal(state.paymentCalls[0].package, validPayment.package);
assert.equal(state.paymentCalls[0].signType, 'RSA');
assert.equal(page.data.order.status, 'pending_payment', 'client callback alone never marks paid');
state.paymentCalls[0].success();
assert.equal(page.data.order.status, 'paid', 'paid status only comes from server order readback');
assert.equal(page.data.order.paymentRecord.transactionId, 'wx-txn-001');
assert.equal(payment.getIntent(), null, 'intent cleared after server-confirmed paid');
assert.equal(state.requests.filter((r) => r.method === 'POST').length, 1, 'no duplicate order creation');

// Payment callback success is not proof: server still pending -> page remains pending and does not duplicate order/payment.
page = openDetail(1, {
  create: { order: pendingOrder(), payment: validPayment, paymentState: 'pending', paymentEnvironment: 'production' },
  fetch: { order: pendingOrder(), paymentState: 'pending', paymentEnvironment: 'production' }
});
page.onPayTap();
assert.equal(state.paymentCalls.length, 1);
state.paymentCalls[0].success();
assert.equal(page.data.order.status, 'pending_payment');
assert.equal(payment.getIntent() && payment.getIntent().orderId, 'order-prod-1');
assert.equal(state.requests.filter((r) => r.method === 'POST').length, 1);

// Cancellation/failure: callback only reads order; pending/closed status stays server-authoritative.
for (const result of ['cancel', 'fail']) {
  page = openDetail(1, {
    create: { order: pendingOrder(), payment: validPayment, paymentState: 'pending', paymentEnvironment: 'production' },
    fetch: { order: pendingOrder(), paymentState: 'pending', paymentEnvironment: 'production' }
  });
  page.onPayTap();
  assert.equal(state.paymentCalls.length, 1);
  if (result === 'cancel') state.paymentCalls[0].fail({ errMsg: 'requestPayment:fail cancel' });
  else state.paymentCalls[0].fail({ errMsg: 'requestPayment:fail system error' });
  assert.equal(page.data.order.status, 'pending_payment');
  assert.equal(state.requests.some((r) => r.method === 'GET' && r.url.includes('/orders/order-prod-1')), true, result + ' triggers server readback');
  assert.equal(state.requests.filter((r) => r.method === 'POST').length, 1);
}

// Server switch closed / invalid config / env mismatch disable the button and never create orders or call payment.
for (const config of [
  fixtureConfig('production', { enabled: false }),
  fixtureConfig('test'),
  fixtureConfig('production', { quoteVersion: '' }),
  fixtureConfig('production', { tiers: fixtureConfig().tiers.map((t, i) => i === 0 ? { ...t, amountFen: -1 } : t) })
]) {
  page = openDetail(0, { config });
  assert.equal(page.data.paymentEnabled, false);
  page.onPayTap();
  assert.equal(state.paymentCalls.length, 0);
  assert.equal(state.requests.filter((r) => r.method === 'POST').length, 0);
  assert.equal(state.modals.length, 0);
}

// Order response environment mismatch, missing/invalid payment params, and amount mismatch never open cashier.
const blockedCreateResponses = [
  { order: pendingOrder(), payment: validPayment, paymentState: 'pending', paymentEnvironment: 'test' },
  { order: pendingOrder(), payment: null, paymentState: 'pending', paymentEnvironment: 'production' },
  { order: pendingOrder(), payment: { ...validPayment, paySign: '' }, paymentState: 'pending', paymentEnvironment: 'production' },
  { order: pendingOrder({ amountFen: 1 }), payment: validPayment, paymentState: 'pending', paymentEnvironment: 'production' },
  { order: pendingOrder({ tierId: 'tier-1d', amountFen: 16800 }), payment: validPayment, paymentState: 'pending', paymentEnvironment: 'production' }
];
for (const create of blockedCreateResponses) {
  page = openDetail(1, { create });
  page.onPayTap();
  assert.equal(state.paymentCalls.length, 0, 'unsafe order must not invoke wx.requestPayment');
  assert.equal(page.data.order.status, 'pending_payment');
  assert.ok(page.data.paymentMessage.length > 0);
}

// Unauthenticated: config may render, but pay tap cannot POST an order or invoke payment; login is required.
page = openDetail(1, { token: '', create: { order: pendingOrder(), payment: validPayment, paymentState: 'pending', paymentEnvironment: 'production' } });
assert.equal(page.data.paymentEnabled, true);
page.onPayTap();
assert.equal(state.requests.filter((r) => r.method === 'POST').length, 0);
assert.equal(state.paymentCalls.length, 0);
assert.ok(state.ensurePhoneBoundCalls >= 1);
assert.match(page.data.paymentMessage, /登录/);

// Logged-in but server verifies phone binding is missing: 403 blocks payment and prompts binding.
page = openDetail(1, {
  createStatus: 403,
  create: { code: 'PHONE_BIND_REQUIRED', error: '支付前请先绑定手机号' }
});
page.onPayTap();
assert.equal(state.paymentCalls.length, 0, 'unbound phone must not invoke wx.requestPayment');
assert.equal(page.data.order, null);
assert.ok(state.ensurePhoneBoundCalls >= 1);
assert.match(page.data.paymentMessage, /手机号/);

// Explicit test path on loopback test host still works only with test environment.
page = openDetail(1, {
  apiBase: 'http://127.0.0.1:48123', testMode: true,
  config: fixtureConfig('test'),
  create: { order: pendingOrder(), payment: validPayment, paymentState: 'pending', paymentEnvironment: 'test' }
});
assert.equal(page.data.paymentEnabled, true);
page.onPayTap();
assert.equal(state.paymentCalls.length, 1, 'test host test environment may invoke mocked wx.requestPayment');
assert.equal(state.requests.every((r) => r.url.startsWith('http://127.0.0.1:48123/')), true);

// Test mode on production host cannot be used as test bypass; non-production host without test mode is rejected.
page = openDetail(1, { testMode: true, config: fixtureConfig('test') });
assert.equal(page.data.paymentEnabled, false);
page.onPayTap();
assert.equal(state.paymentCalls.length, 0);
page = openDetail(1, { apiBase: 'https://example.com', testMode: false, config: fixtureConfig('test') });
assert.equal(page.data.paymentEnabled, false);
page.onPayTap();
assert.equal(state.paymentCalls.length, 0);
assert.equal(state.requests.length, 0);

// Release defaults stay off for test mode and only register the planner detail route (no shop routes).
assert.match(read('app.js'), /plannerPaymentTestMode:\s*false/);
const appJson = JSON.parse(read('app.json'));
assert.ok(appJson.pages.includes('pages/planner-fee/detail'));
assert.ok(!appJson.pages.some((pagePath) => pagePath.startsWith('pages/shop/')), 'release branch must not register unpublished shop pages');
assert.match(read('pages/service-flow/service-flow.js'), /onFeeTap[\s\S]*wx\.navigateTo\(\{ url: '\/pages\/planner-fee\/detail\?index=' \+ index \}\)/);
assert.match(read('pages/service-flow/service-flow.wxml'), /bindtap="onFeeTap"/);

// Four tiers map to the four validated server quote amounts and localized detail copy.
for (let index = 0; index < 4; index++) {
  const tierPage = openDetail(index);
  assert.equal(tierPage.data.tier.id, TIER_IDS[index]);
  assert.equal(tierPage.data.tier.amount, ['¥168', '¥368', '¥568', '¥668'][index]);
  assert.equal(tierPage.data.paymentEnabled, true);
  assert.ok(tierPage.data.detail.purpose && tierPage.data.detail.depositEmphasis);
}
for (const locale of ['zh-CN', 'zh-TW', 'en']) {
  const detailCopy = i18n.getMessages(locale).serviceFlow.feeDetail;
  assert.ok(detailCopy.pay && !/测试订单|建立測試訂單|Create test order|不收款/.test(detailCopy.pay), locale + ': production pay label has no test-candidate wording');
  assert.ok(detailCopy.unavailable);
}

console.log('PASS: production planner deposit payment path, environment/config/quote/order/amount/phone gates, test-host isolation, and server-authoritative callbacks; all payment and network calls mocked');
