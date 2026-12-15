import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refreshCanadaTerrorFlags, TERROR_BANDS } from '../scripts/refresh_canada_terror_flags.mjs';
import {
  TERROR_BANDS as UPDATER_BANDS, OVERALL_FLOOR_RULE, CITY_OVERALL_FLOOR_RULE
} from '../scripts/update_security.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(readFileSync(resolve(ROOT, p), 'utf8'));
const CANADA = read('data/canada-live.json');
const COMMITTED = read('data/security.json');

/* The pure function is tested on a self-contained fixture so the assertions
 * stay meaningful before and after data/security.json is refreshed. */
function terrorNode(score, bonus, usMention, caMention, tier) {
  return {
    score, bonus, usMention, caMention, tier,
    sources: [
      { id: 'fcdo', score: tier },
      { id: 'usState', mentionsTerrorism: usMention },
      { id: 'canada', mentionsTerrorism: caMention }
    ]
  };
}
const clampN = (v) => Math.max(1, Math.min(5, Math.round(v)));
/* Mirror applyOverallFloor for fixture assertions: composite = max(pre,
 * highest component - 1), capped at 5. */
function floorScore(nationalBase, corr, components) {
  const pre = clampN(nationalBase + corr);
  let item = 'terrorism', max = 0;
  for (const k of ['terrorism', 'unrest', 'theft']) {
    if (clampN(components[k]) > max) { max = clampN(components[k]); item = k; }
  }
  return { score: Math.min(5, Math.max(pre, max - 1)), pre, item, max };
}
function city(country, violence, terrorScore, natScore, corr, base) {
  const components = { terrorism: terrorScore, unrest: 1, theft: base };
  const floor = floorScore(base, corr, components);
  return {
    country,
    terrorism: { score: terrorScore, nationalScore: natScore, events: { violence, total: violence } },
    unrest: { score: 1, nationalScore: 1 },
    theft: { score: base, nationalScore: base, estimate: 'country', source: 'national' },
    overall: {
      score: floor.score, nationalBase: base, gdeltCorrection: corr, components,
      preFloorScore: floor.pre, floorApplied: floor.score > floor.pre,
      floorItem: floor.item, floorMax: floor.max, rule: CITY_OVERALL_FLOOR_RULE
    }
  };
}
function fixture() {
  return {
    countries: {
      SG: { indicators: { terrorism: terrorNode(2, 0, false, false, 2) } },
      CN: { indicators: { terrorism: terrorNode(3, 1, true, true, 2) } },
      TH: { indicators: { terrorism: terrorNode(4, 1, false, true, 3) } }
    },
    cities: {
      'SG:singapore': city('SG', 0, 2, 2, 0, 1),
      'SG:jurong': city('SG', 1, 3, 2, 1, 1),
      'SG:changi': city('SG', 0, 2, 2, 0, 1),
      'TH:bangkok': city('TH', 3, 5, 4, 1, 2)
    }
  };
}
/* Fixture with a country-level overall (baseScore) so the shared floor pass
 * can be checked at both national and city level. */
function floorFixture() {
  const f = fixture();
  f.countries.SG.overall = { baseScore: 1, score: 1 };
  return f;
}
function terror(security, iso) { return security.countries[iso].indicators.terrorism; }
function canadaSource(ind) { return ind.sources.find((s) => s.id === 'canada'); }

test('TERROR_BANDS match the update_security bands', () => {
  assert.deepEqual(TERROR_BANDS, [[1, 1], [3, 2], [6, 3]]);
  assert.deepEqual(TERROR_BANDS, UPDATER_BANDS);
});

test('Singapore: live terrorism paragraph flips the flag and raises the national score 2 -> 3', () => {
  const before = terror(fixture(), 'SG');
  assert.equal(before.caMention, false);
  assert.equal(before.usMention, false);
  assert.equal(before.score, 2);
  assert.ok(CANADA.countries.SG.excerpts.terrorism.trim());

  const out = refreshCanadaTerrorFlags(fixture(), CANADA);
  const after = terror(out, 'SG');
  assert.equal(after.caMention, true);
  assert.equal(canadaSource(after).mentionsTerrorism, true);
  assert.equal(after.usMention, false, 'US mention is unchanged');
  assert.equal(after.tier, before.tier, 'tier is unchanged');
  assert.equal(after.bonus, 1);
  assert.equal(after.score, 3);

  for (const id of ['singapore', 'jurong', 'changi']) {
    const key = 'SG:' + id;
    const cityNode = out.cities[key];
    const old = fixture().cities[key];
    assert.equal(cityNode.terrorism.nationalScore, 3, id + ' nationalScore');
    assert.equal(cityNode.terrorism.score, Math.max(1, Math.min(5, 3 + (
      cityNode.terrorism.events.violence >= 6 ? 3 : cityNode.terrorism.events.violence >= 3 ? 2 :
      cityNode.terrorism.events.violence >= 1 ? 1 : 0))), id + ' city score by bands');
    assert.equal(cityNode.overall.components.terrorism, cityNode.terrorism.score, id + ' component synced');
    assert.equal(cityNode.overall.gdeltCorrection,
      (cityNode.terrorism.score > 3 || cityNode.unrest.score > cityNode.unrest.nationalScore) ? 1 : 0,
      id + ' correction');
    // Rule change: overall.score now comes from the shared floor pass, not the
    // bare clamp(nationalBase + gdeltCorrection) recomputed in the city loop.
    assert.equal(cityNode.overall.score,
      floorScore(cityNode.overall.nationalBase, cityNode.overall.gdeltCorrection,
        cityNode.overall.components).score, id + ' floored overall score');
    assert.deepEqual(cityNode.unrest, old.unrest, id + ' unrest unchanged');
    assert.deepEqual(cityNode.theft, old.theft, id + ' theft unchanged');
  }
});

test('China: null live excerpt clears the flag, but the unchanged US mention keeps the score', () => {
  const before = terror(fixture(), 'CN');
  assert.equal(before.caMention, true);
  assert.equal(before.score, 3);
  assert.equal(CANADA.countries.CN.excerpts.terrorism, null);

  const after = terror(refreshCanadaTerrorFlags(fixture(), CANADA), 'CN');
  assert.equal(after.caMention, false);
  assert.equal(canadaSource(after).mentionsTerrorism, false);
  assert.equal(after.usMention, true, 'US mention is unchanged');
  assert.equal(after.bonus, 1, 'US mention alone still grants the +1 bonus');
  assert.equal(after.tier, before.tier);
  assert.equal(after.score, 3, 'score unchanged');
});

test('Bangkok and every Thailand field stay untouched', () => {
  const old = fixture();
  const out = refreshCanadaTerrorFlags(old, CANADA);
  assert.deepEqual(out.countries.TH, old.countries.TH);
  assert.deepEqual(out.cities['TH:bangkok'], old.cities['TH:bangkok']);
});

test('only the expected fields change', () => {
  const old = fixture();
  const out = refreshCanadaTerrorFlags(old, CANADA);
  const changedCountries = Object.keys(old.countries).filter(
    (iso) => JSON.stringify(old.countries[iso]) !== JSON.stringify(out.countries[iso]));
  assert.deepEqual(changedCountries, ['SG', 'CN']);
  const changedCities = Object.keys(old.cities).filter(
    (key) => JSON.stringify(old.cities[key]) !== JSON.stringify(out.cities[key]));
  assert.deepEqual(changedCities.sort(), ['SG:changi', 'SG:jurong', 'SG:singapore']);
});

test('pure function leaves its inputs alone and running twice is idempotent', () => {
  const input = fixture();
  const before = JSON.stringify(input);
  const once = refreshCanadaTerrorFlags(input, CANADA);
  const twice = refreshCanadaTerrorFlags(once, CANADA);
  assert.equal(JSON.stringify(input), before, 'input security not mutated');
  assert.deepEqual(twice, once, 'second pass produces identical data');
});

/* (a) Real committed data is a fixed point of the refresh, now including
 * overall.score and the whole floor field set. Replaces the old per-field
 * loop that deliberately excluded overall.score. */
test('real committed data is unchanged by a refresh (whole-object deep equal)', () => {
  assert.deepEqual(refreshCanadaTerrorFlags(COMMITTED, CANADA), COMMITTED);
});

/* (b) Every real Thailand city and the country node stay byte-for-byte equal. */
test('real committed Thailand cities and country stay untouched', () => {
  const out = refreshCanadaTerrorFlags(COMMITTED, CANADA);
  for (const [key, city] of Object.entries(COMMITTED.cities)) {
    if (key.startsWith('TH:')) assert.deepEqual(out.cities[key], city, key + ' unchanged');
  }
  assert.deepEqual(out.countries.TH, COMMITTED.countries.TH);
});

/* (c) Neither input object is mutated in memory. */
test('refresh does not mutate either input object', () => {
  const canadaBefore = JSON.stringify(CANADA);
  const committedBefore = JSON.stringify(COMMITTED);
  refreshCanadaTerrorFlags(COMMITTED, CANADA);
  assert.equal(JSON.stringify(CANADA), canadaBefore, 'canada input not mutated');
  assert.equal(JSON.stringify(COMMITTED), committedBefore, 'security input not mutated');
});

test('overall floor is applied at national and city level and is idempotent', () => {
  const input = floorFixture();
  const before = JSON.stringify(input);
  const once = refreshCanadaTerrorFlags(input, CANADA);
  assert.equal(JSON.stringify(input), before, 'input security not mutated');

  // National: SG baseScore 1, terrorism 3 -> score 2, floored by terrorism.
  const sg = once.countries.SG.overall;
  assert.equal(once.countries.SG.indicators.terrorism.score, 3);
  assert.equal(sg.baseScore, 1);
  assert.equal(sg.score, 2);
  assert.equal(sg.preFloorScore, 1);
  assert.equal(sg.floorApplied, true);
  assert.equal(sg.floorItem, 'terrorism');
  assert.equal(sg.floorMax, 3);
  assert.equal(sg.rule, OVERALL_FLOOR_RULE);

  // City: jurong terrorism 4, pre-floor 2 -> score 3; singapore/changi -> 2.
  assert.equal(once.cities['SG:jurong'].terrorism.score, 4);
  assert.equal(once.cities['SG:jurong'].overall.preFloorScore, 2);
  assert.equal(once.cities['SG:jurong'].overall.score, 3);
  for (const id of ['singapore', 'jurong', 'changi']) {
    const o = once.cities['SG:' + id].overall;
    assert.equal(o.score, floorScore(o.nationalBase, o.gdeltCorrection, o.components).score,
      id + ' floored by the shared rule');
    assert.equal(o.rule, CITY_OVERALL_FLOOR_RULE, id + ' city floor rule');
  }
  assert.deepEqual(refreshCanadaTerrorFlags(once, CANADA), once, 'second pass identical');
});
