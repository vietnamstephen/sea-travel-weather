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

// pack: { mode: 'ok' | '404' | 'abort', fail: number, requests: [] }
async function makePage(context, pack) {
  const page = await context.newPage();
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (!url.href.startsWith(prod + '/')) return route.abort();
    if (url.pathname === packPath && pack.mode !== 'ok') {
      pack.requests.push(route.request().url());
      if (pack.fail > 0) {
        pack.fail--;
        if (pack.mode === 'abort') return route.abort();
        return route.fulfill({ status: 404, contentType: 'text/plain', headers: { 'cache-control': 'no-store' }, body: 'not found' });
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

async function assertAllChinese(page, notice) {
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-CN', 'html lang must be zh-CN');
  assert.equal(await page.locator('#langCurrent').textContent(), '中文', 'language button must be Chinese');
  const hero = await page.evaluate(() => window.I18N.t('home.heroTitle', 'zh'));
  assert.equal(await page.locator('h1[data-i18n="home.heroTitle"]').textContent(), hero, 'hero must be Chinese');
  assert.equal(await page.title(), await page.evaluate(() => window.I18N.t('app.title') + ' · ' + window.I18N.t('nav.overview')), 'title must be Chinese');
  const lang = await page.evaluate(() => localStorage.getItem('sea_lang'));
  assert.ok(lang !== 'en' && lang !== 'vi' && lang !== 'th' && lang !== 'id', 'sea_lang must not be a foreign language: ' + lang);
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
  console.log('i18n-consent Playwright checks passed');
} finally {
  await browser.close();
}
