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

function isGovernment(url) {
  return /(^|\.)(gov\.uk|state\.gov|gc\.ca)$/i.test((() => {
    try { return new URL(url).hostname; } catch { return ''; }
  })());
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

function renderReport(results, anchorResults) {
  const failures = results.filter((r) => !r.pass);
  const forbidden403 = results.filter((r) => r.first && Number(r.first.status) === 403);
  const anchorFails = anchorResults.filter((r) => !r.ok);
  const lines = [];
  lines.push('# Link check report');
  lines.push('');
  lines.push('- Links checked: ' + results.length);
  lines.push('- Failures (HTTP / content-type): ' + failures.length);
  lines.push('- Returned HTTP 403 on first request: ' + forbidden403.length);
  lines.push('- Anchor targets missing: ' + anchorFails.length);
  lines.push('- Generated: ' + new Date().toISOString());
  lines.push('');
  lines.push('## All links');
  lines.push('');
  lines.push('| Link | Seen on | Final status | Final URL | Content-Type | Anchor | Result |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const r of results) {
    const anchor = anchorOf(r.href);
    const anchorCell = anchor
      ? '#' + anchor + ' (' + (r.anchorOk ? 'ok' : 'failed') + ')'
      : '—';
    const verdict = r.pass ? 'PASS' : 'FAIL: ' + failureReason(r);
    lines.push('| ' + [mdCell(r.href), mdCell(r.where.join(', ')), mdCell(r.status),
      mdCell(r.finalUrl), mdCell(r.contentType), mdCell(anchorCell), mdCell(verdict)].join(' | ') + ' |');
  }
  lines.push('');
  lines.push('## Failures');
  lines.push('');
  if (!failures.length) {
    lines.push('None.');
  } else {
    lines.push('| Link | Reason | Where |');
    lines.push('| --- | --- | --- |');
    for (const r of failures) {
      lines.push('| ' + [mdCell(r.href), mdCell(failureReason(r)), mdCell(r.where.join(', '))].join(' | ') + ' |');
    }
  }
  lines.push('');
  lines.push('## HTTP 403 (retry with browser User-Agent / Playwright)');
  lines.push('');
  if (!forbidden403.length) {
    lines.push('None.');
  } else {
    lines.push('| Link | Default UA | Browser UA | Playwright | Conclusion |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const r of forbidden403) {
      const retry = r.retry || {};
      const pw = r.pw || {};
      const conclusion = r.pass
        ? 'PASS after retry (human-facing HTML)'
        : (/gov\./i.test(r.href) ? 'FAIL (government site blocked automated access)' : 'FAIL');
      lines.push('| ' + [mdCell(r.href), mdCell(r.first.status + ' ' + r.first.contentType),
        mdCell(retry.status ? retry.status + ' ' + retry.contentType : 'not retried'),
        mdCell(pw.status ? pw.status + ' ' + pw.contentType : 'not retried'),
        mdCell(conclusion)].join(' | ') + ' |');
    }
  }
  lines.push('');
  lines.push('## Anchor targets');
  lines.push('');
  if (!anchorResults.length) {
    lines.push('None.');
  } else {
    lines.push('| Link | Anchor | Result |');
    lines.push('| --- | --- | --- |');
    for (const r of anchorResults) {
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
    const unique = dedupeLinks(collected);

    const anchorResults = await verifyAnchors(browser, anchors);
    const anchorByHref = new Map(anchorResults.map((r) => [r.href, r]));

    const results = [];
    for (const link of unique) {
      let first;
      try { first = await fetchOnce(link.href); }
      catch (e) {
        results.push({ ...link, status: 0, finalUrl: link.href, contentType: '', pass: false, checkError: String(e && e.message || e) });
        continue;
      }
      const row = { ...link, first, status: first.status, finalUrl: first.finalUrl, contentType: first.contentType };

      if (Number(first.status) === 403) {
        try { row.retry = await fetchOnce(link.href, { 'user-agent': UA }); }
        catch (e) { row.retry = { checkError: String(e && e.message || e) }; }
        const retryOk = row.retry && Number(row.retry.status) === 200;
        if (!retryOk && isGovernment(link.href)) row.pw = await browserCheck(playwright, link.href);
        const chosen = (retryOk ? row.retry : (row.pw && Number(row.pw.status) ? row.pw : first));
        row.status = chosen.status;
        row.finalUrl = chosen.finalUrl || first.finalUrl;
        row.contentType = chosen.contentType || first.contentType;
      }

      const anchor = anchorByHref.get(link.href);
      row.anchorOk = anchor ? anchor.ok : null;
      row.pass = isHtmlPass(row.status, row.contentType);
      results.push(row);
    }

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
