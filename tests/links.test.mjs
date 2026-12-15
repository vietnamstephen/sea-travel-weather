import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  collectExternalLinks, isHtmlPass, dedupeLinks, anchorOf, failureReason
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
  const expect = { terrorism: 'terrorism', unrest: 'political-situation', theft: 'crime' };
  for (const [section, anchor] of Object.entries(expect)) {
    assert.equal(
      F.sourceWebUrl(DATA, 'VN', 'fcdo', section),
      `https://www.gov.uk/foreign-travel-advice/vietnam/safety-and-security#${anchor}`
    );
  }
  // US and Canada do not get self-invented anchors.
  assert.doesNotMatch(F.sourceWebUrl(DATA, 'VN', 'usState', 'terrorism'), /#/);
  assert.doesNotMatch(F.sourceWebUrl(DATA, 'VN', 'canada', 'terrorism'), /#/);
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
