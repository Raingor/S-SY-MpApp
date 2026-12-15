const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const template = read('pages/customize/customize.wxml');
const input = template.match(/<input\b[^>]*data-field="people"[^>]*\/>/)?.[0];
assert.ok(input, 'people must be editable');
assert.match(input, /type="text"/);
assert.match(input, /placeholder="{{i18n.forms.travelersPlaceholder}}"/);
assert.match(input, /value="{{form.people}}"/);
assert.match(input, /bindinput="onInput"/);
assert.doesNotMatch(template, /peopleOptions|chooseTravelers|<picker\b[^>]*data-field="people"/);

const app = { globalData: { apiBase: 'https://example.invalid' } };
const storage = new Map();
const requests = [];
let modal;
let toast;
let page;
const wx = {
  getWindowInfo: () => ({ statusBarHeight: 20 }),
  getStorageSync: (key) => storage.get(key),
  setStorageSync: (key, value) => storage.set(key, value),
  request: (options) => requests.push(options),
  showModal: (options) => { modal = options; },
  showToast: (options) => { toast = options.title; }
};
function Page(config) {
  page = config;
  page.setData = (patch) => {
    for (const [key, value] of Object.entries(patch)) {
      if (key.startsWith('form.')) page.data.form[key.slice(5)] = value;
      else page.data[key] = value;
    }
  };
}
function load(file, dependencies = {}) {
  const module = { exports: {} };
  vm.runInNewContext(read(file), {
    module, wx, Page, getApp: () => app,
    require(id) {
      assert.ok(Object.hasOwn(dependencies, id), `Unexpected dependency: ${id}`);
      return dependencies[id];
    }
  }, { filename: file });
  return module.exports;
}
const i18n = load('utils/i18n.js');
load('pages/customize/customize.js', {
  '../../utils/i18n': i18n,
  '../../utils/lead-api': load('utils/lead-api.js', { './i18n': i18n }),
  '../../utils/auth': { ensurePhoneBound: (done) => done(true, 'fixture') },
  '../../utils/share': {},
  '../../utils/asset-url': { asset: (url) => url },
  '../../data/customization-themes': load('data/customization-themes.js'),
  '../../data/content': { getSelectedCountryId: () => 'gr' }
});
const type = (field, value) => page.onInput({ currentTarget: { dataset: { field } }, detail: { value } });
page.onLoad({});
assert.equal(page.data.form.people, '');
assert.equal(page.data.i18n.forms.travelersPlaceholder, '如：两大两小');
page.setData({ 'form.people': '3-5人' });
for (const [locale, hint] of [['zh-TW', '如：兩大兩小'], ['en', 'e.g. 2 adults and 2 children'], ['zh-CN', '如：两大两小']]) {
  i18n.setLocale(locale);
  page.onShow();
  assert.equal(page.data.i18n.forms.travelersPlaceholder, hint);
  assert.equal(page.data.form.people, '3-5人');
  assert.equal(page.data.peopleOptions, undefined);
}
type('people', '两大两小');
page.onSubmit();
assert.equal(toast, page.data.i18n.validation.destination);
type('destination', '雅典');
page.onSubmit();
assert.equal(toast, page.data.i18n.validation.phone);
assert.equal(requests.length, 0);

for (const value of ['两大两小', '17', '12人', '', '  ', '1人', '2人', '3-5人', '6人以上', '  2 adults + 1 child  ']) {
  type('destination', '雅典');
  type('phone', '13800000000');
  type('people', value);
  page.onDateChange({ detail: { value: '2027-05-01' } });
  page.onPickerChange({ currentTarget: { dataset: { field: 'days', options: 'daysOptions' } }, detail: { value: '1' } });
  page.onSubmit();
  assert.equal(requests.length, 1);
  const request = requests.shift();
  assert.equal(request.url, 'https://example.invalid/api/leads');
  assert.equal(request.method, 'POST');
  assert.equal(request.data.people, value.trim());
  assert.equal(request.data.travelers, value.trim());
  assert.equal(request.data.bookingDate, '2027-05-01');
  assert.equal(request.data.duration, '5-6天');
  request.success({ statusCode: 204 });
  request.complete();
  assert.equal(page.data.form.people, value);
  modal.success();
  assert.equal(page.data.form.people, '');
  assert.equal(page.data.submitting, false);
}
console.log('customize: optional free-text travelers, locales, dates, payload and reset passed');
