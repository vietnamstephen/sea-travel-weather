import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refreshCanadaTerrorFlags, TERROR_BANDS } from '../scripts/refresh_canada_terror_flags.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(readFileSync(resolve(ROOT, p), 'utf8'));
const SECURITY = read('data/security.json');
const CANADA = read('data/canada-live.json');

function terror(security, iso) {
  return security.countries[iso].indicators.terrorism;
}
function canadaSource(ind) {
  return ind.sources.find((s) => s.id === 'canada');
}

test('TERROR_BANDS match the update_security bands', () => {
  assert.deepEqual(TERROR_BANDS, [[1, 1], [3, 2], [6, 3]]);
});

test('Singapore: live terrorism paragraph flips the flag and raises the national score 2 -> 3', () => {
  const before = terror(SECURITY, 'SG');
  assert.equal(before.caMention, false);
  assert.equal(before.usMention, false);
  assert.equal(before.score, 2);
  assert.equal(typeof CANADA.countries.SG.excerpts.terrorism, 'string');
  assert.ok(CANADA.countries.SG.excerpts.terrorism.trim());

  const out = refreshCanadaTerrorFlags(SECURITY, CANADA);
  const after = terror(out, 'SG');
  assert.equal(after.caMention, true);
  assert.equal(canadaSource(after).mentionsTerrorism, true);
  assert.equal(after.usMention, false, 'US mention is unchanged');
  assert.equal(after.tier, before.tier, 'tier is unchanged');
  assert.equal(after.bonus, 1);
  assert.equal(after.score, 3);

  for (const id of ['singapore', 'jurong', 'changi']) {
    const city = out.cities['SG:' + id];
    const old = SECURITY.cities['SG:' + id];
    assert.equal(city.terrorism.nationalScore, 3, id + ' nationalScore');
    assert.equal(city.terrorism.score, Math.max(1, Math.min(5, 3 + (
      city.terrorism.events.violence >= 6 ? 3 : city.terrorism.events.violence >= 3 ? 2 :
      city.terrorism.events.violence >= 1 ? 1 : 0))), id + ' city score by bands');
    assert.equal(city.overall.components.terrorism, city.terrorism.score, id + ' component synced');
    assert.equal(city.overall.gdeltCorrection,
      (city.terrorism.score > 3 || city.unrest.score > city.unrest.nationalScore) ? 1 : 0, id + ' correction');
    assert.equal(city.overall.score, Math.max(1, Math.min(5, city.overall.nationalBase + city.overall.gdeltCorrection)));
    assert.deepEqual(city.unrest, old.unrest, id + ' unrest unchanged');
    assert.deepEqual(city.theft, old.theft, id + ' theft unchanged');
  }
});

test('China: null live excerpt clears the flag, but the unchanged US mention keeps the score', () => {
  const before = terror(SECURITY, 'CN');
  assert.equal(before.caMention, true);
  assert.equal(before.score, 3);
  assert.equal(CANADA.countries.CN.excerpts.terrorism, null);

  const after = terror(refreshCanadaTerrorFlags(SECURITY, CANADA), 'CN');
  assert.equal(after.caMention, false);
  assert.equal(canadaSource(after).mentionsTerrorism, false);
  assert.equal(after.usMention, true, 'US mention is unchanged');
  assert.equal(after.bonus, 1, 'US mention alone still grants the +1 bonus');
  assert.equal(after.tier, before.tier);
  assert.equal(after.score, 3, 'score unchanged');
});

test('Bangkok and every Thailand field stay untouched', () => {
  const out = refreshCanadaTerrorFlags(SECURITY, CANADA);
  assert.deepEqual(out.countries.TH, SECURITY.countries.TH);
  assert.deepEqual(out.cities['TH:bangkok'], SECURITY.cities['TH:bangkok']);
  for (const key of Object.keys(SECURITY.cities).filter((k) => k.startsWith('TH:'))) {
    assert.deepEqual(out.cities[key], SECURITY.cities[key], key + ' unchanged');
  }
});

test('only the expected fields change', () => {
  const out = refreshCanadaTerrorFlags(SECURITY, CANADA);
  const changedCountries = Object.keys(SECURITY.countries).filter(
    (iso) => JSON.stringify(SECURITY.countries[iso]) !== JSON.stringify(out.countries[iso]));
  assert.deepEqual(changedCountries, ['SG', 'CN']);
  const changedCities = Object.keys(SECURITY.cities).filter(
    (key) => JSON.stringify(SECURITY.cities[key]) !== JSON.stringify(out.cities[key]));
  assert.deepEqual(changedCities.sort(), ['SG:changi', 'SG:jurong', 'SG:singapore']);
});

test('pure function leaves its inputs alone and running twice is idempotent', () => {
  const before = JSON.stringify(SECURITY);
  const once = refreshCanadaTerrorFlags(SECURITY, CANADA);
  const twice = refreshCanadaTerrorFlags(once, CANADA);
  assert.equal(JSON.stringify(SECURITY), before, 'input security not mutated');
  assert.equal(JSON.stringify(CANADA), JSON.stringify(read('data/canada-live.json')), 'input canada not mutated');
  assert.deepEqual(twice, once, 'second pass produces identical data');
});
