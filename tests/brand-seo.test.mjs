import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const read = file => fs.readFileSync(new URL(file, root), 'utf8');

test('GA4 remains gated to production and waits for consent', () => {
  const app = read('js/app.js');
  assert.match(app, /var GA_MEASUREMENT_ID = 'G-GX775Z6J31'/);
  assert.match(app, /var consentEnabled = GA_MEASUREMENT_ID && location\.hostname === 'vietnamstephen\.github\.io'/);
  assert.match(app, /if \(consentEnabled\) initConsent\(\)/);
  assert.match(app, /gtag\('consent', 'default', \{ ad_storage: 'denied', analytics_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' \}\)/);
  assert.match(app, /function loadAnalytics\(\)[\s\S]*?googletagmanager\.com\/gtag\/js[\s\S]*?gtag\('config', GA_MEASUREMENT_ID\)/);
  assert.match(app, /if \(value === 'accepted'\)[\s\S]*?loadAnalytics\(\)/);
  assert.doesNotMatch(app, /googletagmanager\.com\/gtm\.js|GTM-MWQ554GB/);
});

const production = 'vietnamstephen.github.io';
const measurementId = 'G-GX775Z6J31';
for (const [hostname, id, choice, expected] of [
  [production, measurementId, 'accepted', 1],
  ['localhost', measurementId, 'accepted', 0],
  ['127.0.0.1', measurementId, 'accepted', 0],
  [production, '', 'accepted', 0],
  [production, measurementId, 'rejected', 0],
  [production, measurementId, null, 0],
]) {
  test(`GA4 injection count on ${hostname}, ID ${id || '(empty)'}, consent ${choice || '(unset)'}`, () => {
    const scripts = [];
    const window = { SEA_RISK: {}, I18N: { order: { en: 1 }, t: key => key } };
    const banner = {
      setAttribute() {},
      querySelector: () => ({ addEventListener() {}, setAttribute() {} }),
    };
    const document = {
      createElement: tag => tag === 'script' ? { dataset: {} } : banner,
      head: { appendChild: script => scripts.push(script) },
      querySelector: selector => selector === 'script[data-sea-gtag]' &&
        scripts.find(script => 'seaGtag' in script.dataset),
      documentElement: { setAttribute() {} },
      body: {
        appendChild() {},
        getAttribute: name => ({ 'data-page': 'country', 'data-country': 'th' })[name],
      },
      addEventListener() {},
    };
    // A shared country URL finishes consent initialization and redirects before weather rendering.
    const context = {
      window, document, URLSearchParams,
      location: { hostname, search: '?lang=en&c=vn', hash: '', replace() {} },
      localStorage: { getItem: key => key === 'sea_analytics_consent' ? choice : null },
    };
    const app = read('js/app.js').replace(`'${measurementId}'`, `'${id}'`);
    for (let run = 0; run < 2; run++) {
      vm.runInNewContext(app, context);
      assert.deepEqual(scripts.map(script => script.src),
        expected ? [`https://www.googletagmanager.com/gtag/js?id=${id}`] : []);
    }
  });
}

test('all five localized brand strings follow the approved spelling', () => {
  const i18n = read('js/i18n.js');
  assert.match(i18n, /'app\.title': \['椰途', '椰途 Yetu', '椰途 Yetu', '椰途 Yetu', '椰途 Yetu'\]/);
  for (const file of ['index.html', 'vn.html', 'th.html']) {
    assert.match(read(file), /google-site-verification/);
    if (file === "index.html") assert.ok(read(file).includes('<meta name="google-site-verification" content="MmMrQ4WDsXaVg9U3XOjLqo5lxE4pIyLBxzjMxAqQT-M" />'));
    if (file === "index.html") assert.ok(read(file).includes('<meta name="google-site-verification" content="oY_OEjgf2vxLNr432av0qf_ePJnYVgWMDlOcG9QbMMs" />'));
    else assert.match(read(file), /<meta name="google-site-verification" content="">/);
    assert.match(read(file), /rel="canonical"/);
  }
});

test('sitemap is well-formed XML and includes Vietnam and Thailand city URLs', () => {
  const xml = read('sitemap.xml');
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">[\s\S]*<\/urlset>\n$/);
  for (const url of ['vn.html', 'th.html', 'vn.html?city=hcm', 'th.html?city=bangkok']) assert.ok(xml.includes(url), `missing ${url}`);
  assert.match(read('robots.txt'), /Sitemap: https:\/\/vietnamstephen\.github\.io\/sea-travel-weather\/sitemap\.xml/);
});
