import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sec from '../scripts/update_security.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = readFileSync(resolve(ROOT, 'scripts/update_security.mjs'), 'utf8');
const DATA = JSON.parse(readFileSync(resolve(ROOT, 'data/security.json'), 'utf8'));
const SITE = sec.loadSiteCountries(ROOT);

test('national scale conversion is deterministic 1-5', () => {
  assert.equal(sec.fcdoLevel([]).score, 1);
  assert.equal(sec.fcdoLevel(['avoid_all_but_essential_travel_to_parts']).score, 2);
  assert.equal(sec.fcdoLevel(['avoid_all_travel_to_parts']).score, 3);
  assert.equal(sec.fcdoLevel(['avoid_all_but_essential_travel']).score, 4);
  assert.equal(sec.fcdoLevel(['avoid_all_travel']).score, 5);
  assert.equal(sec.usLevel('Vietnam - Level 1: Exercise Normal Precautions').score, 1);
  assert.equal(sec.usLevel('China - Level 2: Exercise Increased Caution').score, 2);
  assert.equal(sec.usLevel('X - Level 3: Reconsider Travel').score, 3);
  assert.equal(sec.usLevel('X - Level 4: Do Not Travel').score, 4);
  assert.equal(sec.canadaLevel(0).score, 1);
  assert.equal(sec.canadaLevel(1).score, 2);
  assert.equal(sec.canadaLevel(2).score, 4);
  assert.equal(sec.canadaLevel(3).score, 5);
  assert.deepEqual(DATA.meta.scaleMap.fcdo.statusToScore, sec.FCDO_STATUS_SCORE);
  assert.deepEqual(DATA.meta.scaleMap.usState.levelToScore, sec.US_LEVEL_SCORE);
  assert.deepEqual(DATA.meta.scaleMap.canada.advisoryStateToScore, sec.CANADA_STATE_SCORE);
});

test('median aggregation and partial marking', () => {
  assert.deepEqual(sec.combineScores([{ score: 1 }, { score: 2 }, { score: 4 }]),
    { score: 2, partial: false, used: 3, total: 3 });
  assert.deepEqual(sec.combineScores([{ score: 2 }, { score: 3 }]),
    { score: 3, partial: true, used: 2, total: 2 });
  assert.deepEqual(sec.combineScores([{ score: 1 }, { score: 3 }]),
    { score: 2, partial: true, used: 2, total: 2 });
  assert.equal(sec.combineScores([{ score: 4 }]).partial, true);
  assert.equal(sec.combineScores([{ score: null }, { score: null }]).score, null);
  assert.equal(sec.combineScores([{ score: 1 }, { score: 3 }, { score: 5 }]).score, 3);
});

test('keyword rules and FCDO section extraction are reproducible', () => {
  assert.equal(sec.keywordScore('', sec.KEYWORD_RULES.terrorism), 1);
  assert.ok(sec.keywordScore('There is a high threat of terrorist attack and frequent attacks', sec.KEYWORD_RULES.terrorism) >= 4);
  const html = '<h2 id="crime">Crime</h2><p>Petty crime such as pickpocketing is common in tourist areas.</p>' +
    '<h2 id="health">Health</h2><p>Other text.</p>';
  const crime = sec.fcdoSection(html, sec.FCDO_HEADING_RULES.theft);
  assert.equal(crime.length, 1);
  assert.equal(crime[0].heading, 'Crime');
  assert.match(crime[0].text, /pickpocketing is common/);
});

test('CAMEO filter keeps 14*, 145 and 180/181/183 only', () => {
  assert.equal(sec.cameoCategory('140'), 'protest');
  assert.equal(sec.cameoCategory('141'), 'protest');
  assert.equal(sec.cameoCategory('145'), 'riot');
  assert.equal(sec.cameoCategory('180'), 'violence');
  assert.equal(sec.cameoCategory('181'), 'violence');
  assert.equal(sec.cameoCategory('183'), 'violence');
  assert.equal(sec.cameoCategory('190'), null);
  assert.equal(sec.cameoCategory('042'), null);
  assert.equal(sec.cameoCategory(''), null);
});

test('ActionGeo coordinate matching uses the site cities and a radius', () => {
  const cities = sec.flattenCities(SITE);
  assert.equal(cities.length, 37);
  assert.deepEqual([...new Set(cities.map((c) => c.country))].sort(), ['ID', 'MY', 'PH', 'SG', 'TH', 'VN']);
  assert.ok(sec.haversineKm(13.7563, 100.5018, 13.7563, 100.5018) < 0.001);
  const bangkok = sec.matchCity(13.76, 100.50, cities, 50);
  assert.ok(bangkok);
  assert.equal(bangkok.key, 'TH:bangkok');
  assert.equal(sec.matchCity(13.76, 100.50, cities, 0.1), null);
  assert.equal(sec.matchCity(48.85, 2.35, cities, 50), null);
  assert.equal(sec.matchCity('bad', 100.5, cities, 50), null);
});

test('event-to-score bands are monotonic and capped', () => {
  assert.equal(sec.scoreFromEvents(1, 0, sec.UNREST_BANDS), 1);
  assert.equal(sec.scoreFromEvents(1, 3, sec.UNREST_BANDS), 2);
  assert.equal(sec.scoreFromEvents(1, 12, sec.UNREST_BANDS), 4);
  assert.equal(sec.scoreFromEvents(4, 99, sec.TERROR_BANDS), 5);
  assert.equal(sec.scoreFromEvents(null, 1, sec.TERROR_BANDS), 2);
});

test('forbidden third-party sources are absent from code and data', () => {
  const banned = ['numbeo', 'acled', 'gtd', 'unodc', 'reliefweb', 'isitsafetotravel', 'smartraveller', 'gpi'];
  for (const source of banned) {
    const re = new RegExp(`\\b${source}\\b`, 'i');
    assert.equal(re.test(SCRIPT), false, `builder references ${source}`);
    assert.equal(re.test(JSON.stringify(DATA)), false, `snapshot references ${source}`);
  }
  const urls = JSON.stringify(DATA.meta.sources);
  for (const host of ['gov.uk', 'travel.state.gov', 'data.international.gc.ca', 'data.gdeltproject.org']) {
    assert.ok(urls.includes(host), `missing allowed source ${host}`);
  }
});

test('snapshot JSON structure, coverage and sampling metadata', () => {
  assert.equal(DATA.meta.schemaVersion, 1);
  assert.ok(DATA.meta.generatedAt);
  assert.ok(DATA.meta.scaleMap && DATA.meta.indicatorRules);
  assert.equal(DATA.meta.coverage.length, 9);
  assert.equal(Object.keys(DATA.countries).length, 9);
  const onSite = DATA.meta.coverage.filter((c) => c.onSite).map((c) => c.iso).sort();
  assert.deepEqual(onSite, ['ID', 'MY', 'PH', 'SG', 'TH', 'VN']);
  assert.equal(Object.keys(DATA.cities).length, 37);

  for (const [iso, c] of Object.entries(DATA.countries)) {
    assert.equal(c.iso, iso);
    for (const key of ['overall', 'terrorism', 'unrest', 'theft']) {
      const node = key === 'overall' ? c.overall : c.indicators[key];
      assert.ok(node, `${iso} missing ${key}`);
      assert.ok(node.score === null || (node.score >= 1 && node.score <= 5), `${iso} ${key} score out of range`);
      assert.equal(typeof node.partial, 'boolean');
      for (const s of node.sources) {
        assert.ok(s.id && s.url && s.fetchedAt, `${iso} ${key} source incomplete`);
      }
    }
  }

  for (const [key, city] of Object.entries(DATA.cities)) {
    assert.equal(city.key, key);
    assert.equal(city.theft.estimate, 'country');
    assert.equal(city.theft.source, 'national');
    assert.ok(city.unrest.events && city.terrorism.events);
    assert.ok(city.unrest.score >= 1 && city.unrest.score <= 5);
    assert.ok(city.terrorism.score >= 1 && city.terrorism.score <= 5);
  }

  const g = DATA.meta.gdelt;
  assert.equal(g.method.includes('systematic sampling'), true);
  assert.ok(g.filesPlanned > 0);
  assert.ok(g.filesOk >= 0 && g.files404 >= 0 && g.filesFailed >= 0);
  assert.equal(g.filesOk + g.files404 + g.filesFailed, g.filesPlanned);
  assert.ok(g.utcStart && g.utcEnd);
  assert.equal(g.radiusKm, 50);
  assert.deepEqual(g.slotHours, [0, 6, 12, 18]);
  assert.equal(g.windowDays, 90);
});
