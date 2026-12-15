import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  collectExternalLinks, collectNewsLinks, categoryOf, isHtmlPass, dedupeLinks,
  anchorOf, failureReason, isNetworkError, classifyFailure, summarizeReport,
  attemptTrace, mapLimit, renderReport
} from '../scripts/check_links.mjs';

const ROOT = new URL('..', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const DATA = JSON.parse(read('data/security.json'));

/* Load the pure helpers of js/security.js the same way security-ui.test.mjs does. */
const SRC = read('js/security.js');
const START = '/* security-ui:pure:start';
const END = '/* security-ui:pure:end */';
const from = SRC.indexOf(START), to = SRC.indexOf(END) + END.length;
assert.ok(from >= 0 && to > from, 'security-ui pure markers must exist');
const ctx = {};
vm.runInNewContext(SRC.slice(from, to), ctx);
const F = ctx;

const SLUGS = {
  VN: 'vietnam', TH: 'thailand', MY: 'malaysia', SG: 'singapore', ID: 'indonesia',
  PH: 'philippines', KH: 'cambodia', LA: 'laos', CN: 'china'
};

test('check_links pure helpers: external-only collection with page/lang provenance', () => {
  const items = [
    { href: 'https://www.gov.uk/foreign-travel-advice/vietnam', text: 'UK FCDO' },
    { href: 'http://example.com/x', text: 'x' },
    { href: '/relative/path', text: 'local' },
    { href: '#anchor', text: 'hash' },
    { href: 'mailto:a@b.com', text: 'mail' }
  ];
  const out = collectExternalLinks(items, 'vn.html', 'zh');
  assert.equal(out.length, 2);
  assert.equal(out[0].page, 'vn.html');
  assert.equal(out[0].lang, 'zh');
  assert.equal(out[0].text, 'UK FCDO');
  assert.equal(collectExternalLinks([], 'x', 'en').length, 0);
});

test('check_links pure helpers: content-type gate accepts only 200 + text/html', () => {
  assert.equal(isHtmlPass(200, 'text/html; charset=utf-8'), true);
  assert.equal(isHtmlPass(200, 'TEXT/HTML'), true);
  assert.equal(isHtmlPass(200, 'application/json'), false);
  assert.equal(isHtmlPass(200, 'application/xml'), false);
  assert.equal(isHtmlPass(403, 'text/html'), false);
  assert.equal(isHtmlPass(0, ''), false);
  assert.match(failureReason({ status: 200, contentType: 'application/json' }), /not text\/html/);
  assert.match(failureReason({ status: 404, contentType: 'text/html' }), /HTTP 404/);
});

test('check_links pure helpers: dedupe by href keeping where-seen and anchors', () => {
  const rows = dedupeLinks([
    { href: 'https://a.example/', page: 'vn.html', lang: 'zh', text: 'A' },
    { href: 'https://a.example/', page: 'vn.html', lang: 'zh', text: 'A' },
    { href: 'https://a.example/', page: 'vn.html', lang: 'en', text: 'A' },
    { href: 'https://b.example/', page: 'index.html', lang: 'en', text: 'B' }
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].where, ['vn.html [zh]', 'vn.html [en]']);
  assert.equal(anchorOf('https://x.example/page#terrorism'), 'terrorism');
  assert.equal(anchorOf('https://x.example/page'), '');
});

test('all 9 countries map 3 sources to human-facing web pages (no API/RSS)', () => {
  for (const [iso, slug] of Object.entries(SLUGS)) {
    assert.equal(F.countrySlug(DATA, iso), slug, `slug for ${iso}`);
    assert.equal(F.sourceWebUrl(DATA, iso, 'fcdo'), `https://www.gov.uk/foreign-travel-advice/${slug}`);
    assert.equal(
      F.sourceWebUrl(DATA, iso, 'usState'),
      `https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories/${slug}-travel-advisory.html`
    );
    assert.equal(F.sourceWebUrl(DATA, iso, 'canada'), `https://travel.gc.ca/destinations/${slug}`);
    assert.equal(F.sourceWebUrl(DATA, iso, 'gdelt'), 'https://www.gdeltproject.org/');
  }
});

test('FCDO section anchors point to the right human-facing chapters', () => {
  const expect = { terrorism: 'terrorism', theft: 'crime' };
  for (const [section, anchor] of Object.entries(expect)) {
    assert.equal(
      F.sourceWebUrl(DATA, 'VN', 'fcdo', section),
      `https://www.gov.uk/foreign-travel-advice/vietnam/safety-and-security#${anchor}`
    );
  }
  assert.equal(
    F.sourceWebUrl(DATA, 'VN', 'fcdo', 'unrest'),
    'https://www.gov.uk/foreign-travel-advice/vietnam/safety-and-security#political-situation'
  );
  // US and Canada do not get self-invented anchors.
  assert.doesNotMatch(F.sourceWebUrl(DATA, 'VN', 'usState', 'terrorism'), /#/);
  assert.doesNotMatch(F.sourceWebUrl(DATA, 'VN', 'canada', 'terrorism'), /#/);
});

test('FCDO unrest anchor is derived from each country data section title (9 countries)', () => {
  const expected = {
    VN: 'political-situation', TH: 'political-situation', MY: 'political-situation',
    ID: 'political-situation', KH: 'political-situation', LA: 'political-situation',
    CN: 'political-situation',
    SG: 'protests-and-public-demonstrations', PH: 'demonstrations-and-rallies'
  };
  for (const [iso, anchor] of Object.entries(expected)) {
    const slug = SLUGS[iso];
    assert.equal(
      F.unrestAnchor(DATA, iso), anchor, `${iso} unrest anchor from data section`
    );
    assert.equal(
      F.sourceWebUrl(DATA, iso, 'fcdo', 'unrest'),
      `https://www.gov.uk/foreign-travel-advice/${slug}/safety-and-security#${anchor}`,
      `${iso} full unrest URL`
    );
    // The other two anchors stay fixed regardless of data.
    assert.ok(F.sourceWebUrl(DATA, iso, 'fcdo', 'terrorism').endsWith('#terrorism'));
    assert.ok(F.sourceWebUrl(DATA, iso, 'fcdo', 'theft').endsWith('#crime'));
  }
});

test('slugify lowercases, hyphenates whitespace and strips punctuation; empty section gives no anchor', () => {
  assert.equal(F.slugify('Political situation'), 'political-situation');
  assert.equal(F.slugify('Protests and public demonstrations'), 'protests-and-public-demonstrations');
  assert.equal(F.slugify('Demonstrations and rallies'), 'demonstrations-and-rallies');
  assert.equal(F.slugify("What's happening?"), 'whats-happening');
  const noSection = {
    countries: { XX: { indicators: { unrest: { sources: [{ id: 'fcdo', url: 'https://x/xx', section: [] }] } } } }
  };
  assert.equal(F.unrestAnchor(noSection, 'XX'), '');
  assert.doesNotMatch(F.sourceWebUrl(noSection, 'XX', 'fcdo', 'unrest'), /#/);
});

test('licence links use human-readable pages for all four sources', () => {
  assert.equal(F.licenceWebUrl('fcdo'), 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/');
  assert.equal(F.licenceWebUrl('canada'), 'https://open.canada.ca/en/open-government-licence-canada');
  assert.equal(F.licenceWebUrl('usState'), 'https://www.state.gov/copyright-information/');
  assert.equal(F.licenceWebUrl('gdelt'), 'https://www.gdeltproject.org/about.html');
});

test('no human-facing link contains API/RSS/JSON/XML/data-host strings', () => {
  const banned = [/\/api\/content\//, /\.json/, /\.xml/, /\/_res\/rss\//,
    /data\.international\.gc\.ca/, /data\.gdeltproject\.org/];
  for (const iso of Object.keys(SLUGS)) {
    for (const id of ['fcdo', 'usState', 'canada', 'gdelt']) {
      for (const url of [F.sourceWebUrl(DATA, iso, id), F.licenceWebUrl(id)]) {
        for (const re of banned) assert.doesNotMatch(url, re, `${iso}/${id}: ${url}`);
      }
    }
  }
});

/* --------------------------------------------------------------------------- */
/* Offline tests for the strengthened checker (pure functions only, no network) */
/* --------------------------------------------------------------------------- */

const RESULTS_FIXTURE = [
  { href: 'https://ok.example/', pass: true, status: 200, contentType: 'text/html', where: ['vn.html [en]'] },
  { href: 'https://travel.state.gov/x', pass: false, status: 403,
    first: { status: 403, contentType: 'text/html' },
    retry: { status: 403, contentType: 'text/html' },
    pw: { status: 403, contentType: 'text/html' }, where: ['vn.html [en]'] },
  { href: 'https://flaky.example/', pass: false, status: 0,
    first: { checkError: 'fetch failed' },
    retry: { checkError: 'fetch failed' },
    pw: { checkError: 'TimeoutError' }, where: ['th.html [zh]'] },
  { href: 'https://gone.example/', pass: false, status: 404,
    first: { status: 404, contentType: 'text/html' },
    retry: { status: 404, contentType: 'text/html' }, where: ['id.html [en]'] },
  { href: 'https://broken.example/', pass: false, status: 503,
    first: { status: 503, contentType: 'text/html' },
    retry: { status: 503, contentType: 'text/html' }, where: ['ph.html [zh]'] }
];

test('check_links: network errors and 403 retries classify into distinct buckets', () => {
  assert.equal(classifyFailure({ pass: true }), null);
  assert.equal(classifyFailure(RESULTS_FIXTURE[1]), 'bot-block');
  assert.equal(classifyFailure(RESULTS_FIXTURE[2]), 'network-error');
  assert.equal(classifyFailure(RESULTS_FIXTURE[3]), 'http-404');
  assert.equal(classifyFailure(RESULTS_FIXTURE[4]), 'http-other');
  assert.equal(isNetworkError(RESULTS_FIXTURE[2].first), true);
  assert.equal(isNetworkError({ status: 200, contentType: 'text/html' }), false);
});

test('check_links: summarizeReport counts total, failures, bot blocks, network and real errors', () => {
  assert.deepEqual(summarizeReport(RESULTS_FIXTURE), {
    total: 5, failures: 4, botBlocked: 1, networkErrors: 1,
    http404: 1, httpOther: 1, realErrors: 2
  });
});

test('check_links: attemptTrace spells out original / retry / browser results', () => {
  const t = attemptTrace(RESULTS_FIXTURE[2]);
  assert.match(t.original, /network error: fetch failed/);
  assert.match(t.retry, /network error: fetch failed/);
  assert.match(t.browser, /network error: TimeoutError/);
  assert.match(attemptTrace(RESULTS_FIXTURE[1]).browser, /HTTP 403/);
});

test('check_links: report header, bot-block section and counts are derived from the rows', () => {
  const md = renderReport(RESULTS_FIXTURE, []);
  assert.match(md, /链接总数 \(Links checked\): 5/);
  assert.match(md, /失败数 \(Failures\): 4/);
  assert.match(md, /403 机器人拦截数[^\n]*: 1/);
  assert.match(md, /网络错误数[^\n]*: 1/);
  assert.match(md, /真正 404\/其他错误数[^\n]*: 2/);
  assert.match(md, /## 机器人拦截（需人工在真实浏览器核对）/);
  assert.match(md, /原始请求失败原因 \| 重试结果 \| 浏览器复测结果/);
  assert.match(md, /https:\/\/travel\.state\.gov\/x/);
});

test('check_links: mapLimit caps in-flight work at 4 and preserves input order', async () => {
  let active = 0, max = 0;
  const out = await mapLimit([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 4, async (n) => {
    active++;
    max = Math.max(max, active);
    await new Promise((r) => setTimeout(r, 1));
    active--;
    return n * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
  assert.equal(max, 4);
});

test('check_links collects city news links with city and subsection provenance', () => {
  const security = {
    cities: {
      'VN:hanoi': {
        newsLinks: {
          terrorism: [
            { url: 'https://news.example/a', ok: true },
            { url: 'javascript:alert(1)', ok: true }
          ],
          unrest: [{ url: 'http://news.example/p', ok: false }]
        }
      }
    }
  };
  const rows = collectNewsLinks(security);
  assert.equal(rows.length, 2, 'non-http news link skipped');
  assert.equal(rows[0].page, '新闻链接/terrorism');
  assert.equal(rows[0].lang, 'VN:hanoi');
  assert.equal(rows[0].linkKind, 'news');
  assert.equal(rows[1].page, '新闻链接/unrest');
  const deduped = dedupeLinks(rows);
  assert.ok(deduped.some((r) => r.where.includes('新闻链接/terrorism [VN:hanoi]')));
  assert.equal(collectNewsLinks(null).length, 0);
});

test('check_links domain categories name the real publisher, not an airport or airline', () => {
  assert.equal(categoryOf('https://www.dephub.go.id/post/something'), '印度尼西亚交通部');
  assert.equal(categoryOf('https://www.met.gov.my/en/news'), '马来西亚气象局');
  assert.equal(categoryOf('https://www.openstreetmap.org/copyright'), 'OpenStreetMap 版权页');
  assert.equal(categoryOf('https://example.com/'), '');
  const md = renderReport([
    { href: 'https://www.met.gov.my/x', pass: false, status: 404,
      first: { status: 404, contentType: 'text/html' }, where: ['新闻链接/unrest [MY:kl]'] }
  ], []);
  assert.match(md, /\| 马来西亚气象局 \|/);
  assert.match(md, /## 链接类别（按域名判断）/);
});
