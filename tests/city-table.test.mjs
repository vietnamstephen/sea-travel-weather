import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  score, theftTier, floorCell, evidenceCell, countrySection, sourceStatusSection,
  canadaCheckSection, canadaExpectedCode, liveHasSentence,
  liveExcerptKey, liveExcerptCitation, buildTable,
  ROOT, DEFAULT_OUT, TIER, NOT_NAMED, CANADA_SCORE
} from '../scripts/build_city_table.mjs';

const SECURITY = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/security.json'), 'utf8'));
const MENTIONS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/theft-mentions.json'), 'utf8'));
const CANADA = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/canada-live.json'), 'utf8'));

test('score clamps to 1-5 and falls back to 1', () => {
  assert.equal(score(9), 5);
  assert.equal(score(-3), 1);
  assert.equal(score(null), 1);
  assert.equal(score(3.6), 4);
});

test('theftTier: named city is high, unnamed nationalScore 2 is typical, 1 is low', () => {
  assert.equal(theftTier('ID:bali', SECURITY.cities['ID:bali'], MENTIONS), 'high');
  assert.equal(theftTier('PH:manila', SECURITY.cities['PH:manila'], MENTIONS), 'high');
  assert.equal(theftTier('PH:cebu', SECURITY.cities['PH:cebu'], MENTIONS), 'high');
  assert.equal(theftTier('TH:bangkok', SECURITY.cities['TH:bangkok'], MENTIONS), 'typical');
  assert.equal(theftTier('VN:hanoi', SECURITY.cities['VN:hanoi'], MENTIONS), 'low');
  assert.equal(TIER.high, '高发');
  assert.equal(TIER.typical, '一般');
  assert.equal(TIER.low, '较少');
});

test('theftTier degrades to nationalScore when mentions data is missing', () => {
  assert.equal(theftTier('ID:bali', SECURITY.cities['ID:bali'], null), 'typical',
    'without mentions, Bali falls back to its nationalScore 2');
  assert.equal(theftTier('VN:hanoi', SECURITY.cities['VN:hanoi'], null), 'low');
});

test('evidenceCell shows source link + verbatim sentence, or NOT_NAMED', () => {
  const bali = evidenceCell(MENTIONS, 'ID:bali');
  assert.match(bali, /\[英国 FCDO\]\(https:\/\/www\.gov\.uk\//);
  assert.match(bali, /bag-snatching in Bali/);
  assert.match(bali, /\[加拿大政府\]\(https:\/\/travel\.gc\.ca\/destinations\/indonesia\)/);
  assert.equal(evidenceCell(MENTIONS, 'VN:hanoi'), NOT_NAMED);
});

test('countrySection has overall, three subscores, country tip and a city row per city', () => {
  const id = countrySection(SECURITY, MENTIONS, 'ID');
  assert.match(id, /## 印度尼西亚|## Indonesia/);
  assert.match(id, /国家综合分：\d/);
  assert.match(id, /恐怖主义：\d/);
  assert.match(id, /游行：\d/);
  assert.match(id, /盗抢：\d/);
  assert.match(id, /国家级「注意财物」提示/);
  assert.match(id, /gov\.uk\/foreign-travel-advice\/indonesia\/safety-and-security/);
  assert.match(id, /\| 城市 \| 恐怖主义 \| 游行 \| 盗抢 \| 盗抢档位 \| 点名依据 \| 是否因此规则上调 \|/);
  assert.match(id, /\| Bali \/ Denpasar \|.*\| 高发 \|/);
  assert.match(id, /高发/);
});

test('countrySection marks an unnamed city with 一般/较少 and NOT_NAMED', () => {
  const vn = countrySection(SECURITY, MENTIONS, 'VN');
  assert.match(vn, /\| 较少 \| 未被官方原文点名 \|/);
  assert.doesNotMatch(vn, /高发/);
});

test('sourceStatusSection lists status codes and the US 403 note', () => {
  const out = sourceStatusSection(MENTIONS);
  assert.match(out, /## 数据来源状态/);
  assert.match(out, /\| 国家 \| FCDO \| 加拿大 \| 美国国务院 \|/);
  assert.match(out, /\| VN \| 200 \| 200 \| 403 \|/);
  assert.match(out, /403/);
  assert.match(out, /没有使用/);
});

test('buildTable covers every country and ends with the source-status section', () => {
  const md = buildTable(SECURITY, MENTIONS);
  for (const iso of Object.keys(SECURITY.countries)) {
    assert.ok(md.includes(`（${iso}）`), `missing country section ${iso}`);
  }
  assert.ok(md.indexOf('## 数据来源状态') > md.indexOf('## '), 'status section must come last');
  assert.match(md, /未被官方原文点名/);
  assert.match(md, /高发/);
  assert.match(md, /一般/);
  assert.match(md, /较少/);
});

test('buildTable links are human-facing: no API, JSON, XML or RSS addresses', () => {
  const md = buildTable(SECURITY, MENTIONS);
  // The legend prose names the snapshot files; only emitted hrefs matter.
  assert.doesNotMatch(md, /\/api\//);
  assert.doesNotMatch(md, /\/_res\/rss\//);
  assert.doesNotMatch(md, /data\.international\.gc\.ca/);
  assert.doesNotMatch(md, /data\.gdeltproject\.org/);
  const hrefs = [...md.matchAll(/\]\((https?:[^)]+)\)/g)].map((m) => m[1]);
  assert.ok(hrefs.length > 0);
  for (const href of hrefs) {
    assert.ok(/gov\.uk|travel\.gc\.ca/.test(href), `unexpected link host ${href}`);
    assert.ok(!/#?\bapi\b/.test(href), `api in link ${href}`);
  }
});

test('buildTable and countrySection tolerate missing mentions data', () => {
  const md = buildTable(SECURITY, null);
  assert.match(md, /未被官方原文点名/);
  assert.doesNotMatch(md, /\| 高发 \|/, 'no city row is high when mentions missing');
  assert.ok(countrySection(SECURITY, null, 'TH').includes('无国家级点名句'));
  assert.ok(sourceStatusSection(null).includes('数据来源状态'));
});

test('default output lives under the user home reports directory', () => {
  assert.equal(DEFAULT_OUT, path.join(os.homedir(), 'WorkBuddy', 'reports', 'YETU-LINK-01', 'city-table.md'));
  assert.ok(path.isAbsolute(DEFAULT_OUT));
});

test('Canada audit section lists raw levels, mapped scores, live risk and consistency', () => {
  assert.equal(CANADA_SCORE['0'], 1);
  assert.equal(CANADA_SCORE['1'], 2);
  assert.equal(CANADA_SCORE['2'], 4);
  assert.equal(CANADA_SCORE['3'], 5);
  assert.equal(canadaExpectedCode('Take normal security precautions'), '0');
  assert.equal(canadaExpectedCode('Exercise a high degree of caution (with regional advisories)'), '1');
  const md = canadaCheckSection(SECURITY, MENTIONS, CANADA);
  assert.match(md, /## 加拿大来源核对/);
  assert.match(md, /2026-12-15 抓取的 travel\.gc\.ca 现行页面/);
  assert.match(md, /\| 国家 \| 等级代码 \(raw\) \| 映射分数 \| 现行页面风险等级 \| 页面 Last updated \| 是否一致 \|/);
  assert.match(md, /19 October 2026 10:37 ET/);
  assert.match(md, /09 December 2026 12:59 ET/);
  assert.match(md, /恐袭加分依据核对（只报告，不改算法）/);
  assert.match(md, /城市点名句（加拿大，人工\/会话外核对）/);
  assert.match(md, /PH:manila：Pickpocketing and armed robberies are frequent/);
  assert.match(md, /PH:cebu：Pickpocketing and armed robberies are frequent/);
  assert.match(md, /ID:bali：Petty crime, such as pickpocketing and purse snatching/);
  // Rule change: a confirmed sentence now cites the live human-facing page
  // (ID:bali matches excerpts.theft). The audit still never fetches anything
  // and never emits API/RSS/data-host addresses.
  assert.match(md, /现行页面摘录中可见：https:\/\/travel\.gc\.ca\/destinations\/indonesia/);
  assert.doesNotMatch(md, /\/api\/|\/_res\/rss\/|data\.international\.gc\.ca/,
    'audit section cites only the human-facing page');
});

test('buildTable includes the Canada audit even when the live snapshot is missing', () => {
  const md = buildTable(SECURITY, MENTIONS, null);
  assert.match(md, /## 加拿大来源核对/);
  assert.match(md, /无法判定/);
  assert.match(md, /人工\/会话外核对结果/);
});

test('floorCell reports the raise with before/after scores, or no', () => {
  assert.equal(floorCell({ floorApplied: true, preFloorScore: 3, score: 4 }), '是（原 3 → 现 4）');
  assert.equal(floorCell({ floorApplied: false, preFloorScore: 3, score: 3 }), '否');
  assert.equal(floorCell(null), '否');
  const md = countrySection(SECURITY, MENTIONS, 'TH');
  assert.match(md, /- 是否因此规则上调：/);
  for (const line of md.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| 城市') &&
    !l.startsWith('| ---'))) {
    assert.match(line, /\| (否|是（原 \d → 现 \d）) \|$/, 'each city row ends with the floor column');
  }
});

/* ---- City mention sentence citation (self-contained, no real data) ---- */
const SENTENCE = 'Pickpocketing and armed robberies are frequent, especially in large cities such as Manila and Cebu.';
function sampleCanada(sentence, opts) {
  opts = opts || {};
  return {
    countries: {
      PH: {
        url: 'https://travel.gc.ca/destinations/philippines',
        lastUpdated: '15 October 2026 08:02 ET',
        excerpts: opts.noMatch ? { theft: 'unrelated text' } : { transportation: sentence },
        excerptSections: { transportation: 'Transportation' }
      }
    }
  };
}
const sampleMentions = () => ({ cities: { 'PH:manila': [{ source: 'canada', sentence: SENTENCE }] } });
const noSecurity = { countries: {} };

test('liveHasSentence keeps its boolean contract; liveExcerptKey returns the matched key', () => {
  const live = sampleCanada(SENTENCE);
  assert.equal(liveExcerptKey(live, 'PH', SENTENCE), 'transportation');
  assert.equal(liveHasSentence(live, 'PH', SENTENCE), true);
  assert.equal(liveExcerptKey(live, 'PH', 'absent text'), false);
  assert.equal(liveHasSentence(live, 'PH', 'absent text'), false);
  assert.equal(liveExcerptKey(null, 'PH', SENTENCE), null);
  assert.equal(liveHasSentence(null, 'PH', SENTENCE), null);
});

test('found sentence cites page URL, section name and Last updated', () => {
  const md = canadaCheckSection(noSecurity, sampleMentions(), sampleCanada(SENTENCE));
  assert.match(md, /PH:manila/);
  assert.ok(md.includes(
    '现行页面摘录中可见：https://travel.gc.ca/destinations/philippines，Transportation 一节，页面 Last updated: 15 October 2026 08:02 ET'));
  assert.doesNotMatch(md, /需人工\/会话外核对/);
});

test('not-found sentence keeps the need-manual-check wording', () => {
  const md = canadaCheckSection(noSecurity, sampleMentions(), sampleCanada(SENTENCE, { noMatch: true }));
  assert.match(md, /现行页面摘录中未见，需人工\/会话外核对（本脚本不联网）/);
});

test('missing canadaLive keeps the cannot-compare wording', () => {
  const md = canadaCheckSection(noSecurity, sampleMentions(), null);
  assert.match(md, /无法直接比对，由人工\/会话外核对结果（本脚本不联网）/);
});

test('citation omits the section clause when excerptSections has no matching key', () => {
  const live = sampleCanada(SENTENCE);
  delete live.countries.PH.excerptSections;
  const md = canadaCheckSection(noSecurity, sampleMentions(), live);
  assert.ok(md.includes(
    '现行页面摘录中可见：https://travel.gc.ca/destinations/philippines，页面 Last updated: 15 October 2026 08:02 ET'));
  assert.doesNotMatch(md, /一节/);
});

test('real PH Transportation excerpt is verbatim and the real table cites the live page', () => {
  assert.equal(CANADA.countries.PH.excerpts.transportation, SENTENCE);
  assert.equal(CANADA.countries.PH.excerptSections.transportation, 'Transportation');

  const md = buildTable(SECURITY, MENTIONS, CANADA);
  for (const key of ['PH:manila', 'PH:cebu']) {
    const line = md.split('\n').find((l) => l.startsWith('- ' + key + '：'));
    assert.ok(line, key + ' audit line exists');
    assert.ok(line.includes('travel.gc.ca/destinations/philippines'), key + ' cites the live page URL');
    assert.ok(line.includes('Transportation'), key + ' cites the section name');
    assert.ok(line.includes('15 October 2026'), key + ' cites the page Last updated');
    assert.doesNotMatch(line, /需人工/, key + ' no longer needs manual verification');
  }
});
