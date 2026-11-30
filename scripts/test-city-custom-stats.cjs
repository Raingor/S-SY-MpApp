// 城市页顶部三格只读 city.stats；手填 museumCount／guidePointCount／audioMinutes 不展示。stats 缺失时三格留空。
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

const handFilledOnly = statsFor(cities[0]);
assert.equal(handFilledOnly.map((item) => item.value).join('|'), '||', '没有 city.stats 时三格留空，不回退手填 13／1303／2133');
assert.equal(handFilledOnly.length, 3, '三列版式保留');

const athensLive = {
  id: 'athens',
  name: '雅典',
  museumCount: 13,
  guidePointCount: 1303,
  audioMinutes: 2133,
  stats: { attractionCount: 22, highlightCount: 82, audioMinutes: 87 }
};
const zh = pageFor(athensLive, 'zh-CN');
assert.equal(zh.stats.map((item) => item.value).join('|'), '22|82|87', '雅典顶部三格读 city.stats');
assert.equal(zh.stats.map((item) => item.label).join('|'), '座古迹|条必看亮点|分钟讲解音频');
assert.equal(pageFor(athensLive, 'zh-TW').stats.map((item) => item.label).join('|'), '座古蹟|條必看亮點|分鐘講解音頻');
assert.equal(pageFor(athensLive, 'en').stats.map((item) => item.label).join('|'), 'historic sites|must-see highlights|minutes of audio');
assert.equal(zh.stats.some((item) => /13|1,303|1303|2,133|2133|100|×/.test(String(item.value))), false, '不回退手填数字、100 或 ×');

const zeros = pageFor({ stats: { attractionCount: 0, highlightCount: 0, audioMinutes: 0 } }, 'zh-CN');
assert.equal(zeros.stats.map((item) => item.value).join('|'), '0|0|0', '0 照实显示');
assert.equal(zeros.stats.map((item) => item.label).join('|'), '座古迹|条必看亮点|分钟讲解音频');

const partial = pageFor({ museumCount: 13, stats: { attractionCount: 22 } });
assert.equal(partial.stats.map((item) => item.value).join('|'), '22||', '缺字段留空，不回退手填');
assert.equal(pageFor({ stats: { attractionCount: '22', highlightCount: 82, audioMinutes: 87 } }).stats.map((item) => item.value).join('|'), '|82|87', '非数字不算已加载');
assert.equal(pageFor({ stats: { attractionCount: -1, highlightCount: 82, audioMinutes: 87 } }).stats.map((item) => item.value).join('|'), '|82|87', '负数不展示');

const cityWxml = fs.readFileSync(path.join(ROOT, 'pages/city/index.wxml'), 'utf8');
assert.equal(translations.getMessages('zh-CN').contentPage.cityInside, '专业编写的图文与语音/视频讲解，按景点逐层展开：先看参观指南，再解锁必看亮点，最后聆听音频导览里的专业介绍与游览攻略。');
assert.doesNotMatch(cityWxml, /cityInsideKicker/);
assert.doesNotMatch(cityWxml, /city-note-kicker/);
assert.match(cityWxml, /class="city-note-text">\{\{i18n\.contentPage\.cityInside\}\}/);
assert.equal(Object.prototype.hasOwnProperty.call(zh, 'cityInsideKicker'), false, '内容卡不再重复同一句统计标题');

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
  assert.equal(city.audioMinutes, 2133, '手填字段仍从接口保留，但顶部三格不展示');
  console.log('PASS: 城市页顶部三格读 city.stats；stats 缺失时留空；内容卡不再重复统计标题');
}, true);
setImmediate(() => {
  if (!adapted) {
    console.error('FAIL: /api/content 适配没有回调');
    process.exitCode = 1;
  }
});
