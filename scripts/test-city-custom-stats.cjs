// 城市页统计数字来自后台 city 记录，管理员可自定义；空值/缺省项不再渲染成 "undefined"。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const translations = (() => {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'utils/i18n.js'), 'utf8'), { module, wx: { getStorageSync: () => 'zh-CN' }, getApp: () => ({ globalData: {} }) });
  return module.exports;
})();
let pageConfig;
const cities = [{ id: 'athens', name: '雅典', museumCount: 13, guidePointCount: 1303, audioMinutes: 2133 }];
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'pages/city/index.js'), 'utf8'), {
  Page: (config) => { pageConfig = config; },
  getApp: () => ({ globalData: {} }),
  wx: { getWindowInfo: () => ({ statusBarHeight: 20 }), switchTab() {}, navigateTo() {} },
  require: (id) => {
    if (id.includes('data/content')) return { getCities: () => cities, loadContent(cb) { cb({ cities }, { source: 'remote', status: 'ready' }); } };
    if (id.includes('utils/share')) return { buildShareCard: () => ({}) };
    if (id.includes('utils/navigation')) return { goBack() {} };
    if (id.includes('utils/i18n')) return { getMessages: (l) => translations.getMessages(l || 'zh-CN'), getLocale: () => 'zh-CN', apply() {} };
    if (id.includes('auth')) return {};
    if (id.includes('paid-content')) return {};
    if (id.includes('city-commerce')) return { loadCityState(_id, cb) { cb({ priceDisplay: '', unlocked: false, member: false, simulation: false, products: {} }); }, buildPurchaseOptions: () => [] };
    return {};
  }
});
function pageFor(spot, locale) {
  const instance = { ...pageConfig, data: { ...pageConfig.data, locale: locale || 'zh-CN' }, setData(next) { Object.assign(this.data, next); } };
  instance.applyCity(spot, 20);
  return instance.data;
}
function statsFor(spot) {
  return pageFor(spot).stats;
}

const custom = statsFor(cities[0]);
assert.equal(custom.map((s) => String(s.value)).join('|'), '13|1,303|2,133', '后台自定义数字按原样展示');

// 后台只填部分字段时，空值不再渲染为 "undefined"。
const partial = statsFor({ ...cities[0], guidePointCount: undefined, audioMinutes: null });
assert.equal(partial.map((s) => String(s.value)).join('|'), '13', '缺省/空的统计项不出现 undefined');

// 0 是合法的自定义值，仍然展示。
const zeros = statsFor({ ...cities[0], museumCount: 0, guidePointCount: 0, audioMinutes: 0 });
assert.equal(zeros.map((s) => String(s.value)).join('|'), '0|0|0', '0 是合法自定义值，仍展示');

const athensLive = {
  id: 'athens',
  name: '雅典',
  museumCount: 13,
  guidePointCount: 1303,
  audioMinutes: 2133,
  stats: { attractionCount: 22, highlightCount: 82, audioMinutes: 87 }
};
const zh = pageFor(athensLive, 'zh-CN');
assert.equal(zh.stats.map((item) => String(item.value)).join('|'), '13|1,303|2,133', '上方统计栏仍用手填字段');
assert.equal(zh.cityInsideKicker, '22座古迹｜82条必看亮点｜87分钟讲解音频', '内容卡标题读 city.stats');
assert.equal(pageFor(athensLive, 'zh-TW').cityInsideKicker, '22座古蹟｜82條必看亮點｜87分鐘講解音頻');
assert.equal(pageFor(athensLive, 'en').cityInsideKicker, '22 historic sites | 82 must-see highlights | 87 minutes of narrated audio');
assert.equal(pageFor({ museumCount: 13, guidePointCount: 1303, audioMinutes: 2133 }).cityInsideKicker, '', 'stats 缺失时不回退手填数字');
assert.equal(pageFor({ stats: { attractionCount: 22 } }).cityInsideKicker, '', 'stats 不完整时标题留空');
assert.equal(pageFor({ stats: { attractionCount: 0, highlightCount: 0, audioMinutes: 0 } }).cityInsideKicker, '0座古迹｜0条必看亮点｜0分钟讲解音频', '0 照实显示');
assert.equal(translations.getMessages('zh-CN').contentPage.cityInside, '专业编写的图文与语音/视频讲解，按景点逐层展开：先看参观指南，再解锁必看亮点，最后聆听音频导览里的专业介绍与游览攻略。');
assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'pages/city/index.wxml'), 'utf8'), /i18n\.contentPage\.cityInsideKicker/);
assert.match(fs.readFileSync(path.join(ROOT, 'pages/city/index.wxml'), 'utf8'), /class="city-note-kicker">\{\{cityInsideKicker\}\}/);

for (const locale of ['zh-CN', 'zh-TW', 'en']) {
  const kicker = translations.getMessages(locale).contentPage.cityInsideKicker;
  assert.equal(kicker.includes('×'), false, locale + ' 模板不含占位乘号');
  assert.equal(kicker.includes('100'), false, locale + ' 模板不含写死的 100');
}
assert.equal(pageFor({ stats: { attractionCount: '22', highlightCount: 82, audioMinutes: 87 } }).cityInsideKicker, '', '非数字不算已加载');
assert.equal(pageFor({ stats: { attractionCount: -1, highlightCount: 82, audioMinutes: 87 } }).cityInsideKicker, '', '负数不展示');

const payload = {
  cities: [athensLive],
  attractions: [],
  sampleItineraries: [],
  routes: [],
  destinations: []
};
const modules = new Map();
const wx = {
  request(options) { options.success({ statusCode: 200, data: payload }); },
  getStorageSync: () => '',
  setStorageSync() {},
  showToast() {},
  showModal() {}
};
const getApp = () => ({ globalData: { apiBase: 'https://fixture.invalid' } });
function loadModule(filename) {
  const resolved = require.resolve(filename);
  if (modules.has(resolved)) return modules.get(resolved).exports;
  const module = { exports: {} };
  modules.set(resolved, module);
  const localRequire = (id) => id.startsWith('.') ? loadModule(path.resolve(path.dirname(resolved), id)) : require(id);
  vm.runInThisContext('(function(require,module,exports,wx,getApp){\n' + fs.readFileSync(resolved, 'utf8') + '\n})', { filename: resolved })(localRequire, module, module.exports, wx, getApp);
  return module.exports;
}
const content = loadModule(path.join(ROOT, 'data/content.js'));
let adapted = false;
content.loadContent((data, state) => {
  adapted = true;
  assert.equal(state.status, 'ready');
  const city = content.getCities(data).find((item) => item.id === 'athens');
  assert.deepEqual(city.stats, { attractionCount: 22, highlightCount: 82, audioMinutes: 87 }, '适配层保留 city.stats');
  assert.equal(city.museumCount, 13);
  assert.equal(city.guidePointCount, 1303);
  assert.equal(city.audioMinutes, 2133, '手填分钟数仍只属于统计栏');
  console.log('PASS: 城市页统计栏仍用后台手填字段；内容卡标题改读 city.stats，缺失时留空');
}, true);
setImmediate(() => {
  if (!adapted) {
    console.error('FAIL: /api/content 适配没有回调');
    process.exitCode = 1;
  }
});
