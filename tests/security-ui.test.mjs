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
  assert.doesNotMatch(cityFlags, /Country-level estimate/);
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
  for (const host of [
    'https://www.gov.uk/foreign-travel-advice/vietnam',
    'https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories/vietnam-travel-advisory.html',
    'https://travel.gc.ca/destinations/vietnam',
    'https://www.gdeltproject.org/'
  ]) {
    assert.ok(html.includes(host), `missing human-facing source link ${host}`);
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
  assert.doesNotMatch(en, /\d{8}T\d{2}:?\d{2}:?\d{2}Z/); // GDELT slot stamp is localized too
  assert.match(en, /[A-Z][a-z]{2} \d{1,2}, \d{4}/);
});

test('rendered hrefs never use API, RSS, JSON, XML or data-host addresses', () => {
  const banned = [/\/api\/content\//, /\.json/, /\.xml/, /\/_res\/rss\//,
    /data\.international\.gc\.ca/, /data\.gdeltproject\.org/];
  for (const iso of Object.keys(DATA.countries)) {
    for (const lang of LANGS) {
      const html = F.renderCountryPanel(DATA, iso, (k) => FULL.t(k, lang), lang);
      for (const re of banned) {
        assert.doesNotMatch(html, re, `${iso}/${lang} leaked ${re}`);
      }
    }
  }
  for (const key of Object.keys(DATA.cities)) {
    const html = F.renderCityPanel(DATA, key, t);
    for (const re of banned) assert.doesNotMatch(html, re, `${key} leaked ${re}`);
  }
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
  assert.ok(SRC.includes('cityListIcons(city, tr)'), 'city list icons must be injected into city rows');
  assert.ok(SRC.includes('walletTag(city, tr)'), 'wallet reminder must be injected into city rows');
  assert.ok(SRC.includes('[data-security-wallet]'), 're-inject must clear old wallet tags');
});

test('city list renders three level-coloured icons with localized aria-labels', () => {
  const city = DATA.cities['VN:hanoi'];
  const html = F.cityListIcons(city, t);
  assert.equal((html.match(/class="sec-mini sec-lv/g) || []).length, 3);
  assert.equal((html.match(/role="img"/g) || []).length, 3);
  assert.ok(html.includes('data-security-mini'));
  for (const key of F.KEYS) {
    const score = city[key].score;
    assert.match(html, new RegExp('sec-mini sec-lv' + score + '" role="img"'));
    const aria = t('security.miniAria')
      .replace('{name}', t('security.' + key))
      .replace('{n}', String(score))
      .replace('{level}', t('security.level.' + score));
    assert.ok(html.includes('aria-label="' + F.esc(aria) + '"'), `missing aria-label for ${key}`);
  }
  const zh = F.cityListIcons(city, (k) => FULL.t(k, 'zh'));
  assert.ok(zh.includes(F.esc(FULL.t('security.terrorism', 'zh'))), 'aria-label must be localized');
  assert.ok(!zh.includes('Terrorism'), 'English label leaked into zh aria-label');
});

test('wallet reminder colour follows theft level: 1 normal, 2 orange, >=3 red', () => {
  const reminder = (n) => F.walletTag({ theft: { score: n } }, t);
  assert.match(reminder(1), /class="sec-wallet sec-wallet-normal"/);
  assert.doesNotMatch(reminder(1), /sec-wallet-alert|sec-wallet-danger/);
  assert.match(reminder(2), /class="sec-wallet sec-wallet-alert"/);
  assert.match(reminder(3), /class="sec-wallet sec-wallet-danger"/);
  assert.match(reminder(5), /class="sec-wallet sec-wallet-danger"/);
  const wallet = reminder(2);
  assert.ok(wallet.includes(t('security.walletReminder')));
  assert.ok(wallet.includes(t('security.countryEstimate')), 'wallet copy must state country-level estimate');
  assert.ok(wallet.includes('data-security-wallet'));
});

test('security i18n keys are complete in five languages for the new city-list copy', () => {
  for (const key of ['security.walletReminder', 'security.miniAria']) {
    assert.equal(FULL.dict[key].length, 5, `${key} must have five translations`);
    for (const v of FULL.dict[key]) assert.ok(typeof v === 'string' && v.trim());
    assert.equal(ZH.dict[key] && ZH.dict[key][0], FULL.dict[key][0], `${key} zh mismatch`);
  }
  assert.match(FULL.t('security.walletReminder', 'zh'), /小心钱包/);
  assert.match(FULL.t('security.walletReminder', 'en'), /wallet/i);
});

test('FCDO OGL attribution keeps the English original sentence on every language page', () => {
  const sentence = 'Contains public sector information licensed under the Open Government Licence v3.0';
  for (const lang of LANGS) {
    const html = F.renderCountryPanel(DATA, 'VN', (k) => FULL.t(k, lang), lang);
    assert.ok(html.includes(sentence), `English OGL attribution missing in ${lang}`);
  }
});

test('Canada source gets the default OGL-Canada attribution and licence link', () => {
  const en = F.renderCountryPanel(DATA, 'VN', t, 'en');
  assert.ok(en.includes('Contains information licensed under the Open Government Licence – Canada.'));
  assert.ok(en.includes('href="https://open.canada.ca/en/open-government-licence-canada"'));
  assert.ok(en.includes('Open Government Licence - Canada 2.0'));
  assert.ok(en.includes('href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/"'));
  const zh = F.renderCountryPanel(DATA, 'VN', (k) => FULL.t(k, 'zh'), 'zh');
  assert.ok(zh.includes('Contains information licensed under the Open Government Licence – Canada.'));
});

test('city overall score has no country-estimate label; theft subscore keeps it', () => {
  const html = F.renderCityPanel(DATA, 'VN:hanoi', t);
  const overall = html.match(/<div class="sec-overall">[\s\S]*?<\/div>/);
  assert.ok(overall, 'city overall block must exist');
  assert.doesNotMatch(overall[0], /Country-level estimate/);
  assert.equal((html.match(/Country-level estimate/g) || []).length, 1, 'only the theft subscore carries the estimate label');
  assert.match(html, /class="sec-note estimate"/);
});

test('GDELT slot stamp is localized in every language', () => {
  for (const lang of LANGS) {
    const html = F.renderCountryPanel(DATA, 'VN', (k) => FULL.t(k, lang), lang);
    assert.doesNotMatch(html, /\d{8}T\d{2}:?\d{2}:?\d{2}Z/, `raw GDELT stamp shown in ${lang}`);
  }
  assert.match(F.renderCountryPanel(DATA, 'VN', t, 'en'), /Dec 14, 2026/);
});

test('css keeps new city labels and short security labels on one line at 390px', () => {
  const css = read('css/security.css');
  assert.match(css, /\.city-row summary \.sec-mini-icons[^}]*white-space:nowrap/);
  assert.match(css, /\.city-row summary \.sec-wallet[^}]*white-space:nowrap/);
  assert.match(css, /\.sec-row \.sec-name[^}]*white-space:nowrap/);
  assert.match(css, /\.sec-wallet-normal/);
  assert.match(css, /\.sec-wallet-alert/);
  assert.match(css, /\.sec-wallet-danger/);
});

/* RISK-02: the JS token (sec-wallet-<tone>) and the CSS selector must be the
 * same string, otherwise the theft=2 label never turns orange. This test
 * parses the stylesheet and checks the resolved background colour for each
 * tone, not just that a class name appears somewhere. */
test('wallet tone classes resolve to matching CSS rules with three distinct backgrounds', () => {
  const css = read('css/security.css');

  // Class emitted by walletTag() for a given theft score.
  const emittedClass = (n) => {
    const m = /class="sec-wallet (sec-wallet-[a-z]+)"/.exec(F.walletTag({ theft: { score: n } }, t));
    assert.ok(m, `walletTag(${n}) must emit exactly one sec-wallet-<tone> class`);
    return m[1];
  };

  // Background colour declared for a CSS class (scoped to its own rule block).
  const declaredBg = (cls) => {
    const re = new RegExp('\\.' + cls + '\\s*\\{[^}]*?background:\\s*(#[0-9a-fA-F]{3,8}|[a-zA-Z][a-zA-Z0-9-]*)\\b[^}]*\\}');
    const m = re.exec(css);
    assert.ok(m, `CSS must define a background colour for .${cls}`);
    return m[1].toLowerCase();
  };

  const cls1 = emittedClass(1);
  const cls2 = emittedClass(2);
  const cls3 = emittedClass(3);
  assert.equal(cls1, 'sec-wallet-normal');
  assert.equal(cls2, 'sec-wallet-alert');
  assert.equal(cls3, 'sec-wallet-danger');
  assert.equal(emittedClass(5), 'sec-wallet-danger', 'theft >= 3 shares the red danger tone');

  // Each emitted class has a real, distinct colour — not merely a matching name.
  const bg1 = declaredBg(cls1);
  const bg2 = declaredBg(cls2);
  const bg3 = declaredBg(cls3);
  assert.equal(new Set([bg1, bg2, bg3]).size, 3,
    `three wallet tones must have distinct backgrounds, got ${bg1} / ${bg2} / ${bg3}`);

  // Semantics: normal is neutral grey, alert is orange, danger is red.
  // Orange has a much higher green channel than the red danger tone.
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [, gAlert] = rgb(bg2);
  const [, gDanger] = rgb(bg3);
  assert.ok(gAlert > gDanger, `alert (${bg2}) should read orange, danger (${bg3}) red`);
});
