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
/* URL is a browser global (used by newsDomain), so provide it in the sandbox
 * just as the page would. */
const ctx = { URL };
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
const MENTIONS = JSON.parse(read('data/theft-mentions.json'));
const CANADA = JSON.parse(read('data/canada-live.json'));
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
    for (const lang of LANGS) {
      const html = F.renderCityPanel(DATA, key, (k) => FULL.t(k, lang), lang);
      for (const re of banned) assert.doesNotMatch(html, re, `${key}/${lang} leaked ${re}`);
    }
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

test('runtime loads both snapshots and re-injects after app.js re-render', () => {
  assert.ok(SRC.includes("loadJson('data/security.json')"));
  assert.ok(SRC.includes("loadJson('data/theft-mentions.json')"));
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
  assert.ok(SRC.includes('cityListIcons(city, tr, THEFT, key)'), 'short labels injected into city rows');
  assert.ok(SRC.includes('walletTag(key, city, tr, THEFT)'), 'named-only wallet tag injected into city rows');
  assert.ok(SRC.includes('[data-security-wallet]'), 're-inject must clear old wallet tags');
  assert.ok(SRC.includes('[data-security-theft-notice]'), 're-inject must clear the old country notice');
  assert.ok(SRC.includes('renderCountryTheftNotice(THEFT, iso, tr)'), 'country top notice is rendered');
  assert.ok(SRC.includes("main.insertBefore(nbox.firstChild, main.firstChild)"), 'notice goes to top of main');
});

test('city list renders three short text labels with full aria-labels', () => {
  const city = DATA.cities['ID:bali'];
  const html = F.cityListIcons(city, t, MENTIONS, 'ID:bali');
  assert.equal((html.match(/class="sec-mini /g) || []).length, 3);
  assert.equal((html.match(/role="img"/g) || []).length, 3);
  assert.ok(html.includes('data-security-mini'));
  assert.doesNotMatch(html, /🚨|📣|👛/, 'icons replaced by text labels');
  assert.match(html, /class="sec-mini sec-lv\d"[^>]*>Terror \d/);
  assert.match(html, /class="sec-mini sec-lv\d"[^>]*>Protest \d/);
  assert.match(html, /class="sec-mini sec-theft-high"[^>]*>Theft·High/);
  for (const key of F.KEYS) {
    const s = city[key].score;
    const aria = key === 'theft'
      ? t('security.miniTheftAria')
        .replace('{name}', t('security.theft')).replace('{tier}', t('security.tierHigh'))
      : t('security.miniAria').replace('{name}', t('security.' + key))
        .replace('{n}', String(s)).replace('{level}', t('security.level.' + s));
    assert.ok(html.includes('aria-label="' + F.esc(aria) + '"'), `missing aria-label for ${key}`);
  }
  const zh = F.cityListIcons(city, (k) => FULL.t(k, 'zh'), MENTIONS, 'ID:bali');
  assert.ok(zh.includes(F.esc(FULL.t('security.shortTerror', 'zh'))), 'zh short label');
  assert.ok(zh.includes('盗抢·高发'));
  assert.ok(!zh.includes('Terror'), 'English label leaked into zh');
});

test('theft short label shows the tier for typical and low cities too', () => {
  const typical = F.cityListIcons(DATA.cities['TH:bangkok'], t, MENTIONS, 'TH:bangkok');
  assert.match(typical, /sec-theft-typical"[^>]*>Theft·Typical/);
  const low = F.cityListIcons(DATA.cities['VN:hanoi'], t, MENTIONS, 'VN:hanoi');
  assert.match(low, /sec-theft-low"[^>]*>Theft·Low/);
  const zh = F.cityListIcons(DATA.cities['VN:hanoi'], (k) => FULL.t(k, 'zh'), MENTIONS, 'VN:hanoi');
  assert.match(zh, /盗抢·较少/);
});

test('wallet tag appears only for officially named cities', () => {
  assert.equal(F.walletTag('VN:hanoi', DATA.cities['VN:hanoi'], t, MENTIONS), '', 'unnamed low city');
  assert.equal(F.walletTag('TH:bangkok', DATA.cities['TH:bangkok'], t, MENTIONS), '', 'unnamed typical city');
  const bali = F.walletTag('ID:bali', DATA.cities['ID:bali'], t, MENTIONS);
  assert.match(bali, /class="sec-wallet sec-wallet-high"/);
  assert.match(bali, /data-security-wallet="1"/);
  assert.ok(bali.includes(t('security.walletReminder')));
  assert.doesNotMatch(bali, /Country-level estimate/, 'named tag carries no national-estimate label');
  assert.doesNotMatch(bali, /<button|<a /, 'no button or link inside the summary tag');
  assert.match(F.walletTag('PH:manila', DATA.cities['PH:manila'], t, MENTIONS), /sec-wallet-high/);
  assert.equal(F.walletTag('ID:bali', DATA.cities['ID:bali'], t, null), '', 'no tag when snapshot failed');
});

test('security i18n keys are complete in five languages for the new city-list copy', () => {
  const keys = ['security.walletReminder', 'security.miniAria', 'security.tierHigh',
    'security.tierTypical', 'security.tierLow', 'security.shortTerror',
    'security.shortProtest', 'security.shortTheft', 'security.miniTheftAria',
    'security.walletAria', 'security.theftEvidence', 'security.mainConcern',
    'security.concernTerror', 'security.concernProtest', 'security.concernTheft',
    'security.officialTheftNotice', 'security.officialTheftTip',
    'security.weatherPrefix', 'security.weatherAria'];
  for (const key of keys) {
    assert.equal(FULL.dict[key] && FULL.dict[key].length, 5, `${key} must have five translations`);
    for (const v of FULL.dict[key]) assert.ok(typeof v === 'string' && v.trim(), `${key} empty`);
    assert.equal(ZH.dict[key] && ZH.dict[key][0], FULL.dict[key][0], `${key} zh mismatch`);
  }
  assert.match(FULL.t('security.walletReminder', 'zh'), /小心钱包/);
  assert.match(FULL.t('security.walletReminder', 'en'), /wallet/i);
  assert.match(FULL.t('security.officialTheftTip', 'zh'), /摘要，以原文为准/);
  assert.doesNotMatch(FULL.t('security.officialTheftTip', 'en'), /摘要/);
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

test('css keeps short labels and the wallet tag on one line at 390px', () => {
  const css = read('css/security.css');
  assert.match(css, /\.city-row summary \.sec-mini-icons[^}]*white-space:nowrap/);
  assert.match(css, /\.city-row summary \.sec-mini[^}]*white-space:nowrap/);
  assert.match(css, /\.city-row summary \.sec-wallet[^}]*white-space:nowrap/);
  assert.match(css, /\.sec-row \.sec-name[^}]*white-space:nowrap/);
  assert.match(css, /\.sec-tier[^}]*white-space:nowrap/);
  assert.doesNotMatch(css, /sec-wallet-normal|sec-wallet-alert|sec-wallet-danger/,
    'old wallet-tone colour rules must be gone');
});

/* The JS tier token (sec-<kind>-<tier>) and the CSS selector must agree, with
 * high=red, typical=orange/yellow, low=green in all three render contexts. */
test('theft tier classes resolve to three distinct CSS backgrounds red/orange/green', () => {
  const css = read('css/security.css');
  const bg = (cls) => {
    const re = new RegExp('\\.' + cls + '[^{]*\\{[^}]*?background:\\s*(#[0-9a-fA-F]{6})', 'i');
    const m = re.exec(css);
    assert.ok(m, `CSS must define a background for .${cls}`);
    return m[1].toLowerCase();
  };
  const expected = { high: '#cf3f45', typical: '#d39b16', low: '#2e9e6b' };
  const emitted = {
    'ID:bali': 'high', 'TH:bangkok': 'typical', 'VN:hanoi': 'low'
  };
  for (const [key, tier] of Object.entries(emitted)) {
    const m = new RegExp('sec-mini sec-theft-(high|typical|low)').exec(
      F.cityListIcons(DATA.cities[key], t, MENTIONS, key));
    assert.ok(m, `${key} short label must carry a tier class`);
    assert.equal(m[1], tier);
    for (const kind of ['sec-theft', 'sec-tier', 'sec-wallet']) {
      assert.equal(bg(kind + '-' + tier), expected[tier], `${kind}-${tier} background`);
    }
  }
  assert.equal(new Set(Object.values(expected)).size, 3);
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  assert.ok(rgb(expected.typical)[1] > rgb(expected.high)[1], 'typical reads orange, high red');
  assert.ok(rgb(expected.low)[0] < rgb(expected.typical)[0], 'low reads green, typical orange');
  const wallet = F.walletTag('ID:bali', DATA.cities['ID:bali'], t, MENTIONS);
  assert.match(wallet, /class="sec-wallet sec-wallet-high"/);
});

/* YETU-LINK-01 commit 2: every score row is an expandable, keyboard-usable
 * <details>, in both languages, for all nine countries and every city. */
const SLUG = {
  VN: 'vietnam', TH: 'thailand', MY: 'malaysia', SG: 'singapore', ID: 'indonesia',
  PH: 'philippines', KH: 'cambodia', LA: 'laos', CN: 'china'
};

test('every country and city score is an expandable details row in zh and en', () => {
  for (const iso of Object.keys(DATA.countries)) {
    for (const lang of ['zh', 'en']) {
      const html = F.renderCountryPanel(DATA, iso, (k) => FULL.t(k, lang), lang);
      assert.match(html, /<details class="sec-overall-box">/, `${iso}/${lang} overall`);
      assert.match(html, /<summary>/, `${iso}/${lang} overall summary`);
      assert.equal((html.match(/<details class="sec-row"/g) || []).length, 3, `${iso}/${lang} three rows`);
      assert.equal((html.match(/<summary>/g) || []).length, 4, `${iso}/${lang} four disclosures`);
    }
  }
  for (const key of Object.keys(DATA.cities)) {
    for (const lang of ['zh', 'en']) {
      const html = F.renderCityPanel(DATA, key, (k) => FULL.t(k, lang), lang);
      assert.match(html, /<details class="sec-overall-box">/, key);
      assert.equal((html.match(/<details class="sec-row"/g) || []).length, 3, key);
      assert.equal((html.match(/<summary>/g) || []).length, 4, key);
    }
  }
});

/* Unrest chapter ids differ per country on the live FCDO pages. Singapore and
 * the Philippines do not have a #political-situation chapter at all. */
const UNREST_ANCHOR = {
  VN: 'political-situation', TH: 'political-situation', MY: 'political-situation',
  ID: 'political-situation', KH: 'political-situation', LA: 'political-situation',
  CN: 'political-situation',
  SG: 'protests-and-public-demonstrations', PH: 'demonstrations-and-rallies'
};

test('expanded explanations link to three official pages with correct FCDO anchors', () => {
  for (const iso of Object.keys(SLUG)) {
    const slug = SLUG[iso];
    const html = F.renderCountryPanel(DATA, iso, t, 'en');
    for (const url of [
      `https://www.gov.uk/foreign-travel-advice/${slug}`,
      `https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories/${slug}-travel-advisory.html`,
      `https://travel.gc.ca/destinations/${slug}`
    ]) assert.ok(html.includes(url), `${iso} missing ${url}`);
    for (const anchor of ['terrorism', UNREST_ANCHOR[iso], 'crime']) {
      assert.ok(html.includes(
        `https://www.gov.uk/foreign-travel-advice/${slug}/safety-and-security#${anchor}`),
        `${iso} missing FCDO #${anchor}`);
    }
  }
});

test('zh summaries start with the required prefix; en has English explanations', () => {
  const prefix = '摘要，以原文为准：';
  const enPrefix = 'Summary (original text prevails):';
  for (const iso of Object.keys(DATA.countries)) {
    const zh = F.renderCountryPanel(DATA, iso, (k) => FULL.t(k, 'zh'), 'zh');
    assert.equal((zh.match(/摘要，以原文为准：/g) || []).length, 4, `${iso} zh country`);
    assert.ok(F.renderCountryPanel(DATA, iso, t, 'en').includes(enPrefix), `${iso} en country`);
  }
  for (const key of Object.keys(DATA.cities)) {
    const zh = F.renderCityPanel(DATA, key, (k) => FULL.t(k, 'zh'), 'zh');
    assert.equal((zh.match(/摘要，以原文为准：/g) || []).length, 4, `${key} zh city`);
    assert.ok(F.renderCityPanel(DATA, key, t, 'en').includes(enPrefix), `${key} en city`);
  }
});

test('FCDO raw sentence is quoted verbatim in English in every language', () => {
  const raw = DATA.countries.VN.indicators.terrorism.sources.find((s) => s.id === 'fcdo').raw;
  for (const lang of LANGS) {
    const html = F.renderCountryPanel(DATA, 'VN', (k) => FULL.t(k, lang), lang);
    assert.ok(html.includes('<q class="sec-original">' + F.esc(raw) + '</q>'), lang);
  }
});

test('scoring-detail i18n keys are complete in five languages and the zh-only pack', () => {
  const keys = [
    'security.expandAria', 'security.sourceUpdated', 'security.used', 'security.summaryPrefix',
    'security.summaryPartial', 'security.summaryOverall', 'security.overallRule', 'security.floorNote',
    'security.terrorRule', 'security.baseRule', 'security.tier', 'security.bonus',
    'security.summaryTerror', 'security.summaryBase', 'security.nationalScore',
    'security.components', 'security.nationalBase', 'security.gdeltCorrection',
    'security.adjusted', 'security.notAdjusted', 'security.eventsLine', 'security.radius',
    'security.gdeltHome', 'security.gdeltAbout', 'security.sourceLabel',
    'security.estimateNote', 'security.summaryCityOverall', 'security.summaryCityPart',
    'security.summaryCityTheft'
  ];
  for (const key of keys) {
    assert.equal(FULL.dict[key] && FULL.dict[key].length, 5, `${key} needs five translations`);
    for (const v of FULL.dict[key]) assert.ok(typeof v === 'string' && v.trim(), `${key} empty`);
    assert.equal(ZH.dict[key] && ZH.dict[key][0], FULL.dict[key][0], `${key} zh mismatch`);
  }
});

test('CSS keeps summary short labels and caret on one line at 390px', () => {
  const css = read('css/security.css');
  assert.match(css, /\.sec-row\s*\{[^}]*display:block/);
  assert.match(css, /\.sec-row>summary\s*\{[^}]*display:flex[^}]*\}/);
  assert.match(css, /\.sec-caret\s*\{[^}]*white-space:nowrap/);
  assert.match(css, /\.sec-detail-score\s*\{[^}]*white-space:nowrap/);
});

/* ---- YETU-LINK-01 WB4: tiers, main concern, notice, weather badge ---- */

test('theftTier: named = high, nationalScore 2 = typical, 1 = low, missing data still estimates', () => {
  assert.equal(F.theftTier('ID:bali', DATA.cities['ID:bali'], MENTIONS, t).id, 'high');
  assert.equal(F.theftTier('PH:cebu', DATA.cities['PH:cebu'], MENTIONS, t).estimate, false);
  const typical = F.theftTier('TH:bangkok', DATA.cities['TH:bangkok'], MENTIONS, t);
  assert.equal(typical.id, 'typical');
  assert.equal(typical.estimate, true);
  assert.equal(typical.label, t('security.tierTypical'));
  const low = F.theftTier('VN:hanoi', DATA.cities['VN:hanoi'], MENTIONS, t);
  assert.equal(low.id, 'low');
  assert.equal(low.estimate, true);
  assert.equal(F.theftTier('ID:bali', DATA.cities['ID:bali'], null, t).id, 'typical');
  assert.equal(F.theftTier('VN:hanoi', DATA.cities['VN:hanoi'], null, t).id, 'low');
});

test('named theft row keeps its numeric badge and shows the tier word; estimate only on estimates', () => {
  const bali = F.renderCityPanel(DATA, 'ID:bali', t, 'en', MENTIONS);
  assert.match(bali, /data-part="theft"/);
  assert.match(bali, /sec-tier-high/);
  assert.ok(bali.includes(F.esc(t('security.tierHigh'))));
  assert.match(bali, /class="sec-badge sec-lv\d"/, 'numeric badge retained');
  assert.match(bali, /sec-mentions-list/, 'named city shows the naming evidence');
  const hanoi = F.renderCityPanel(DATA, 'VN:hanoi', t, 'en', MENTIONS);
  assert.match(hanoi, /sec-tier-low/);
  assert.doesNotMatch(hanoi, /sec-mentions-list/, 'unnamed city shows no naming evidence');
  assert.equal((hanoi.match(/Country-level estimate/g) || []).length, 1);
});

test('main concern picks the highest score and breaks ties terror > protest > theft', () => {
  const city = (a, b, c) => ({ terrorism: { score: a }, unrest: { score: b }, theft: { score: c, nationalScore: 1 } });
  assert.equal(F.mainConcern(city(3, 4, 5), t, MENTIONS, 'X:a'), 'Main concern: Theft (Low)');
  assert.equal(F.mainConcern(city(5, 3, 2), t, MENTIONS, 'X:a'), 'Main concern: Terror (5)');
  assert.equal(F.mainConcern(city(2, 4, 3), t, MENTIONS, 'X:a'), 'Main concern: Protest (4)');
  // ties: earlier item wins
  assert.equal(F.mainConcern(city(4, 4, 2), t, MENTIONS, 'X:a'), 'Main concern: Terror (4)');
  assert.equal(F.mainConcern(city(2, 4, 4), t, MENTIONS, 'X:a'), 'Main concern: Protest (4)');
  assert.equal(F.mainConcern(city(4, 4, 4), t, MENTIONS, 'X:a'), 'Main concern: Terror (4)');
  const zhCity = DATA.cities['VN:hanoi'];
  assert.match(F.mainConcernLine(zhCity, (k) => FULL.t(k, 'zh'), MENTIONS, 'VN:hanoi'),
    /主要注意：恐袭（2）/);
});

test('country notice renders once per supported country and is empty otherwise', () => {
  const notice = F.renderCountryTheftNotice(MENTIONS, 'TH', t);
  assert.equal((notice.match(/data-security-theft-notice="1"/g) || []).length, 1);
  assert.match(notice, /Official belongings-safety notice/);
  assert.match(notice, /<q class="sec-original">carry your valuables and cash securely[^<]*<\/q>/);
  assert.match(notice, /<q class="sec-original">Petty crime, such as purse snatching[^<]*<\/q>/);
  assert.match(notice, /Official tip: keep your belongings safe/);
  assert.equal(F.renderCountryTheftNotice(MENTIONS, 'XX', t), '');
  assert.equal(F.renderCountryTheftNotice(null, 'TH', t), '', 'no notice when snapshot failed');
  const zh = F.renderCountryTheftNotice(MENTIONS, 'TH', (k) => FULL.t(k, 'zh'));
  assert.match(zh, /摘要，以原文为准/);
});

test('naming evidence links are human-facing and carry the full verbatim sentence', () => {
  const bali = F.mentionEvidenceList(MENTIONS, 'ID:bali', t);
  assert.match(bali, /href="https:\/\/www\.gov\.uk\/foreign-travel-advice\/indonesia\/safety-and-security#protecting-your-belongings"/);
  assert.match(bali, /href="https:\/\/travel\.gc\.ca\/destinations\/indonesia"/);
  assert.ok(bali.includes(F.esc('There are often reports of bag-snatching in Bali.')));
  assert.ok(bali.includes('December 2026'), 'canada lastUpdated shown');
  assert.equal(F.mentionEvidenceList(MENTIONS, 'VN:hanoi', t), '');
  for (const re of [/\/api\//, /\.json/, /\.xml/, /\/_res\/rss\//]) {
    assert.doesNotMatch(bali, re, `evidence leaked ${re}`);
  }
});

function fakeBadge(text) {
  return {
    attrs: {},
    childNodes: [{ nodeType: 3, nodeValue: text }],
    getAttribute(k) { return this.attrs[k] || null; },
    setAttribute(k, v) { this.attrs[k] = v; }
  };
}

test('weather badge is prefixed exactly once and gets a localized aria-label', () => {
  const badge = fakeBadge('留意');
  assert.equal(F.applyWeatherBadge(badge, t), true);
  assert.equal(badge.childNodes[0].nodeValue, 'Weather · 留意');
  assert.equal(badge.getAttribute('data-security-weather'), '1');
  assert.equal(badge.getAttribute('aria-label'), 'Weather risk: 留意');
  assert.equal(F.applyWeatherBadge(badge, t), false, 'second call is a no-op');
  assert.equal(F.applyWeatherBadge(badge, t), false, 'third call is a no-op');
  assert.equal(badge.childNodes[0].nodeValue, 'Weather · 留意', 'never Weather · Weather ·');
  const zh = fakeBadge('警告');
  F.applyWeatherBadge(zh, (k) => FULL.t(k, 'zh'));
  assert.equal(zh.childNodes[0].nodeValue, '天气·警告');
  assert.equal(zh.getAttribute('aria-label'), '天气风险：警告');
});

test('rendered notice and evidence hrefs stay human-facing in every language', () => {
  const banned = [/\/api\//, /\.json/, /\.xml/, /\/_res\/rss\//,
    /data\.international\.gc\.ca/, /data\.gdeltproject\.org/];
  for (const lang of LANGS) {
    const tr = (k) => FULL.t(k, lang);
    const html = F.renderCountryTheftNotice(MENTIONS, 'VN', tr) +
      F.renderCityPanel(DATA, 'ID:bali', tr, lang, MENTIONS);
    for (const re of banned) assert.doesNotMatch(html, re, `${lang} leaked ${re}`);
  }
});

/* ---- YETU-LINK-01 WB5: licence names, Canada live text, news links ---- */

test('licence display names are human-facing and keep the verbatim attributions', () => {
  for (const key of ['security.lic.fcdo', 'security.lic.usState',
    'security.lic.canada', 'security.lic.gdelt']) {
    for (const lang of LANGS) {
      assert.doesNotMatch(FULL.t(key, lang), /Content API|RSS|open data/i, `${key}/${lang}`);
    }
  }
  assert.match(FULL.t('security.lic.fcdo', 'zh'), /英国外交部旅行建议（OGL v3\.0）/);
  assert.match(FULL.t('security.lic.fcdo', 'en'), /UK Foreign Office travel advice \(OGL v3\.0\)/);
  assert.match(FULL.t('security.lic.usState', 'zh'), /美国国务院旅行建议（公有领域）/);
  assert.match(FULL.t('security.lic.usState', 'en'), /US Department of State travel advisories \(public domain\)/);
  assert.match(FULL.t('security.lic.canada', 'zh'), /加拿大政府旅行建议（开放政府许可－加拿大）/);
  assert.match(FULL.t('security.lic.canada', 'en'), /Government of Canada travel advice \(Open Government Licence – Canada\)/);
  assert.match(FULL.t('security.lic.gdelt', 'zh'), /GDELT 项目/);
  assert.match(FULL.t('security.lic.gdelt', 'en'), /GDELT Project/);
  assert.match(FULL.t('security.lic.fcdo', 'en'),
    /Contains public sector information licensed under the Open Government Licence v3\.0/);
  assert.match(FULL.t('security.lic.canada', 'en'),
    /Contains information licensed under the Open Government Licence – Canada\./);
  assert.match(FULL.t('security.canadaNoMention', 'en'),
    /This source does not mention this item separately/);
  assert.match(FULL.t('security.newsReportsNote', 'en'),
    /News reports, not an official conclusion/);
});

test('US original sentences are never quoted in any expanded detail', () => {
  const usRaws = new Set();
  const add = (s) => {
    if (s && s.id === 'usState' && s.raw && String(s.raw).length >= 8) usRaws.add(String(s.raw));
  };
  for (const c of Object.values(DATA.countries)) {
    ((c.overall && c.overall.sources) || []).forEach(add);
    for (const ind of Object.values(c.indicators || {})) (ind.sources || []).forEach(add);
  }
  assert.ok(usRaws.size > 0, 'fixture must contain US raw sentences');
  for (const lang of LANGS) {
    const tr = (k) => FULL.t(k, lang);
    const html = F.renderCountryPanel(DATA, 'VN', tr, lang, CANADA) +
      F.renderCityPanel(DATA, 'VN:hanoi', tr, lang, MENTIONS, CANADA);
    for (const raw of usRaws) {
      assert.ok(!html.includes('<q class="sec-original">' + F.esc(raw) + '</q>'),
        `${lang} leaked US original: ${raw}`);
    }
    assert.match(html, /travel\.state\.gov\/content\/travel\/en\/traveladvisories/,
      'the US link itself is still rendered');
  }
});

test('Canada details use live excerpts, lastUpdated and a fallback note', () => {
  const live = CANADA.countries.TH.excerpts.unrest;
  const stale = DATA.countries.TH.indicators.unrest.sources.find((s) => s.id === 'canada').raw;
  const html = F.renderCountryPanel(DATA, 'TH', t, 'en', CANADA);
  assert.ok(html.includes(F.esc(live)), 'live excerpt rendered verbatim');
  assert.ok(!html.includes('<q class="sec-original">' + F.esc(stale) + '</q>'),
    'stale 2014 raw not quoted');
  assert.ok(html.includes(CANADA.countries.TH.lastUpdated), 'page lastUpdated shown as small text');
  assert.match(html, /class="sec-last-updated"/);
  const nullLive = F.renderCountryPanel(DATA, 'VN', t, 'en', CANADA);
  assert.ok(nullLive.includes(t('security.canadaNoMention')), 'null excerpt -> fallback note');
  const noFile = F.renderCountryPanel(DATA, 'TH', t, 'en', null);
  assert.ok(noFile.includes(t('security.canadaNoMention')), 'missing snapshot -> fallback note');
  assert.ok(!noFile.includes(F.esc(live)));
  assert.doesNotMatch(F.countryOverallDetail(DATA, 'VN', t, 'en', CANADA),
    /<q class="sec-original">0<\/q>/, 'overall never quotes the raw level code');
  assert.doesNotMatch(F.cityOverallDetail(DATA, 'VN:hanoi', t, 'en', CANADA),
    /<q class="sec-original">0<\/q>/);
});

test('city news links hide ok===false, reject non-http and carry the disclaimer', () => {
  const data = JSON.parse(JSON.stringify(DATA));
  const key = 'VN:hanoi';
  data.cities[key].newsLinks = {
    terrorism: [
      { url: 'https://news.example/a', stamp: '20261214T120000Z', sqlDate: '20261214', status: 200, ok: true },
      { url: 'https://news.example/b', stamp: '20261213T120000Z', sqlDate: '20261213', status: 404, ok: false },
      { url: 'javascript:alert(1)', stamp: '', sqlDate: '', status: 200, ok: true }
    ],
    unrest: []
  };
  const html = F.renderCityPanel(data, key, t, 'en', MENTIONS);
  assert.match(html, /https:\/\/news\.example\/a/);
  assert.doesNotMatch(html, /news\.example\/b/, 'ok===false hidden');
  assert.doesNotMatch(html, /javascript:/);
  assert.ok(html.includes(t('security.newsReportsNote')));
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, /target="_blank"/);
  assert.equal((html.match(/class="sec-news-links"/g) || []).length, 1,
    'no news block for unrest (empty) or theft');
  assert.ok(SRC.includes("loadJson('data/canada-live.json')"), 'runtime loads the Canada snapshot');
});

test('news link stamps render as fixed UTC text in every language', () => {
  assert.equal(F.fmtNewsStamp('20261105060000'), '2026-11-05 06:00 UTC');
  assert.equal(F.fmtNewsStamp('20261105T06:00:00Z'), '2026-11-05 06:00 UTC');
  assert.equal(F.fmtNewsStamp('20261105T060000Z'), '2026-11-05 06:00 UTC');
  assert.equal(F.fmtNewsStamp('not-a-stamp'), 'not-a-stamp');
  assert.equal(F.fmtNewsStamp('20261305060000'), '20261305060000', 'invalid date shown as-is');

  const data = JSON.parse(JSON.stringify(DATA));
  const key = 'SG:jurong';
  data.cities[key].newsLinks = {
    terrorism: [
      { url: 'https://news.example/a', stamp: '20261105060000', ok: true },
      { url: 'https://news.example/b', stamp: '20261105T06:00:00Z', ok: true },
      { url: 'https://news.example/c', stamp: 'not-a-stamp', ok: true }
    ],
    unrest: []
  };
  for (const lang of LANGS) {
    const html = F.renderCityPanel(data, key, (k) => FULL.t(k, lang), lang, MENTIONS);
    // Rule change: the full UTC time is no longer visible link text; it now
    // lives in the stamp span's title attribute.
    assert.equal((html.match(/title="2026-11-05 06:00 UTC"/g) || []).length, 2,
      `UTC stamp title count in ${lang}`);
    assert.ok(html.replace(/<[^>]*>/g, '').includes('news.example · 2026-11-05'),
      `domain and date visible in ${lang}`);
    assert.doesNotMatch(html, /not-a-stamp/, `unparseable stamp no longer shown in ${lang}`);
    assert.doesNotMatch(html, /Nov 5, 2026|2026年11月5日/, `no localized date in ${lang}`);
  }
  // The two specifically required pages: full UTC time in the title attribute.
  assert.match(F.renderCityPanel(data, key, (k) => FULL.t(k, 'zh'), 'zh', MENTIONS),
    /title="2026-11-05 06:00 UTC"/);
  assert.match(F.renderCityPanel(data, key, t, 'en', MENTIONS),
    /title="2026-11-05 06:00 UTC"/);
});

test('floor note appears only when the composite was raised, in Chinese and English', () => {
  const data = JSON.parse(JSON.stringify(DATA));
  for (const node of [data.countries.TH.overall, data.cities['TH:bangkok'].overall]) {
    node.floorApplied = true;
    node.floorItem = 'terrorism';
    node.floorMax = 5;
    node.score = 4;
  }
  const expected = {
    zh: '因恐怖主义单项为 5，综合等级上调至 4',
    en: 'Because Terrorism is rated 5, the overall level is raised to 4'
  };
  for (const lang of ['zh', 'en']) {
    const tt = (k) => FULL.t(k, lang);
    const countryHtml = F.renderCountryPanel(data, 'TH', tt, lang, null);
    const cityHtml = F.renderCityPanel(data, 'TH:bangkok', tt, lang, MENTIONS);
    assert.ok(countryHtml.includes(expected[lang]), `${lang} country floor note`);
    assert.ok(cityHtml.includes(expected[lang]), `${lang} city floor note`);
    assert.equal((countryHtml.match(/class="sec-floor-note"/g) || []).length, 1);
    assert.equal((cityHtml.match(/class="sec-floor-note"/g) || []).length, 1);
  }

  // Not raised: no note on any language page.
  const plain = JSON.parse(JSON.stringify(DATA));
  plain.countries.VN.overall.floorApplied = false;
  plain.cities['VN:hcm'].overall.floorApplied = false;
  for (const lang of LANGS) {
    const tt = (k) => FULL.t(k, lang);
    assert.doesNotMatch(F.renderCountryPanel(plain, 'VN', tt, lang, null), /sec-floor-note/, lang);
    assert.doesNotMatch(F.renderCityPanel(plain, 'VN:hcm', tt, lang, MENTIONS), /sec-floor-note/, lang);
  }
});

test('overall rule and city summary i18n text describe the new floor rule', () => {
  for (const lang of LANGS) {
    assert.match(FULL.t('security.overallRule', lang), /max\(/);
    assert.match(FULL.t('security.summaryCityOverall', lang), /[-−]/);
  }
  assert.match(FULL.t('security.overallRule', 'zh'), /最高单项/);
  assert.match(FULL.t('security.overallRule', 'en'), /highest sub-score/);
  assert.match(FULL.t('security.floorNote', 'zh'), /上调至 \{to\}/);
  assert.match(FULL.t('security.floorNote', 'en'), /raised to \{to\}/);
});

/* ---- YETU-LINK-01 fourth round: news link text = source domain + date ---- */

test('newsDomain extracts the registrable domain and falls back on bad URLs', () => {
  assert.equal(F.newsDomain('https://en.tempo.co/some/path'), 'tempo.co');
  assert.equal(F.newsDomain('https://www.bangkokpost.com/thailand/general/3348901/x'), 'bangkokpost.com');
  assert.equal(F.newsDomain('https://www.thejakartapost.com/news/2026/11/05/x'), 'thejakartapost.com');
  assert.equal(F.newsDomain('https://www.businesstimes.com.sg/international/x'), 'businesstimes.com.sg');
  assert.equal(F.newsDomain('https://www.bbc.co.uk/news/x'), 'bbc.co.uk');
  assert.equal(F.newsDomain('https://news.newswit.com/en/x'), 'newswit.com');
  assert.equal(F.newsDomain('not-a-url'), 'not-a-url', 'unparseable URL falls back verbatim');
  assert.equal(F.newsDomain('https://example.com:8080/a/b'), 'example.com', 'port ignored');
  assert.equal(F.newsDomain('https://WWW.BangkokPost.COM/thailand/general/x'), 'bangkokpost.com', 'host lowercased');
});

test('news link text is the source domain, not the full URL; href is unchanged', () => {
  const url = 'https://www.bangkokpost.com/thailand/general/3348901/pak-kret-policeman-shunted-after-assault-complaint';
  const data = JSON.parse(JSON.stringify(DATA));
  data.cities['TH:bangkok'].newsLinks = {
    terrorism: [{ url: url, stamp: '20261105060000', ok: true }],
    unrest: []
  };
  const html = F.renderCityPanel(data, 'TH:bangkok', t, 'en', MENTIONS);
  assert.ok(html.includes('href="' + F.esc(url) + '"'), 'href still the original URL');
  const texts = [...html.matchAll(/<a href="[^"]*"[^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);
  assert.ok(texts.includes('bangkokpost.com'), 'link text is the domain');
  assert.ok(texts.every((txt) => !txt.includes('/')), 'no URL path appears as link text');
  assert.match(html,
    /<\/a><span class="sec-news-stamp" title="2026-11-05 06:00 UTC"> · 2026-11-05<\/span>/);
});

test('visible news text is "domain · date" on every language page', () => {
  for (const lang of LANGS) {
    const html = F.renderCityPanel(DATA, 'TH:bangkok', (k) => FULL.t(k, lang), lang, MENTIONS);
    assert.ok(html.replace(/<[^>]*>/g, '').includes('bangkokpost.com · 2026-11-05'),
      `${lang} visible news text`);
    const linkTexts = [...html.matchAll(/<a href="[^"]*"[^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);
    assert.ok(linkTexts.includes('bangkokpost.com'), `${lang} link text is the domain`);
    assert.ok(linkTexts.every((txt) => !txt.includes('/')), `${lang} no URL path in link text`);
  }
});

test('unparseable stamp shows only the domain with no dangling middle dot', () => {
  const data = JSON.parse(JSON.stringify(DATA));
  data.cities['TH:bangkok'].newsLinks = {
    terrorism: [{ url: 'https://www.bangkokpost.com/thailand/general/x', stamp: 'not-a-stamp', ok: true }],
    unrest: []
  };
  const html = F.renderCityPanel(data, 'TH:bangkok', t, 'en', MENTIONS);
  const news = html.match(/<div class="sec-news-links">[\s\S]*?<\/ul><\/div>/);
  assert.ok(news, 'news block exists');
  assert.match(news[0], />bangkokpost\.com<\/a>/);
  assert.doesNotMatch(news[0], / · /, 'no middle dot when the stamp cannot be parsed');
  assert.doesNotMatch(news[0], /sec-news-stamp/, 'no stamp span at all');
});

test('news link CSS wraps only when needed', () => {
  const css = read('css/security.css');
  assert.match(css, /\.sec-news-links a\{[^}]*overflow-wrap:anywhere/);
  assert.doesNotMatch(css, /\.sec-news-links a\{[^}]*word-break:break-all/);
});
