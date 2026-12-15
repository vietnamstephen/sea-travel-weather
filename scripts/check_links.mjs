/* YETU-LINK-01 · manual link checker (NOT scheduled).
 * Run: NODE_PATH=~/WorkBuddy/pw/node_modules node scripts/check_links.mjs
 * Optional: OUT=/path/to/report.md to override the default report path.
 *
 * Pure helpers at the top are exported for offline unit tests; the Playwright
 * dependency is loaded lazily so importing this file never needs a browser. */
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/* --------------------------- exported pure helpers --------------------------- */

/** Keep only external http(s) links and remember where each was seen. */
export function collectExternalLinks(items, page, lang) {
  const out = [];
  for (const item of items || []) {
    const href = String((item && item.href) || '');
    if (!/^https?:\/\//i.test(href)) continue;
    out.push({ href, page, lang: lang || '', text: String((item && item.text) || '').trim() });
  }
  return out;
}

/** A link passes only when the final status is 200 and the type is HTML. */
export function isHtmlPass(status, contentType) {
  return Number(status) === 200 && /text\/html/i.test(String(contentType || ''));
}

/** Pull GDELT news links out of each city's newsLinks in data/security.json.
 * The provenance label records that these are news links and which city and
 * subsection they belong to. Only http(s) targets are kept. */
export function collectNewsLinks(security) {
  const out = [];
  const cities = (security && security.cities) || {};
  for (const [cityKey, city] of Object.entries(cities)) {
    const lists = (city && city.newsLinks) || {};
    for (const part of ['terrorism', 'unrest']) {
      for (const link of lists[part] || []) {
        const href = String((link && link.url) || '');
        if (!/^https?:\/\//i.test(href)) continue;
        out.push({
          href,
          page: '新闻链接/' + part,
          lang: cityKey,
          text: 'News reports, not an official conclusion',
          linkKind: 'news',
          cityKey,
          part,
          expectedOk: link && link.ok
        });
      }
    }
  }
  return out;
}

/** Domain-based category for failed links. Do not guess airports or airlines. */
export function categoryOf(href) {
  const s = String(href || '').toLowerCase();
  if (s.includes('dephub.go.id')) return '印度尼西亚交通部';
  if (s.includes('met.gov.my')) return '马来西亚气象局';
  if (s.includes('openstreetmap.org/copyright')) return 'OpenStreetMap 版权页';
  return '';
}

/** Collapse occurrences by href, keeping a sorted list of where it appeared. */
export function dedupeLinks(entries) {
  const byHref = new Map();
  for (const entry of entries || []) {
    let row = byHref.get(entry.href);
    if (!row) {
      row = { href: entry.href, where: [], text: entry.text || '' };
      byHref.set(entry.href, row);
    }
    const label = entry.page + (entry.lang ? ` [${entry.lang}]` : '');
    if (!row.where.includes(label)) row.where.push(label);
  }
  return Array.from(byHref.values()).sort((a, b) => a.href.localeCompare(b.href));
}

/** Extract a fragment from a URL, or '' when there is none. */
export function anchorOf(href) {
  try { return new URL(String(href)).hash.replace(/^#/, '') || ''; } catch { return ''; }
}

/** Short, human-readable failure reason for a checked link. */
export function failureReason(result) {
  if (result.checkError) return 'request error: ' + result.checkError;
  if (Number(result.status) !== 200) return 'HTTP ' + result.status;
  if (!/text\/html/i.test(String(result.contentType || ''))) {
    return 'Content-Type is ' + (result.contentType || '(none)') + ', not text/html';
  }
  return '';
}

/** A network error is a fetch that threw / aborted (no HTTP status at all). */
export function isNetworkError(attempt) {
  return !!(attempt && (attempt.checkError || (!Number(attempt.status) && !attempt.finalUrl)));
}

/* Classify a failed row into one of the report buckets. Pure: no I/O. */
export function classifyFailure(result) {
  if (!result || result.pass) return null;
  const first = result.first || {};
  const retry = result.retry || {};
  const pw = result.pw || {};
  // A 403 that survives the browser retry is a bot block, not a dead link.
  if (Number(pw.status) === 403 ||
      (Number(first.status) === 403 && Number(retry.status) === 403 && !Number(pw.status))) {
    return 'bot-block';
  }
  if (isNetworkError(first) || isNetworkError(result) ||
      (isNetworkError(retry) && !Number(pw.status))) {
    return 'network-error';
  }
  const status = Number(result.status);
  if (status === 404) return 'http-404';
  if (status >= 400) return 'http-other';
  return 'http-other';
}

/** Header counts for the report. Pure: derived only from the row array. */
export function summarizeReport(results) {
  const rows = results || [];
  const failures = rows.filter((r) => !r.pass);
  const kinds = { 'bot-block': 0, 'network-error': 0, 'http-404': 0, 'http-other': 0 };
  for (const row of failures) {
    const kind = classifyFailure(row);
    if (kind) kinds[kind] += 1;
  }
  return {
    total: rows.length,
    failures: failures.length,
    botBlocked: kinds['bot-block'],
    networkErrors: kinds['network-error'],
    http404: kinds['http-404'],
    httpOther: kinds['http-other'],
    realErrors: kinds['http-404'] + kinds['http-other']
  };
}

/** Run `fn` with at most `limit` concurrent workers, preserving input order. */
export async function mapLimit(items, limit, fn) {
  const list = Array.from(items || []);
  const out = new Array(list.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= list.length) return;
      out[i] = await fn(list[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/* Textual trace of the three attempts, used in the failure tables. */
export function attemptTrace(result) {
  const fmt = (a) => {
    if (!a) return 'not attempted';
    if (a.checkError) return 'network error: ' + a.checkError;
    return 'HTTP ' + (a.status || 0) + ' ' + (a.contentType || '(no content-type)');
  };
  return {
    original: fmt(result.first),
    retry: fmt(result.retry),
    browser: fmt(result.pw)
  };
}

/* ------------------------------- static server ------------------------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.xml': 'application/xml; charset=utf-8'
};

function startServer() {
  const server = http.createServer((req, res) => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
    catch { res.writeHead(400).end('Bad request'); return; }
    const file = path.resolve(ROOT, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/* --------------------------------- HTTP check -------------------------------- */

async function fetchOnce(url, headers) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: headers || {}
    });
    return { status: res.status, finalUrl: res.url, contentType: res.headers.get('content-type') || '' };
  } finally {
    clearTimeout(timer);
  }
}

async function browserCheck(playwright, url) {
  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true });
    const page = await browser.newPage();
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    const type = res ? (res.headers()['content-type'] || '') : '';
    return { status: res ? res.status() : 0, finalUrl: page.url(), contentType: type };
  } catch (e) {
    return { status: 0, finalUrl: url, contentType: '', checkError: String(e && e.message || e) };
  } finally {
    if (browser) await browser.close();
  }
}

/* --------------------------------- page pass --------------------------------- */

const PAGES = ['vn', 'th', 'my', 'sg', 'id', 'ph'].map((f) => f + '.html').concat('index.html');
const LANGS = ['zh', 'en'];

async function collectPageLinks(browser, base) {
  const collected = [];
  const anchors = new Set();
  for (const file of PAGES) {
    for (const lang of LANGS) {
      const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
      try {
        await page.goto(`${base}/${file}?lang=${lang}`, { waitUntil: 'networkidle', timeout: 30000 });
        await page.waitForFunction(() => document.body && document.body.innerText.length > 0, { timeout: 10000 });
        // Expand every disclosure (city rows and the new score details).
        await page.evaluate(async () => {
          const all = Array.from(document.querySelectorAll('details'));
          for (const d of all) {
            d.open = true;
            await new Promise((r) => setTimeout(r, 0));
          }
        });
        const items = await page.$$eval('a[href]', (as) => as.map((a) => ({
          href: a.getAttribute('href') || '', text: a.textContent || ''
        })));
        collected.push(...collectExternalLinks(items, file, lang));
        for (const it of items) {
          const anchor = anchorOf(it.href);
          if (anchor && /^https?:\/\//i.test(it.href)) anchors.add(it.href);
        }
      } finally {
        await page.close();
      }
    }
  }
  return { collected, anchors: Array.from(anchors) };
}

async function verifyAnchors(browser, anchors) {
  const results = [];
  for (const href of anchors) {
    const anchor = anchorOf(href);
    let ok = false;
    let note = '';
    let page;
    try {
      page = await browser.newPage();
      await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 20000 });
      ok = await page.evaluate((id) => !!document.getElementById(id), anchor);
      note = ok ? 'target exists' : 'target element #' + anchor + ' not found';
    } catch (e) {
      note = 'browser could not open page: ' + String(e && e.message || e);
    } finally {
      if (page) await page.close();
    }
    results.push({ href, anchor, ok, note });
  }
  return results;
}

/* ---------------------------------- reporting -------------------------------- */

function mdCell(value) {
  return String(value == null ? '' : value).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

/* renderReport is pure apart from the timestamp: all counts come from
 * summarizeReport / classifyFailure so they can be unit-tested offline. */
export function renderReport(results, anchorResults) {
  const rows = results || [];
  const summary = summarizeReport(rows);
  const failures = rows.filter((r) => !r.pass);
  const botBlocked = failures.filter((r) => classifyFailure(r) === 'bot-block');
  const networkFails = failures.filter((r) => classifyFailure(r) === 'network-error');
  const anchorFails = (anchorResults || []).filter((r) => !r.ok);
  const lines = [];
  lines.push('# Link check report');
  lines.push('');
  lines.push('- 链接总数 (Links checked): ' + summary.total);
  lines.push('- 失败数 (Failures): ' + summary.failures);
  lines.push('  - 403 机器人拦截数 (bot blocks, need manual browser check): ' + summary.botBlocked);
  lines.push('  - 网络错误数 (fetch failed / timeout): ' + summary.networkErrors);
  lines.push('  - 真正 404/其他错误数 (real HTTP errors): ' + summary.realErrors +
    ' (404: ' + summary.http404 + ', other: ' + summary.httpOther + ')');
  lines.push('- Anchor targets missing: ' + anchorFails.length);
  lines.push('- Generated: ' + new Date().toISOString());
  lines.push('');
  lines.push('## All links');
  lines.push('');
  lines.push('| Link | Seen on | Final status | Final URL | Content-Type | Anchor | Result |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const r of rows) {
    const anchor = anchorOf(r.href);
    const anchorCell = anchor
      ? '#' + anchor + ' (' + (r.anchorOk ? 'ok' : 'failed') + ')'
      : '—';
    const verdict = r.pass ? 'PASS' : 'FAIL [' + classifyFailure(r) + ']: ' + failureReason(r);
    lines.push('| ' + [mdCell(r.href), mdCell((r.where || []).join(', ')), mdCell(r.status),
      mdCell(r.finalUrl), mdCell(r.contentType), mdCell(anchorCell), mdCell(verdict)].join(' | ') + ' |');
  }
  lines.push('');
  lines.push('## Failures');
  lines.push('');
  if (!failures.length) {
    lines.push('None.');
  } else {
    lines.push('| Link | Failure category | Domain category | Reason | Where |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const r of failures) {
      lines.push('| ' + [mdCell(r.href), mdCell(classifyFailure(r)),
        mdCell(categoryOf(r.href) || '—'), mdCell(failureReason(r)),
        mdCell((r.where || []).join(', '))].join(' | ') + ' |');
    }
  }
  lines.push('');
  lines.push('## 链接类别（按域名判断）');
  lines.push('失败链接的「来源类别」按域名判断，不从城市或航空公司推断。');
  lines.push('');
  lines.push('| 域名 | 类别 |');
  lines.push('| --- | --- |');
  lines.push('| dephub.go.id | 印度尼西亚交通部 |');
  lines.push('| met.gov.my | 马来西亚气象局 |');
  lines.push('| openstreetmap.org/copyright | OpenStreetMap 版权页 |');
  lines.push('');
  lines.push('## 机器人拦截（需人工在真实浏览器核对）');
  lines.push('These links still return HTTP 403 after the Node retry **and** the Playwright real-browser retest. ' +
    'They are counted as failures but are NOT dead links — a human must confirm them in a real browser.');
  lines.push('');
  if (!botBlocked.length) {
    lines.push('None.');
  } else {
    lines.push('| Link | 原始请求失败原因 | 重试结果 | 浏览器复测结果 | Where |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const r of botBlocked) {
      const t = attemptTrace(r);
      lines.push('| ' + [mdCell(r.href), mdCell(t.original), mdCell(t.retry), mdCell(t.browser),
        mdCell((r.where || []).join(', '))].join(' | ') + ' |');
    }
  }
  lines.push('');
  lines.push('## Network errors (original / retry / browser retest)');
  lines.push('');
  if (!networkFails.length) {
    lines.push('None.');
  } else {
    lines.push('| Link | 原始请求失败原因 | 重试结果 | 浏览器复测结果 | Where |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const r of networkFails) {
      const t = attemptTrace(r);
      lines.push('| ' + [mdCell(r.href), mdCell(t.original), mdCell(t.retry), mdCell(t.browser),
        mdCell((r.where || []).join(', '))].join(' | ') + ' |');
    }
  }
  lines.push('');
  lines.push('## Anchor targets');
  lines.push('');
  if (!anchorFails.length && !(anchorResults || []).length) {
    lines.push('None.');
  } else {
    lines.push('| Link | Anchor | Result |');
    lines.push('| --- | --- | --- |');
    for (const r of anchorResults || []) {
      lines.push('| ' + [mdCell(r.href), mdCell('#' + r.anchor), mdCell(r.note)].join(' | ') + ' |');
    }
  }
  lines.push('');
  return lines.join('\n');
}

/* ------------------------------------ main ----------------------------------- */

async function main() {
  const playwright = require('playwright');
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true });
    const { collected, anchors } = await collectPageLinks(browser, base);
    let newsLinks = [];
    try {
      newsLinks = collectNewsLinks(
        JSON.parse(fs.readFileSync(path.join(ROOT, 'data/security.json'), 'utf8')));
    } catch { newsLinks = []; } // missing/broken snapshot: check page links only
    const unique = dedupeLinks(collected.concat(newsLinks));

    const anchorResults = await verifyAnchors(browser, anchors);
    const anchorByHref = new Map(anchorResults.map((r) => [r.href, r]));

    // At most 4 network checks in flight; order is preserved by mapLimit.
    const results = await mapLimit(unique, 4, async (link) => {
      const row = { ...link };
      let first;
      try { first = await fetchOnce(link.href); }
      catch (e) { first = { checkError: String(e && e.message || e) }; }
      row.first = first;

      // Recover from a network error, a 403, or any non-HTML verdict:
      // one retry, then one real-browser retest if the retry did not pass.
      if (!isHtmlPass(first.status, first.contentType)) {
        try { row.retry = await fetchOnce(link.href, { 'user-agent': UA }); }
        catch (e) { row.retry = { checkError: String(e && e.message || e) }; }
        if (!isHtmlPass(row.retry.status, row.retry.contentType)) {
          row.pw = await browserCheck(playwright, link.href);
        }
        const candidates = [first, row.retry, row.pw];
        const ok = candidates.find((c) => c && isHtmlPass(c.status, c.contentType));
        const chosen = ok ||
          [row.pw, row.retry, first].find((c) => c && Number(c.status)) || first;
        row.status = Number(chosen.status) || 0;
        row.finalUrl = chosen.finalUrl || first.finalUrl || link.href;
        row.contentType = chosen.contentType || first.contentType || '';
      } else {
        row.status = first.status;
        row.finalUrl = first.finalUrl;
        row.contentType = first.contentType;
      }

      const anchor = anchorByHref.get(link.href);
      row.anchorOk = anchor ? anchor.ok : null;
      row.pass = isHtmlPass(row.status, row.contentType);
      return row;
    });

    const out = process.env.OUT || path.join(os.homedir(), 'WorkBuddy/reports/YETU-LINK-01/link-check.md');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, renderReport(results, anchorResults), 'utf8');

    const failures = results.filter((r) => !r.pass).length;
    console.log(`Checked ${results.length} unique links; ${failures} failed. Report: ${out}`);
    if (failures || anchorResults.some((r) => !r.ok)) process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exitCode = 1; });
}
