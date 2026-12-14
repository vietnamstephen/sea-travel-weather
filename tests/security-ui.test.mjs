import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');

/* js/security.js is a browser IIFE. Extract only the pure helper block, the
 * same convention used by tests/hospitals-ui.test.ts for js/app.js. */
const SRC = read('js/security.js');
const START = '/* security-ui:pure:start';
const END = '/* security-ui:pure:end */';
const from = SRC.indexOf(START), to = SRC.indexOf(END) + END.length;
assert.ok(from >= 0 && to > from, 'security-ui pure markers must exist');
const ctx = {};
vm.runInNewContext(SRC.slice(from, to), ctx);
const F = ctx;

function loadI18n(file) {
  const sandbox = { window: {} };
  vm.runInNewContext(read(file), sandbox, { filename: file });
  return sandbox.window.I18N;
}
const FULL = loadI18n('js/i18n.js');
const ZH = loadI18n('js/i18n-zh.js');
const LANGS = ['zh', 'en', 'vi', 'th', 'id'];
const DATA = JSON.parse(read('data/security.json'));
const t = (k) => FULL.t(k, 'en');

test('all security i18n keys exist in five languages and in the zh-only pack', () => {
  const keys = Object.keys(FULL.dict).filter((k) => k.startsWith('security.'));
  assert.ok(keys.length >= 25, `expected >= 25 security keys, got ${keys.length}`);
  for (const k of keys) {
    assert.equal(FULL.dict[k].length, 5, `${k} must have 5 translations`);
    for (const v of FULL.dict[k]) assert.ok(typeof v === 'string' && v.trim(), `${k} has empty text`);
    assert.equal(ZH.dict[k] && ZH.dict[k][0], FULL.dict[k][0], `${k} zh text mismatch`);
  }
  for (const lang of LANGS) {
    assert.ok(FULL.t('security.disclaimer', lang).trim(), `disclaimer missing in ${lang}`);
    assert.ok(FULL.t('security.gdeltNote', lang).includes('4%'), `gdelt note missing 4% in ${lang}`);
  }
  assert.match(FULL.t('security.disclaimer', 'zh'), /官方警示/);
  assert.match(FULL.t('security.disclaimer', 'en'), /official advisory/);
});

test('pure helpers escape HTML and map scores to 1-5 levels', () => {
  assert.ok(!F.esc('<img src=x onerror=alert(1)>').includes('<'));
  assert.equal(F.scoreOf(9), 5);
  assert.equal(F.scoreOf(-1), 1);
  assert.equal(F.scoreOf(null), 1);
  assert.match(F.badge(4, t), /sec-lv4/);
  assert.match(F.badge(4, t), /High/);
});

test('flags and score rows expose partial, sampleInsufficient and the new labels', () => {
  assert.match(F.flags(t, { partial: true }, false), /Partial sources/);
  assert.doesNotMatch(F.flags(t, { overall: { adjusted: true } }, false), /consistency rule/);
  const cityFlags = F.flags(t, { partial: true, sampleInsufficient: true }, true);
  assert.match(cityFlags, /Insufficient sample/);
  assert.match(cityFlags, /Country-level estimate/);
  assert.match(cityFlags, /Partial sources/);
  const rows = F.scoreRows({ terrorism: 3, unrest: 2, theft: 2 }, t);
  assert.match(rows, new RegExp(t('security.terrorHeuristic')));
  assert.match(rows, new RegExp(t('security.countryEstimate')));
});

test('country panel renders three subscores, overall, sources, licences and disclaimer', () => {
  const html = F.renderCountryPanel(DATA, 'VN', t);
  assert.match(html, /data-security-country="VN"/);
  assert.match(html, /Vietnam/);
  assert.equal((html.match(/class="sec-row"/g) || []).length, 3);
  for (const key of F.KEYS) assert.match(html, new RegExp(t('security.' + key)));
  assert.match(html, /class="sec-badge sec-lv/);
  for (const host of ['gov.uk', 'travel.state.gov', 'data.international.gc.ca', 'data.gdeltproject.org']) {
    assert.ok(html.includes(host), `missing source link ${host}`);
  }
  for (const licence of ['Open Government Licence v3.0', 'Public domain', 'Open Government Licence - Canada 2.0', 'GDELT']) {
    assert.ok(html.includes(licence), `missing licence ${licence}`);
  }
  assert.ok(html.includes(F.esc(t('security.disclaimer'))));
  assert.ok(html.includes(F.esc(t('security.gdeltNote'))));
  assert.ok(html.includes(t('security.nationalEvents')));
});

test('country panel localizes country name, update dates and licence attribution', () => {
  const zhT = (k) => FULL.t(k, 'zh');
  const zh = F.renderCountryPanel(DATA, 'VN', zhT, 'zh');
  assert.match(zh, /越南/);
  assert.match(zh, new RegExp(FULL.t('security.lic.fcdo', 'zh')));
  const en = F.renderCountryPanel(DATA, 'VN', t, 'en');
  assert.match(en, /Vietnam/);
  assert.match(en, /Open Government Licence v3\.0/);
  // Raw ISO timestamps are never shown; every source time is localized.
  assert.doesNotMatch(en, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  assert.doesNotMatch(en, /\d{8}T\d{6}Z/); // GDELT slot stamp is localized too
  assert.match(en, /[A-Z][a-z]{2} \d{1,2}, \d{4}/);
});

test('city panel renders overall, three subscores and per-city flags', () => {
  const insufficient = F.renderCityPanel(DATA, 'VN:hanoi', t);
  assert.match(insufficient, /data-security-city="VN:hanoi"/);
  assert.match(insufficient, /Insufficient sample/);
  assert.match(insufficient, /Country-level estimate/);
  assert.equal((insufficient.match(/class="sec-row"/g) || []).length, 3);
  const sampled = F.renderCityPanel(DATA, 'PH:manila', t);
  assert.doesNotMatch(sampled, /Insufficient sample/);
  assert.match(sampled, /data-security-city="PH:manila"/);
  assert.equal(F.renderCityPanel(DATA, 'XX:missing', t), '');
});

test('runtime loads the snapshot and re-injects after app.js re-render', () => {
  assert.ok(SRC.includes("fetch('data/security.json'"));
  assert.ok(SRC.includes("'sea:updated'"));
  assert.ok(!SRC.includes('SEA_RISK'), 'must not depend on js/risk.js');
  for (const f of ['vn', 'th', 'my', 'sg', 'id', 'ph']) {
    assert.equal(F.ISO_BY_SITE[f], f.toUpperCase());
  }
  for (const f of ['vn', 'th', 'my', 'sg', 'id', 'ph']) {
    const html = read(`${f}.html`);
    assert.ok(html.includes('css/security.css'), `${f}.html missing security.css`);
    assert.ok(html.includes('js/security.js'), `${f}.html missing security.js`);
  }
});
