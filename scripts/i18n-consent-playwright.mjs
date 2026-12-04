// Consent-banner localization and i18n-pack failure/retry checks.
// Same production-host routing as scripts/legal-prep-playwright.mjs: local files
// are served under the production origin so the consent banner is active.
// Run with NODE_PATH=$HOME/WorkBuddy/pw/node_modules (no packages installed here).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const prod = 'https://vietnamstephen.github.io/sea-travel-weather';
const packPath = '/sea-travel-weather/js/i18n.js';
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' };
const browser = await chromium.launch({ headless: true });

// pack: { mode: 'ok' | '404' | 'abort' | 'invalid', fail: number, delay: ms, compactFirst: bool, requests: [] }
// invalid = HTTP 200 but the script never replaces window.I18N.
// compactFirst = serve the zh-only pack for a country page's own <script> tag,
// so the app boots and the later dynamic pack request (which we fail) drives the fallback.
async function makePage(context, pack) {
  const page = await context.newPage();
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (!url.href.startsWith(prod + '/')) return route.abort();
    if (url.pathname === packPath) {
      if (pack.compactFirst && !pack.servedCompact) {
        pack.servedCompact = true;
        return route.fulfill({ path: path.resolve(root, 'js/i18n-zh.js'), contentType: 'application/javascript', headers: { 'cache-control': 'no-store' } });
      }
      if (pack.delay) await new Promise(resolve => setTimeout(resolve, pack.delay));
      if (pack.mode !== 'ok') {
        pack.requests.push(route.request().url());
        if (pack.fail > 0) {
          pack.fail--;
          if (pack.mode === 'abort') return route.abort();
          if (pack.mode === 'invalid') return route.fulfill({ status: 200, contentType: 'application/javascript', headers: { 'cache-control': 'no-store' }, body: '/* HTTP 200, window.I18N not replaced */' });
          return route.fulfill({ status: 404, contentType: 'text/plain', headers: { 'cache-control': 'no-store' }, body: 'not found' });
        }
      }
    }
    const file = path.resolve(root, '.' + url.pathname.slice('/sea-travel-weather'.length));
    if (file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return route.fulfill({ path: file, contentType: mime[path.extname(file)] });
    }
    return route.fulfill({ status: 404 });
  });
  return page;
}

async function waitForRequests(pack, count) {
  for (let i = 0; i < 200 && pack.requests.length < count; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(pack.requests.length >= count, `expected >= ${count} js/i18n.js requests, got ${pack.requests.length}`);
}

async function waitForFallback(page) {
  await page.waitForFunction(() => !!document.getElementById('i18nFallbackNotice') &&
    window.SEA_APP && window.SEA_APP.lang === 'zh' && localStorage.getItem('sea_lang') === 'zh');
}

async function assertBanner(page, lang) {
  assert.equal(await page.locator('.consent-banner').isVisible(), true, lang + ': banner must be visible');
  for (const [selector, key] of [
    ['.consent-banner', 'consent.settings'],
    ['[data-consent-copy]', 'consent.copy'],
    ['[data-consent-accept]', 'consent.accept'],
    ['[data-consent-reject]', 'consent.reject']
  ]) {
    const expected = await page.evaluate(([k, l]) => window.I18N.t(k, l), [key, lang]);
    const zh = await page.evaluate(k => window.I18N.t(k, 'zh'), key);
    assert.notEqual(expected, zh, lang + ': ' + key + ' must differ from Chinese');
    if (selector === '.consent-banner') {
      assert.equal(await page.locator(selector).getAttribute('aria-label'), expected, lang + ': banner aria-label');
    } else {
      assert.equal(await page.locator(selector).textContent(), expected, lang + ': ' + key + ' text');
    }
  }
  for (const action of ['accept', 'reject']) {
    const expected = await page.evaluate(([a, l]) => window.I18N.t('consent.' + a + 'Label', l), [action, lang]);
    const zh = await page.evaluate(a => window.I18N.t('consent.' + a + 'Label', 'zh'), action);
    assert.notEqual(expected, zh, lang + ': consent.' + action + 'Label must differ from Chinese');
    assert.equal(await page.locator('[data-consent-' + action + ']').getAttribute('aria-label'), expected, lang + ': ' + action + ' aria-label');
  }
}

async function assertBannerChinese(page) {
  assert.equal(await page.locator('.consent-banner').isVisible(), true, 'consent banner must be visible after fallback');
  for (const [selector, key, viaLabel] of [
    ['.consent-banner', 'consent.settings', true],
    ['[data-consent-copy]', 'consent.copy', false],
    ['[data-consent-accept]', 'consent.accept', false],
    ['[data-consent-reject]', 'consent.reject', false],
    ['[data-consent-accept]', 'consent.acceptLabel', true],
    ['[data-consent-reject]', 'consent.rejectLabel', true]
  ]) {
    const zh = await page.evaluate(k => window.I18N.t(k, 'zh'), key);
    assert.match(zh, /[\u4e00-\u9fff]/, key + ': Chinese copy must contain Han characters');
    const actual = viaLabel
      ? await page.locator(selector).getAttribute('aria-label')
      : await page.locator(selector).textContent();
    assert.equal(actual, zh, key + ' must be Chinese');
  }
}

async function assertChineseStamp(page) {
  const label = await page.evaluate(() => window.I18N.t('app.updated', 'zh'));
  const stamp = await page.locator('#stamp').textContent();
  assert.ok(stamp.includes(label), `#stamp label must be Chinese: ${stamp}`);
  const value = (await page.locator('#stamp b').textContent()).trim();
  assert.match(value, /^\d{4}\/\d{1,2}\/\d{1,2} \d{1,2}:\d{2}$/, `#stamp date must use zh-CN format: ${value}`);
}

async function assertChineseNames(page, country) {
  const zhCountries = await page.evaluate(() => window.SEA_DATA.countries.map(c => c.name.zh));
  const nav = await page.locator('#nav .nav-link').allTextContents();
  for (const name of zhCountries) {
    assert.ok(nav.some(text => text.includes(name)), `nav country name must be Chinese: ${name}`);
  }
  if (country) {
    const cid = await page.evaluate(() => document.body.getAttribute('data-country'));
    const zhCountry = await page.evaluate(id => window.SEA_RISK.countryById(id).name.zh, cid);
    const heading = await page.locator('.country-hero h1').textContent();
    assert.ok(heading.includes(zhCountry), `country heading must be Chinese: ${heading}`);
    const zhCities = await page.evaluate(id => window.SEA_RISK.countryById(id).cities.map(c => c.name.zh), cid);
    const rendered = await page.locator('.city-row .city-name').allTextContents();
    for (const name of zhCities.slice(0, 5)) {
      assert.ok(rendered.some(text => text.includes(name)), `city name must be Chinese: ${name}`);
    }
  } else {
    const cards = await page.locator('.country-card .cc-name').allTextContents();
    for (const name of zhCountries) {
      assert.ok(cards.some(text => text.includes(name)), `country card name must be Chinese: ${name}`);
    }
  }
}

async function assertAllChinese(page, notice, country = false) {
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-CN', 'html lang must be zh-CN');
  assert.equal(await page.locator('#langCurrent').textContent(), '中文', 'language button must be Chinese');
  assert.equal(await page.evaluate(() => window.SEA_APP.lang), 'zh', 'SEA_APP.lang must be zh after fallback');
  if (country) {
    const heading = await page.locator('.country-hero h1').textContent();
    assert.match(heading, /[\u4e00-\u9fff]/, 'country hero must be Chinese');
  } else {
    const hero = await page.evaluate(() => window.I18N.t('home.heroTitle', 'zh'));
    assert.equal(await page.locator('h1[data-i18n="home.heroTitle"]').textContent(), hero, 'hero must be Chinese');
    assert.equal(await page.title(), await page.evaluate(() => window.I18N.t('app.title') + ' · ' + window.I18N.t('nav.overview')), 'title must be Chinese');
  }
  assert.equal(await page.evaluate(() => localStorage.getItem('sea_lang')), 'zh', 'sea_lang must be exactly zh');
  await assertChineseStamp(page);
  await assertChineseNames(page, country);
  await assertBannerChinese(page);
  if (notice) {
    const el = page.locator('#i18nFallbackNotice');
    assert.equal(await el.isVisible(), true, 'fallback notice must be visible');
    assert.ok(await el.evaluate(node => node.classList.contains('notice') && node.classList.contains('warn')), 'notice must use notice warn');
    assert.equal(await el.textContent(), await page.evaluate(() => window.I18N.t('lang.packFail', 'zh')), 'notice must be Chinese');
  } else {
    assert.equal(await page.locator('#i18nFallbackNotice').count(), 0, 'notice must be removed after success');
  }
}

try {
  // 1) Banner language: direct open and switch from zh, for en/vi/th/id.
  for (const lang of ['en', 'vi', 'th', 'id']) {
    for (const mode of ['direct', 'switch']) {
      const context = await browser.newContext();
      try {
        const pack = { mode: 'ok', fail: 0, requests: [] };
        const page = await makePage(context, pack);
        if (mode === 'direct') {
          await page.goto(`${prod}/index.html?lang=${lang}`, { waitUntil: 'networkidle' });
        } else {
          await page.goto(`${prod}/index.html?lang=zh`, { waitUntil: 'networkidle' });
          await page.locator('#langBtn').click();
          await page.locator(`[data-lang="${lang}"]`).click();
          await page.waitForFunction(l => window.SEA_APP.lang === l, lang);
        }
        assert.equal(await page.evaluate(() => document.documentElement.lang), lang, `${lang}/${mode}: html lang`);
        await assertBanner(page, lang);
      } finally {
        await context.close();
      }
    }
  }
  console.log('i18n consent banner localization checks passed (en/vi/th/id, direct + switch)');

  // 2A) 404 once, then recover: fall back to full zh with a notice, retry on switch.
  {
    const context = await browser.newContext();
    try {
      const pack = { mode: '404', fail: 1, requests: [] };
      const page = await makePage(context, pack);
      await page.goto(`${prod}/index.html?lang=en`, { waitUntil: 'networkidle' });
      await waitForRequests(pack, 1);
      await waitForFallback(page);
      await assertAllChinese(page, true);
      await page.locator('#langBtn').click();
      await page.locator('[data-lang="en"]').click();
      await page.waitForFunction(() => window.SEA_APP.lang === 'en');
      await waitForRequests(pack, 2);
      assert.equal(await page.evaluate(() => document.documentElement.lang), 'en', 'html lang after recovery');
      assert.equal(await page.locator('#langCurrent').textContent(), 'English', 'language button after recovery');
      assert.equal(await page.locator('h1[data-i18n="home.heroTitle"]').textContent(), await page.evaluate(() => window.I18N.t('home.heroTitle', 'en')), 'hero after recovery');
      assert.equal(await page.evaluate(() => localStorage.getItem('sea_lang')), 'en', 'sea_lang after recovery');
      assert.equal(await page.locator('#i18nFallbackNotice').count(), 0, 'notice removed after recovery');
      await assertBanner(page, 'en');
    } finally {
      await context.close();
    }
  }
  console.log('i18n pack 404 retry-and-recover checks passed');

  // 2B) abort every time: every retry is requested, page stays fully Chinese.
  {
    const context = await browser.newContext();
    try {
      const pack = { mode: 'abort', fail: Infinity, requests: [] };
      const page = await makePage(context, pack);
      await page.goto(`${prod}/index.html?lang=en`, { waitUntil: 'networkidle' });
      await waitForRequests(pack, 1);
      await waitForFallback(page);
      await assertAllChinese(page, true);
      for (const [lang, min] of [['en', 2], ['vi', 3]]) {
        await page.locator('#langBtn').click();
        await page.locator(`[data-lang="${lang}"]`).click();
        await waitForRequests(pack, min);
        await page.waitForTimeout(200);
        await assertAllChinese(page, true);
      }
    } finally {
      await context.close();
    }
  }
  console.log('i18n pack abort retry-and-fallback checks passed');

  // 2C) Country page (renderCountry path): pack fails on direct ?lang=en.
  //     Date, city/country names, banner and sea_lang must all be Chinese.
  {
    const context = await browser.newContext();
    try {
      const pack = { mode: '404', fail: 1, compactFirst: true, requests: [] };
      const page = await makePage(context, pack);
      await page.goto(`${prod}/th.html?lang=en`, { waitUntil: 'networkidle' });
      await waitForRequests(pack, 1);
      await waitForFallback(page);
      await assertAllChinese(page, true, true);
    } finally {
      await context.close();
    }
  }
  console.log('i18n country-page fallback checks passed');

  // 2D) First switch from a Chinese page hits 404, then retry recovers.
  {
    const context = await browser.newContext();
    try {
      const pack = { mode: '404', fail: 1, requests: [] };
      const page = await makePage(context, pack);
      await page.goto(`${prod}/index.html?lang=zh`, { waitUntil: 'networkidle' });
      await page.locator('#langBtn').click();
      await page.locator('[data-lang="en"]').click();
      await waitForRequests(pack, 1);
      await waitForFallback(page);
      await assertAllChinese(page, true);
      await page.locator('#langBtn').click();
      await page.locator('[data-lang="en"]').click();
      await page.waitForFunction(() => window.SEA_APP.lang === 'en');
      assert.equal(await page.locator('#i18nFallbackNotice').count(), 0, 'notice removed after switch recovery');
      assert.equal(await page.locator('#i18nFallbackNoticeWrap').count(), 0, 'notice wrapper removed after switch recovery');
      await assertBanner(page, 'en');
    } finally {
      await context.close();
    }
  }
  console.log('i18n switch-first-404 retry checks passed');

  // 2E) Several consecutive 404s on switch, recovery only on the next attempt.
  {
    const context = await browser.newContext();
    try {
      const pack = { mode: '404', fail: 3, requests: [] };
      const page = await makePage(context, pack);
      await page.goto(`${prod}/index.html?lang=zh`, { waitUntil: 'networkidle' });
      for (let i = 1; i <= 3; i++) {
        await page.locator('#langBtn').click();
        await page.locator('[data-lang="en"]').click();
        await waitForRequests(pack, i);
        await waitForFallback(page);
        await assertAllChinese(page, true);
      }
      await page.locator('#langBtn').click();
      await page.locator('[data-lang="en"]').click();
      await page.waitForFunction(() => window.SEA_APP.lang === 'en');
      await waitForRequests(pack, 4);
      assert.equal(await page.locator('#i18nFallbackNotice').count(), 0, 'notice removed after repeated-404 recovery');
      await assertBanner(page, 'en');
    } finally {
      await context.close();
    }
  }
  console.log('i18n repeated-404 retry checks passed');

  // 2F) Aborted switch then recovery on retry.
  {
    const context = await browser.newContext();
    try {
      const pack = { mode: 'abort', fail: 1, requests: [] };
      const page = await makePage(context, pack);
      await page.goto(`${prod}/index.html?lang=zh`, { waitUntil: 'networkidle' });
      await page.locator('#langBtn').click();
      await page.locator('[data-lang="en"]').click();
      await waitForRequests(pack, 1);
      await waitForFallback(page);
      await assertAllChinese(page, true);
      await page.locator('#langBtn').click();
      await page.locator('[data-lang="en"]').click();
      await page.waitForFunction(() => window.SEA_APP.lang === 'en');
      await waitForRequests(pack, 2);
      await assertBanner(page, 'en');
    } finally {
      await context.close();
    }
  }
  console.log('i18n switch-abort retry checks passed');

  // 2G) HTTP 200 but no valid pack: must be treated as failure, retried, fall back to zh.
  {
    const context = await browser.newContext();
    try {
      const pack = { mode: 'invalid', fail: Infinity, requests: [] };
      const page = await makePage(context, pack);
      await page.goto(`${prod}/index.html?lang=en`, { waitUntil: 'networkidle' });
      await waitForRequests(pack, 1);
      await waitForFallback(page);
      await assertAllChinese(page, true);
      assert.equal(await page.evaluate(() => !!window.I18N.zhOnly), true, 'compact pack must remain after invalid 200');
      await page.locator('#langBtn').click();
      await page.locator('[data-lang="en"]').click();
      await waitForRequests(pack, 2);
      await waitForFallback(page);
      await assertAllChinese(page, true);
    } finally {
      await context.close();
    }
  }
  console.log('i18n invalid-200 fallback checks passed');

  // 2H) Rapid switching: only the last selection takes effect.
  {
    const context = await browser.newContext();
    try {
      const pack = { mode: 'ok', fail: 0, delay: 800, requests: [] };
      const page = await makePage(context, pack);
      await page.goto(`${prod}/index.html?lang=zh`, { waitUntil: 'networkidle' });
      await page.locator('#langBtn').click();
      await page.locator('[data-lang="en"]').click();
      await page.locator('#langBtn').click();
      await page.locator('[data-lang="zh"]').click();
      await page.waitForFunction(() => window.I18N && !window.I18N.zhOnly);
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => window.SEA_APP.lang), 'zh', 'last selection must win (SEA_APP.lang)');
      assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-CN', 'last selection must win (html lang)');
      assert.equal(await page.evaluate(() => localStorage.getItem('sea_lang')), 'zh', 'last selection must win (sea_lang)');
      assert.equal(await page.locator('#langCurrent').textContent(), '中文', 'last selection must win (language button)');
      assert.equal(await page.locator('#i18nFallbackNotice').count(), 0, 'no fallback notice on successful last selection');
      assert.equal(await page.locator('#i18nFallbackNoticeWrap').count(), 0, 'no leftover notice wrapper');
      await assertBannerChinese(page);
    } finally {
      await context.close();
    }
  }
  console.log('i18n rapid-switch last-selection-wins checks passed');
  console.log('i18n-consent Playwright checks passed');
} finally {
  await browser.close();
}
