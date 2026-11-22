// Shared check: render pages as if served from the production host (so the consent
// banner and the footer "Cookie settings" button are active) and compare layout with main.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

export const PROD = 'https://vietnamstephen.github.io/sea-travel-weather';
// Baseline measured on main (456533f) with the same routing, 2026-11-22.
export const MAIN_HEIGHTS = {
  1280: { danang: 2760, hcm: 2732, samutsakhon: 2992, bangkok: 2628 },
  390: { danang: 3251, hcm: 3115, samutsakhon: 3475, bangkok: 2883 }
};
export const MAIN_HOME_CLS = { 1280: 0.3164, 390: 0.8611 };
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

async function prodPage(browser, root, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.href.startsWith(PROD + '/')) {
      let rel = url.pathname.slice('/sea-travel-weather'.length);
      if (rel === '/' || rel === '') rel = '/index.html';
      const file = path.resolve(root, '.' + rel);
      if (file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file, contentType: mime[path.extname(file)] });
      return route.fulfill({ status: 404 });
    }
    return route.abort();
  });
  return page;
}

export async function assertProdLayout(browser, root) {
  const result = {};
  for (const width of [1280, 390]) {
    for (const [city, expected] of Object.entries(MAIN_HEIGHTS[width])) {
      const country = ['danang', 'hcm'].includes(city) ? 'vn' : 'th';
      const page = await prodPage(browser, root, width);
      await page.goto(`${PROD}/${country}.html?lang=zh&city=${city}`, { waitUntil: 'networkidle' });
      await page.locator(`.city-row[data-city="${city}"] .attractions`).waitFor({ timeout: 20000 });
      const settings = page.locator('.footer button[data-cookie-settings]');
      assert.equal(await settings.count(), 1, `${city}@${width}: production host must render the Cookie settings button`);
      assert.ok(await settings.evaluate(el => el.getBoundingClientRect().height >= 44), `${city}@${width}: Cookie settings tap area must stay >= 44px`);
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      assert.equal(height, expected, `${city}@${width} on the production host is ${height}px, main is ${expected}px`);
      result[`${city}@${width}`] = height;
      await page.close();
    }
    const page = await prodPage(browser, root, width);
    await page.addInitScript(() => {
      window.__cls = 0;
      new PerformanceObserver(list => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.goto(`${PROD}/index.html?lang=zh`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(2000);
    const cls = Number((await page.evaluate(() => window.__cls)).toFixed(4));
    assert.ok(cls <= MAIN_HOME_CLS[width] + 0.001, `home CLS@${width} on the production host is ${cls}, main is ${MAIN_HOME_CLS[width]}`);
    result[`homeCLS@${width}`] = cls;
    await page.close();
  }
  return result;
}
