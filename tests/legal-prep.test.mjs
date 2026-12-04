import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const app = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const pages = fs.readFileSync(new URL('../js/payment-pages.js', import.meta.url), 'utf8');
const i18n = fs.readFileSync(new URL('../js/i18n.js', import.meta.url), 'utf8');

test('consent defaults to denied and only loads GA after acceptance', () => {
  assert.match(app, /var consentEnabled = GA_MEASUREMENT_ID && location\.hostname === 'vietnamstephen\.github\.io'/);
  assert.match(app, /gtag\('consent', 'default', \{ ad_storage: 'denied', analytics_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' \}\)/);
  assert.match(app, /if \(value === 'accepted'\)[\s\S]*?gtag\('consent', 'update', \{ ad_storage: 'granted', analytics_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted' \}\)[\s\S]*?loadAnalytics\(\)/);
  assert.match(app, /else if \(stored !== 'rejected'\) window\.SEA_CONSENT\.open\(\)/);
  assert.match(app, /localStorage\.setItem\(key, value\)/);
  assert.match(app, /value === 'accepted'[\s\S]*?\} else \{[\s\S]*?analytics_storage: 'denied'[\s\S]*?_ga/);
  assert.match(app, /data-cookie-settings/);
});

test('consent requests the analytics script only after the visitor accepts', () => {
  const requests = [];
  const clicks = {};
  const events = [];
  const elements = new Map();
  const banner = {
    setAttribute() {},
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, {
        setAttribute(name, value) { this[name] = value; },
        addEventListener(event, handler) { clicks[selector] = handler; }
      });
      return elements.get(selector);
    }
  };
  const document = {
    createElement: tag => tag === 'script' ? { dataset: {} } : banner,
    head: { appendChild: script => requests.push(new URL(script.src)) },
    body: { appendChild() {} }, querySelector: selector => selector === 'script[data-sea-gtag]' && requests.length > 0,
    cookie: '', addEventListener() {}
  };
  const context = {
    document, window: {}, LANG: 'en', I: { t: key => key },
    location: { hostname: 'vietnamstephen.github.io', pathname: '/', reload: () => events.push('reload') },
    localStorage: { getItem: () => null, setItem() {} },
    GA_MEASUREMENT_ID: 'test'
  };
  context.window.gtag = (command, action, settings) => {
    if (command === 'consent' && action === 'update') {
      events.push([context.window['ga-disable-test'], { ...settings }]);
    }
  };
  const denied = { ad_storage: 'denied', analytics_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };
  const init = app.slice(app.indexOf('  function initConsent()'), app.indexOf('  var esc ='));
  vm.runInNewContext(init + '\ninitConsent();', context);
  for (const action of ['accept', 'reject']) {
    assert.equal(elements.get('[data-consent-' + action + ']')['aria-label'], 'consent.' + action + 'Label');
  }
  clicks['[data-consent-reject]']();
  assert.deepEqual(events, [[true, denied]]);
  assert.equal(requests.filter(url => /(^|\.)(google-analytics|googletagmanager)\.com$/.test(url.hostname)).length, 0);
  clicks['[data-consent-accept]']();
  assert.deepEqual(requests.map(url => url.origin + url.pathname), ['https://www.googletagmanager.com/gtag/js']);
  assert.equal(context.window['ga-disable-test'], false);
  events.length = 0;
  clicks['[data-consent-reject]']();
  assert.deepEqual(events, [[true, denied], 'reload']);
});

const window = {};
vm.runInNewContext(i18n, { window });
const { dict } = window.I18N;

test('the repository and GitHub workflows stay free of the retired documentation directory', () => {
  assert.equal(fs.existsSync(new URL('../docs', import.meta.url)), false);
  const workflows = new URL('../.github/workflows/', import.meta.url);
  for (const file of fs.readdirSync(workflows, { recursive: true })) {
    if (/\.ya?ml$/i.test(file)) {
      assert.doesNotMatch(fs.readFileSync(new URL(file, workflows), 'utf8'), /\bdocs\//, file);
    }
  }
});

test('forecast, flood and trend translations stay free of product names', () => {
  const prefixes = ['home.trend', 'country.trend', 'country.citiesHint', 'city.forecast',
    'trip.noWeather', 'map.river', 'adv.flood', 'trend.'];
  for (const prefix of prefixes) {
    const keys = Object.keys(dict).filter(key => key.startsWith(prefix));
    assert.ok(keys.length, `Missing translations for ${prefix}`);
    for (const key of keys) {
      for (const [language, index] of Object.entries(window.I18N.order)) {
        assert.doesNotMatch(dict[key][index], /Trip Pack|行程包/i, `${key} (${language})`);
      }
    }
  }
});

test('all five refund translations cover the three plans, full refunds and renewals', () => {
  const expected = [
    ['7 天', '1 个月', '1 年', '14 天', '全额退款', '续费'],
    ['7-day', '1-month', '1-year', '14 days', 'full refund', 'renewal'],
    ['7 ngày', '1 tháng', '1 năm', '14 ngày', 'hoàn tiền toàn bộ', 'gia hạn'],
    ['7 วัน', '1 เดือน', '1 ปี', '14 วัน', 'คืนเต็มจำนวน', 'ต่ออายุ'],
    ['7 hari', '1 bulan', '1 tahun', '14 hari', 'pengembalian dana penuh', 'perpanjangan']
  ];
  expected.forEach((parts, i) => {
    for (const part of parts) assert.ok(dict['legal.refundSummary'][i].includes(part), part);
    assert.ok(dict['legal.refundInstructions'][i].includes('vietnamstephen@gmail.com'));
  });
});

test('seven-day plan labels stay in pricing keys in every language', () => {
  assert.equal(dict['pricing.segPass7'][1], '7 days');
  const labels = ['Trip Pack access (7 days)', ...dict['pricing.pass7']];
  for (const [key, row] of Object.entries(dict)) {
    if (key === 'pricing.pass7') continue;
    for (const value of row) assert.ok(!labels.some(label => value.includes(label)), key);
  }
});

test('refund page and terms share identical 14-day policy text', () => {
  const html = fs.readFileSync(new URL('../refund.html', import.meta.url), 'utf8');
  const terms = fs.readFileSync(new URL('../terms.html', import.meta.url), 'utf8');
  assert.match(html, /data-page="refund"/);
  assert.match(html, /canonical.*refund\.html/);
  assert.match(pages, /id="refund"[^\n]+legal\.refundSummary[^\n]+legal\.refundInstructions/);
  assert.match(pages, /page === 'terms' \|\| page === 'refund'/);
  assert.match(pages, /class="payment-agreement"[^\n]+legal\.refundSummary/);
  assert.ok(terms.includes('data-page="terms"'));
});

test('all three legal pages stay noindex,nofollow and out of the sitemap', () => {
  const generator = fs.readFileSync(new URL('../scripts/gen_sitemap.mjs', import.meta.url), 'utf8');
  const sitemap = fs.readFileSync(new URL('../sitemap.xml', import.meta.url), 'utf8');
  for (const page of ['terms', 'privacy', 'refund']) {
    const html = fs.readFileSync(new URL('../' + page + '.html', import.meta.url), 'utf8');
    assert.match(html, /<meta name="robots" content="noindex,nofollow">/, page);
    assert.doesNotMatch(generator, new RegExp(page + '\\.html'), page);
    assert.doesNotMatch(sitemap, new RegExp(page + '\\.html'), page);
  }
});

test('localized user copy uses Trip Pack access wording and purchase links exist', () => {
  const localized = i18n.match(/"(?:account\.|pricing\.|trips\.)[^\n]*\[[^\n]+/g) || [];
  const ban = /\bVIP\b|订阅|通行证|通行卡|\bpass\b|\bsubscription\b/i;
  for (const line of localized) assert.doesNotMatch(line, ban, `old product wording in ${line.slice(0, 100)}`);
  assert.match(i18n, /Trip Pack access \(7 days \/ 1 month \/ 1 year\)/);
  assert.match(pages, /href="terms\.html"/);
  assert.match(pages, /href="refund\.html"/);
  assert.match(pages, /payment-agreement/);
  assert.match(i18n, /"consent\.accept": \["接受", "Accept", "Chấp nhận", "ยอมรับ", "Terima"\]/);
  assert.match(i18n, /"consent\.reject": \["拒绝", "Reject", "Từ chối", "ปฏิเสธ", "Tolak"\]/);
});

test('legal and pricing SEO keeps each static canonical and localizes the description in all languages', () => {
  const update = app.slice(app.indexOf('  function updateSeo()'), app.indexOf('  function buildNav()'));
  for (const page of ['terms', 'privacy', 'refund', 'pricing']) {
    const html = fs.readFileSync(new URL('../' + page + '.html', import.meta.url), 'utf8');
    if (page !== 'pricing') assert.match(html, /<meta name="robots" content="noindex,nofollow">/);
    const href = html.match(/rel="canonical" href="([^"]+)"/)[1];
    const content = html.match(/name="description" content="([^"]+)"/)[1];
    assert.equal(href, 'https://vietnamstephen.github.io/sea-travel-weather/' + page + '.html');
    for (const lang of Object.keys(window.I18N.order)) {
      const t = key => window.I18N.t(key, lang);
      const canonical = { href }, description = { content };
      const document = { querySelector: selector => selector.startsWith('link') ? canonical : description };
      vm.runInNewContext(update + '\nupdateSeo();', { PAGE: page, document, t });
      assert.equal(document.title, t(page === 'pricing' ? 'pricing.title' : 'legal.' + page));
      assert.equal(canonical.href, href);
      const descKey = page === 'pricing' ? 'pricing.desc' : 'legal.' + page + 'Desc';
      assert.equal(description.content, t(descKey));
      if (lang === 'zh') assert.equal(t(descKey), content);
      assert.notEqual(description.content, t('app.description'));
    }
  }
});

test('consent choices have translated accessible names and the same pill style', () => {
  const css = fs.readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
  for (const action of ['accept', 'reject']) {
    assert.ok(app.includes('class="pill" data-consent-' + action));
    const labels = dict['consent.' + action + 'Label'];
    assert.equal(new Set(labels).size, 5);
    labels.forEach((label, i) => assert.ok(label.startsWith(dict['consent.' + action][i])));
  }
  assert.match(css, /\.consent-banner button\{[^}]*min-height:44px/);
  assert.match(css, /\[data-cookie-settings\]\{[^}]*min-height:44px/);
  assert.doesNotMatch(css, /\.consent-banner button:first-child/);
});

test('local WorkBuddy files are excluded by the repository ignore rule', () => {
  const ignore = fs.readFileSync(new URL('../.gitignore', import.meta.url), 'utf8');
  assert.match(ignore, /^\.workbuddy\/$/m);
});

test('plan labels are short and Vietnamese refund links use the policy title', () => {
  assert.deepEqual(Array.from(dict['pricing.tripPackShort']), ['行程包', 'Trip Pack', 'Gói Hành trình', 'Trip Pack', 'Trip Pack']);
  for (const key of ['legal.refund', 'pricing.agreementRefund']) {
    assert.equal(dict[key][window.I18N.order.vi], 'Chính sách hoàn tiền');
  }
});

test('legal and pricing descriptions exist in 5 languages; th/id short Trip Pack name matches the page heading', () => {
  for (const key of ['legal.termsDesc', 'legal.privacyDesc', 'legal.refundDesc', 'pricing.desc']) {
    const row = Array.from(dict[key]);
    assert.equal(row.length, 5, key);
    assert.ok(row.every(v => typeof v === 'string' && v.trim()), key);
    assert.equal(new Set(row).size, 5, key);
  }
  const short = Array.from(dict['pricing.tripPackShort']);
  const title = Array.from(dict['pricing.title']);
  for (const i of [3, 4]) assert.ok(title[i].includes(short[i]), `lang ${i}: ${short[i]} not in ${title[i]}`);
});
