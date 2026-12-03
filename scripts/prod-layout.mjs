// Shared check: render pages as if served from the production host (so the consent
// banner and the footer "Cookie settings" button are active) and compare layout with
// main, measured live in the same run and environment. Asserts "no taller, no more CLS".
// CLS is noisy (main alone varies ~0.024 between single runs), so it is measured
// CLS_ROUNDS times for main and PR (interleaved) and the medians are compared.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

export const PROD = 'https://vietnamstephen.github.io/sea-travel-weather';
export const HARD_CAP = 3000; // 1280px city pages must stay at or under this.
export const CLS_TOLERANCE = 0.02; // must exceed main's own run-to-run spread
export const CLS_ROUNDS = 5;
const CITIES = { danang: 'vn', hcm: 'vn', samutsakhon: 'th', bangkok: 'th' };
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

// Export the base ref (default origin/main, override with LAYOUT_BASE_REF) into a temp dir.
export function exportBase(root, ref = process.env.LAYOUT_BASE_REF || 'origin/main') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-base-'));
  const tar = execFileSync('git', ['-C', root, 'archive', '--format=tar', ref], { maxBuffer: 1 << 30 });
  execFileSync('tar', ['-x', '-C', dir], { input: tar });
  return { dir, ref, sha: execFileSync('git', ['-C', root, 'rev-parse', '--short', ref]).toString().trim() };
}

async function prodPage(browser, site, width, { allowFonts = false } = {}) {
  site = path.resolve(site);
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.href.startsWith(PROD + '/')) {
      let rel = url.pathname.slice('/sea-travel-weather'.length);
      if (rel === '/' || rel === '') rel = '/index.html';
      const file = path.resolve(site, '.' + rel);
      if (file.startsWith(site + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file, contentType: mime[path.extname(file)] });
      return route.fulfill({ status: 404 });
    }
    // The web-font check needs the real Google Fonts CSS and font files; every
    // other third-party request stays blocked as in the normal measurement.
    if (allowFonts && (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com')) return route.continue();
    return route.abort();
  });
  return page;
}

// The sticky bar is a div.topbar in production markup, not a <header>.
function makeTopbarStatic() {
  document.querySelectorAll('header, .topbar').forEach(h => { h.style.position = 'static'; });
}

// Worst case, matching the review checklist: header static, "more hospitals" expanded.
// Home pages are measured the same way (header static, no hospitals) as `home@<width>`.
async function measure(browser, site, { checkSettings }) {
  const result = {};
  for (const width of [1280, 390]) {
    for (const [city, country] of Object.entries(CITIES)) {
      const page = await prodPage(browser, site, width);
      await page.goto(`${PROD}/${country}.html?lang=zh&city=${city}`, { waitUntil: 'networkidle' });
      const row = page.locator(`.city-row[data-city="${city}"]`);
      await row.locator('.attractions').waitFor({ timeout: 20000 });
      await row.locator('.hospitals').waitFor({ timeout: 20000 });
      const more = row.locator('.hosp-more');
      if (await more.count() && await more.first().isVisible()) {
        await more.first().click();
        await page.waitForFunction(c => document.querySelector(`.city-row[data-city="${c}"] .hosp-more`)?.getAttribute('aria-expanded') === 'true', city).catch(() => {});
      }
      await page.evaluate(makeTopbarStatic);
      await page.waitForTimeout(300);
      if (checkSettings) {
        const settings = page.locator('.footer button[data-cookie-settings]');
        assert.equal(await settings.count(), 1, `${city}@${width}: production host must render the Cookie settings button`);
        assert.ok(await settings.evaluate(el => el.getBoundingClientRect().height >= 44), `${city}@${width}: Cookie settings tap area must stay >= 44px`);
      }
      result[`${city}@${width}`] = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.close();
    }
    const page = await prodPage(browser, site, width);
    await page.goto(`${PROD}/index.html?lang=zh`, { waitUntil: 'networkidle' });
    await page.evaluate(makeTopbarStatic);
    await page.waitForTimeout(300);
    if (checkSettings) {
      const settings = page.locator('.footer button[data-cookie-settings]');
      assert.equal(await settings.count(), 1, `home@${width}: production host must render the Cookie settings button`);
      assert.ok(await settings.evaluate(el => el.getBoundingClientRect().height >= 44), `home@${width}: Cookie settings tap area must stay >= 44px`);
    }
    result[`home@${width}`] = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.close();
  }
  // Web-font variant: allow only Google Fonts through, wait for the actual
  // faces to load before measuring. Not subject to HARD_CAP, but still must
  // never be taller on PR than on main.
  const fontPage = await prodPage(browser, site, 1280, { allowFonts: true });
  await fontPage.goto(`${PROD}/index.html?lang=zh`, { waitUntil: 'networkidle' });
  await fontPage.evaluate(makeTopbarStatic);
  await fontPage.evaluate(() => document.fonts.ready);
  await fontPage.waitForTimeout(300);
  result['homeFonts@1280'] = await fontPage.evaluate(() => document.documentElement.scrollHeight);
  await fontPage.close();
  // Thai variant: the page language itself is Thai, so the swapped Noto Sans
  // Thai faces change line metrics. Measured at both widths, never HARD_CAP'd.
  for (const width of [1280, 390]) {
    const thPage = await prodPage(browser, site, width, { allowFonts: true });
    await thPage.goto(`${PROD}/index.html?lang=th`, { waitUntil: 'networkidle' });
    await thPage.evaluate(makeTopbarStatic);
    await thPage.evaluate(() => document.fonts.ready);
    await thPage.waitForTimeout(300);
    result[`homeThFonts@${width}`] = await thPage.evaluate(() => document.documentElement.scrollHeight);
    await thPage.close();
  }
  return result;
}

async function homeCLS(browser, site, width) {
  const page = await prodPage(browser, site, width);
  await page.addInitScript(() => {
    window.__cls = 0;
    new PerformanceObserver(list => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.goto(`${PROD}/index.html?lang=zh`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);
  const value = Number((await page.evaluate(() => window.__cls)).toFixed(4));
  await page.close();
  return value;
}

async function homeThFontsCLS(browser, site, width) {
  const page = await prodPage(browser, site, width, { allowFonts: true });
  await page.addInitScript(() => {
    window.__cls = 0;
    new PerformanceObserver(list => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.goto(`${PROD}/index.html?lang=th`, { waitUntil: 'networkidle' });
  // CLS 口径与 homeCLS() 一致：不调用 makeTopbarStatic，保留真实加载的布局偏移。
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await page.waitForTimeout(2000);
  const value = Number((await page.evaluate(() => window.__cls)).toFixed(4));
  await page.close();
  return value;
}

const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

// Interleave main and PR rounds so slow drift on the machine hits both equally.
async function measureCLS(browser, baseDir, root) {
  const cls = {};
  for (const width of [1280, 390]) {
    const main = [], pr = [];
    for (let i = 0; i < CLS_ROUNDS; i++) {
      main.push(await homeCLS(browser, baseDir, width));
      pr.push(await homeCLS(browser, root, width));
    }
    cls[`homeCLS@${width}`] = { main, pr, mainMedian: median(main), prMedian: median(pr) };
  }
  for (const width of [1280, 390]) {
    const main = [], pr = [];
    for (let i = 0; i < CLS_ROUNDS; i++) {
      main.push(await homeThFontsCLS(browser, baseDir, width));
      pr.push(await homeThFontsCLS(browser, root, width));
    }
    cls[`homeThFontsCLS@${width}`] = { main, pr, mainMedian: median(main), prMedian: median(pr) };
  }
  return cls;
}

export async function assertProdLayout(browser, root) {
  const base = exportBase(root);
  try {
    const main = await measure(browser, base.dir, { checkSettings: false });
    const pr = await measure(browser, root, { checkSettings: true });
    const cls = await measureCLS(browser, base.dir, root);
    const failures = [];
    for (const [key, value] of Object.entries(pr)) {
      if (value > main[key]) failures.push(`HEIGHT ${key}: PR ${value}px taller than ${base.ref} ${main[key]}px`);
      if (key.endsWith('@1280') && !key.startsWith('home@') && !key.startsWith('homeFonts@') && !key.startsWith('homeThFonts@') && value > HARD_CAP) failures.push(`HEIGHT ${key}: ${value}px over the ${HARD_CAP}px cap`);
    }
    for (const [key, c] of Object.entries(cls)) {
      if (c.prMedian > c.mainMedian + CLS_TOLERANCE) failures.push(`CLS ${key}: PR median ${c.prMedian} > ${base.ref} median ${c.mainMedian} + ${CLS_TOLERANCE} (PR ${c.pr.join(',')}; main ${c.main.join(',')})`);
    }
    console.log('prod layout CLS rounds', JSON.stringify(cls));
    assert.deepEqual(failures, [], failures.join('\n'));
    return { base: `${base.ref}@${base.sha}`, main, pr, cls };
  } finally {
    fs.rmSync(base.dir, { recursive: true, force: true });
  }
}
