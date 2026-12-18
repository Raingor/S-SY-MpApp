// 规划师定金订单。服务端报价与订单快照是金额和支付状态的唯一依据。
const auth = require('./auth');
const PATH = '/api/miniprogram/planner-deposits';
const EXPECTED_IDS = ['tier-1d', 'tier-2-5d', 'tier-6-9d', 'tier-10d-plus'];
const INTENT_KEY = 'sy_planner_deposit_intent';

function apiBase() {
  const app = getApp();
  return String(app && app.globalData && app.globalData.apiBase || '').replace(/\/$/, '');
}

function parseApiBase(base) {
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)/.exec(String(base || '').trim());
  if (!match) return { scheme: '', hostname: '', port: '' };
  const scheme = match[1].toLowerCase();
  const authority = match[2];
  const closeBracket = authority.indexOf(']');
  let hostname = '';
  let port = '';
  if (authority.startsWith('[') && closeBracket > 0) {
    hostname = authority.slice(1, closeBracket).toLowerCase();
    const rest = authority.slice(closeBracket + 1);
    if (rest.startsWith(':')) port = rest.slice(1);
  } else {
    const colon = authority.lastIndexOf(':');
    hostname = (colon >= 0 ? authority.slice(0, colon) : authority).toLowerCase();
    port = colon >= 0 ? authority.slice(colon + 1) : '';
  }
  return { scheme, hostname, port };
}

function isProductionPaymentApi() {
  const { scheme, hostname, port } = parseApiBase(apiBase());
  return Boolean(scheme === 'https' && hostname === 'sy-greece.com' && (!port || port === '443'));
}

function isPaymentTestApiAllowed() {
  const app = getApp();
  const testMode = Boolean(app && app.globalData && app.globalData.plannerPaymentTestMode === true);
  const { hostname } = parseApiBase(apiBase());
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  const testHostname = /(^|[.-])(test|testing|staging|stg|dev|sandbox)([.-]|$)/i.test(hostname);
  const productionHost = hostname === 'sy-greece.com' || hostname.endsWith('.sy-greece.com');
  return Boolean(testMode && !productionHost && (loopback || testHostname));
}

function paymentEnvironmentForApi() {
  if (isProductionPaymentApi()) return 'production';
  if (isPaymentTestApiAllowed()) return 'test';
  return '';
}

function isPaymentPayloadValid(payment) {
  if (!payment) return false;
  if (!['timeStamp', 'nonceStr', 'package', 'signType', 'paySign'].every((key) => typeof payment[key] === 'string' && payment[key].trim())) return false;
  return payment.signType.trim() === 'RSA' && /^\d+$/.test(payment.timeStamp.trim()) && /^prepay_id=\S+$/.test(payment.package.trim());
}

function isTestPaymentEnvironment(config, response) {
  return Boolean(isPaymentTestApiAllowed() && config && config.paymentEnvironment === 'test' && response && response.paymentEnvironment === 'test');
}

function isProductionPaymentEnvironment(config, response) {
  return Boolean(isProductionPaymentApi() && config && config.paymentEnvironment === 'production' && response && response.paymentEnvironment === 'production');
}

function isPaymentEnvironmentAllowed(config, response) {
  const environment = paymentEnvironmentForApi();
  return Boolean(environment && config && config.paymentEnvironment === environment && response && response.paymentEnvironment === environment);
}

function request(path, method, data, callback, headers) {
  const environment = paymentEnvironmentForApi();
  const token = auth.getAccessToken();
  const base = apiBase();
  if (!environment) return callback(false, { code: 'PLANNER_PAYMENT_API_REJECTED' }, 'PLANNER_PAYMENT_API_REJECTED', { statusCode: 0 });
  const configRequest = path === '/config' && method === 'GET';
  if (!base || (!configRequest && !token)) return callback(false, { code: 'MINIPROGRAM_LOGIN_REQUIRED' }, 'MINIPROGRAM_LOGIN_REQUIRED', { statusCode: 401 });
  wx.request({
    url: base + PATH + path,
    method,
    timeout: 15000,
    header: { 'content-type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(headers || {}) },
    data,
    success: (res) => {
      if (token && auth.getAccessToken() !== token) return callback(false, { code: 'MINIPROGRAM_LOGIN_REQUIRED' }, 'MINIPROGRAM_LOGIN_REQUIRED', { statusCode: 401 });
      const body = res.data || {};
      callback(res.statusCode >= 200 && res.statusCode < 300, body, body.code || body.error || '', { statusCode: Number(res.statusCode) || 0 });
    },
    fail: (error) => callback(false, { code: 'NETWORK_ERROR', message: error && error.errMsg || '' }, 'NETWORK_ERROR', { statusCode: 0 })
  });
}

function validQuoteConfig(body) {
  const terms = body && body.terms || {};
  return Boolean(body && body.currency === 'CNY' && body.amountUnit === 'fen' &&
    typeof body.quoteVersion === 'string' && body.quoteVersion.length > 0 &&
    terms.isDeposit === true && terms.refundable === false && terms.fullServiceFeeOffset === true &&
    terms.serviceStartsAfterVerifiedPayment === true && Array.isArray(body.tiers) && body.tiers.length === 4 &&
    EXPECTED_IDS.every((id) => {
      const tier = body.tiers.find((item) => item && item.id === id);
      return Boolean(tier && Number.isSafeInteger(tier.amountFen) && tier.amountFen > 0 && tier.quoteVersion === body.quoteVersion);
    }));
}

function validConfig(body) {
  const environment = paymentEnvironmentForApi();
  return Boolean(environment && body && body.enabled === true && body.paymentEnvironment === environment && validQuoteConfig(body));
}

function fetchConfig(callback) {
  request('/config', 'GET', null, (ok, body, message, meta) => {
    if (!ok) return callback(false, null, body, message, meta);
    const environmentValid = Boolean(body && body.paymentEnvironment === paymentEnvironmentForApi());
    callback(true, { ...body, quoteValid: validQuoteConfig(body), environmentValid, enabled: validConfig(body) }, null, '', meta);
  });
}

function uuid() {
  // 标识只用于幂等关联，不作为认证或签名凭据。
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16);
    return (char === 'x' ? random : (random & 3) | 8).toString(16);
  });
}

function getIntent() { return wx.getStorageSync(INTENT_KEY) || null; }
function saveIntent(intent) { wx.setStorageSync(INTENT_KEY, intent); }
function clearIntent() { wx.removeStorageSync(INTENT_KEY); }

function makeIntent(tier, config) {
  return { intentId: uuid(), idempotencyKey: uuid(), tierId: tier.id, quoteVersion: config.quoteVersion };
}

function postIntent(intent, callback) {
  request('/orders', 'POST', { tierId: intent.tierId, quoteVersion: intent.quoteVersion, intentId: intent.intentId }, callback, { 'Idempotency-Key': intent.idempotencyKey });
}

function createOrder(tier, config, callback) {
  const intent = makeIntent(tier, config);
  // 在网络请求前保存两个随机标识和报价；网络结果不确定时只允许复用原意图。
  saveIntent(intent);
  postIntent(intent, callback);
}

function retryIntent(callback) {
  const intent = getIntent();
  if (!intent || !intent.intentId || !intent.idempotencyKey || !intent.tierId || !intent.quoteVersion) {
    return callback(false, { code: 'PLANNER_PAYMENT_UNRESOLVED' }, 'PLANNER_PAYMENT_UNRESOLVED', { statusCode: 409 });
  }
  postIntent(intent, callback);
}

function fetchOrder(orderId, callback) {
  if (!orderId) return callback(false, { code: 'PLANNER_ORDER_NOT_FOUND' }, 'PLANNER_ORDER_NOT_FOUND', { statusCode: 404 });
  request('/orders/' + encodeURIComponent(orderId), 'GET', null, callback);
}

function validateOrder(order, tier, config) {
  const terms = order && order.termsSnapshot || {};
  return Boolean(order && order.id && order.status === 'pending_payment' && order.serviceStatus === 'not_started' &&
    order.fulfillmentStatus === 'not_started' && order.tierId === tier.id && order.quoteVersion === config.quoteVersion &&
    order.amountFen === tier.amountFen && order.currency === 'CNY' && terms.isDeposit === true &&
    terms.refundable === false && terms.fullServiceFeeOffset === true && terms.serviceStartsAfterVerifiedPayment === true);
}

function pollOrder(orderId, attempts, callback) {
  fetchOrder(orderId, (ok, body) => {
    const order = body && body.order;
    if (ok && order && order.status !== 'pending_payment') return callback(true, order);
    if (attempts <= 0) return callback(false, order || null);
    setTimeout(() => pollOrder(orderId, attempts - 1, callback), 900);
  });
}

module.exports = { fetchConfig, isConfigValid: validConfig, isQuoteConfigValid: validQuoteConfig, isProductionPaymentApi, isPaymentTestApiAllowed, paymentEnvironmentForApi, isPaymentPayloadValid, isTestPaymentEnvironment, isProductionPaymentEnvironment, isPaymentEnvironmentAllowed, getIntent, saveIntent, clearIntent, makeIntent, createOrder, retryIntent, fetchOrder, validateOrder, pollOrder, EXPECTED_IDS };
