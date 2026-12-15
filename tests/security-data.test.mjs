import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sec from '../scripts/update_security.mjs';
import { applyOverallFloorToSecurity } from '../scripts/apply_overall_floor.mjs';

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
  assert.equal(sec.scoreFromEvents(1, 12, sec.UNREST_BANDS), 2); // unrest correction is 0 or +1 only
  assert.equal(sec.scoreFromEvents(4, 99, sec.TERROR_BANDS), 5);
  assert.equal(sec.scoreFromEvents(null, 1, sec.TERROR_BANDS), 2);
});

test('terrorism heuristic: likelihood tiers, global boilerplate excluded, US/CA bonus capped at +1', () => {
  const secs = (text) => [{ heading: 'Terrorism', text }];
  assert.equal(sec.fcdoTerrorismTier(secs(''), 'Vietnam').tier, 1);
  assert.equal(sec.fcdoTerrorismTier(secs('Attacks in Vietnam are very likely.'), 'Vietnam').tier, 4);
  assert.equal(sec.fcdoTerrorismTier(secs('A terrorist attack in Thailand is likely.'), 'Thailand').tier, 3);
  assert.equal(sec.fcdoTerrorismTier(secs('A terrorist attack in Laos cannot be ruled out.'), 'Laos').tier, 2);
  assert.equal(sec.fcdoTerrorismTier(secs("A terrorist attack in Laos can't be ruled out."), 'Laos').tier, 2);
  assert.equal(sec.fcdoTerrorismTier(secs('A terrorist attack cannot be ruled out.'), 'Laos').tier, 1); // not country-specific
  // FCDO global boilerplate must not produce a country score on its own.
  const boiler = secs('There is a high threat of terrorist attack globally affecting UK interests and British nationals.');
  assert.equal(sec.fcdoTerrorismTier(boiler, 'Vietnam').tier, 1);
  // "high threat" / "high risk" are no longer scoring wording.
  assert.equal(sec.fcdoTerrorismTier(secs('There is a high threat of terrorist attack in Vietnam.'), 'Vietnam').tier, 1);
  assert.equal(sec.fcdoTerrorismTier(secs('There is a high risk of terrorist attack in Vietnam.'), 'Vietnam').tier, 1);
  assert.equal(sec.terrorismScore(secs('Attacks in Vietnam are likely.'), 'Vietnam', '', '').score, 3);
  assert.equal(sec.terrorismScore(secs('Attacks in Vietnam are likely.'), 'Vietnam', 'terrorism risk', 'extremism').score, 4);
  assert.equal(sec.terrorismScore(secs('Attacks in Vietnam are likely.'), 'Vietnam', 'terrorism', 'terrorism').bonus, 1);
  assert.equal(sec.terrorismScore(secs(''), 'Vietnam', 'terrorism', '').score, 2);
  assert.ok(DATA.meta.terrorismHeuristic && DATA.meta.terrorismHeuristic.version >= 1);
  assert.equal(DATA.meta.terrorismHeuristic.tiers.veryLikely, 4);
  assert.equal(DATA.meta.terrorismHeuristic.tiers.likely, 3);
  assert.equal(DATA.meta.terrorismHeuristic.tiers.cannotBeRuledOut, 2);
  assert.equal(DATA.meta.terrorismHeuristic.tiers.noSentence, 1);
});

test('country composite applies the overall floor on top of the official median', () => {
  assert.equal(sec.clampScore(9), 5);
  assert.equal(sec.clampScore(-2), 1);
  for (const c of Object.values(DATA.countries)) {
    const med = sec.combineScores(c.overall.sources);
    assert.equal(c.overall.baseScore, med.score, `${c.iso} baseScore vs official median`);
    const floor = sec.applyOverallFloor(c.overall.baseScore, {
      terrorism: c.indicators.terrorism.score,
      unrest: c.indicators.unrest.score,
      theft: c.indicators.theft.score
    });
    assert.equal(c.overall.score, floor.score, `${c.iso} floored composite`);
    assert.equal(c.overall.preFloorScore, floor.preFloorScore, `${c.iso} preFloorScore`);
    assert.equal(c.overall.floorApplied, floor.applied, `${c.iso} floorApplied`);
    assert.equal(c.overall.floorItem, floor.item, `${c.iso} floorItem`);
    assert.equal(c.overall.floorMax, floor.max, `${c.iso} floorMax`);
    assert.equal(c.overall.adjusted, undefined, `${c.iso} consistency uplift must be gone`);
    assert.equal(c.overall.maxSubscore, undefined, `${c.iso} consistency uplift must be gone`);
    // theft and unrest stay at the country base; never keyword-scored or cascaded.
    assert.equal(c.indicators.theft.score, c.overall.baseScore, `${c.iso} theft`);
    assert.equal(c.indicators.unrest.score, c.overall.baseScore, `${c.iso} unrest`);
  }
  assert.equal(DATA.countries.VN.overall.score, 1);
  assert.equal(DATA.countries.TH.overall.score, 3);
  assert.equal(DATA.countries.PH.overall.score, 4);
});

test('city composite applies the floor once on top of base + GDELT correction', () => {
  for (const city of Object.values(DATA.cities)) {
    const base = city.nationalBase;
    assert.ok(city.overall && city.overall.score >= 1 && city.overall.score <= 5);
    assert.ok([0, 1].includes(city.overall.gdeltCorrection), `${city.key} correction`);
    const floor = sec.applyOverallFloor(sec.clampScore(base + city.overall.gdeltCorrection),
      city.overall.components);
    assert.equal(city.overall.score, floor.score, `${city.key} floored composite`);
    assert.equal(city.overall.preFloorScore, floor.preFloorScore, `${city.key} preFloorScore`);
    assert.equal(city.overall.floorApplied, floor.applied, `${city.key} floorApplied`);
    assert.equal(city.overall.floorItem, floor.item, `${city.key} floorItem`);
    assert.equal(city.overall.floorMax, floor.max, `${city.key} floorMax`);
    assert.ok(city.overall.score >= base, `${city.key} never below national base`);
    assert.equal(city.theft.score, base, `${city.key} theft is country base`);
    assert.equal(city.theft.estimate, 'country');
    assert.ok(city.unrest.score >= base && city.unrest.score <= Math.min(5, base + 1), `${city.key} unrest`);
  }
});

test('city unrest sampling: threshold in meta, sampleInsufficient cities are not corrected', () => {
  assert.ok(DATA.meta.unrestSampling && DATA.meta.unrestSampling.minEvents >= 1);
  assert.equal(sec.UNREST_SAMPLE.correctionThreshold, 3);
  for (const city of Object.values(DATA.cities)) {
    if (city.sampleInsufficient) {
      assert.equal(city.unrest.correction, 0);
      assert.equal(city.unrest.score, city.unrest.nationalScore);
    }
    assert.equal(typeof city.sampleInsufficient, 'boolean');
  }
  assert.ok(Object.values(DATA.cities).some((c) => c.sampleInsufficient), 'sample should include sparse cities');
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

test('GDELT national counts, FIPS mapping and top-5 city distributions', () => {
  const nat = DATA.meta.gdelt.national;
  assert.ok(nat, 'meta.gdelt.national must exist');
  const expectedFips = { VN: 'VM', TH: 'TH', MY: 'MY', SG: 'SN', ID: 'ID', PH: 'RP', KH: 'CB', LA: 'LA', CN: 'CH' };
  assert.deepEqual(Object.keys(nat).sort(), Object.keys(expectedFips).sort());
  for (const [iso, fips] of Object.entries(expectedFips)) {
    assert.equal(nat[iso].fips, fips);
    assert.equal(nat[iso].iso, iso);
    assert.ok(Number.isFinite(nat[iso].events), `${iso} events count`);
    assert.ok(Array.isArray(nat[iso].topCities) && nat[iso].topCities.length <= 5);
    for (const c of nat[iso].topCities) assert.ok(c.name && Number.isFinite(c.total));
  }
  assert.ok(nat.CN.topCities.length > 0, 'China needs a city distribution');
  assert.ok(nat.KH.topCities.length > 0, 'Cambodia needs a city distribution');
  assert.ok(nat.LA.events === 0 && nat.LA.topCities.length === 0, 'Laos had no city-level events in the sample');
  assert.match(DATA.meta.gdelt.sampleNote, /4%/);
  assert.match(DATA.meta.gdelt.geoFilter, /3 or 4/);

  const sample = JSON.parse(readFileSync(resolve(homedir(), 'WorkBuddy/reports/YETU-RISK-01/gdelt-sample.json'), 'utf8'));
  assert.equal(sample.files.length, 359);
  assert.deepEqual(Object.keys(sample.national).sort(), Object.keys(expectedFips).sort());
  assert.match(sample.meta.sampleNote, /4%/);
  assert.equal(sample.meta.geoFilter, DATA.meta.gdelt.geoFilter);
});

test('partial marking survives aggregation and is present in the snapshot', () => {
  for (const c of Object.values(DATA.countries)) {
    assert.equal(typeof c.overall.partial, 'boolean');
    for (const k of ['terrorism', 'unrest', 'theft']) assert.equal(typeof c.indicators[k].partial, 'boolean');
  }
  for (const city of Object.values(DATA.cities)) assert.equal(typeof city.partial, 'boolean');
});

test('GDELT event parsing keeps SOURCEURL as sourceUrl on matched events', () => {
  const f = new Array(61).fill('');
  f[1] = '20261214120000';
  f[26] = '180'; // violence
  f[51] = '3'; // ActionGeo_Type city
  f[52] = 'Hanoi';
  f[53] = 'VM';
  f[56] = '21.03';
  f[57] = '105.85';
  f[60] = 'https://news.example/story'; // SOURCEURL = last field
  const ev = sec.parseEventLine(f.join('\t'));
  assert.equal(ev.category, 'violence');
  assert.equal(ev.sqlDate, '20261214120000');
  assert.equal(ev.sourceUrl, 'https://news.example/story');
});

test('buildNewsLinks splits sections, dedupes, caps at 3 and applies check results', () => {
  const ev = (category, stamp, url) => ({
    cityKey: 'VN:hanoi', category, stamp, sqlDate: stamp.slice(0, 8), sourceUrl: url
  });
  const links = sec.buildNewsLinks([
    ev('violence', '20261214T120000Z', 'https://news.example/a'),
    ev('violence', '20261213T120000Z', 'https://news.example/a'), // duplicate url
    ev('violence', '20261212T120000Z', 'https://news.example/b'),
    ev('violence', '20261211T120000Z', 'https://news.example/c'),
    ev('violence', '20261210T120000Z', 'https://news.example/d'), // 4th distinct -> dropped
    ev('protest', '20261214T090000Z', 'https://news.example/p'),
    ev('riot', '20261212T090000Z', 'https://news.example/r'),
    ev('violence', '20261214T120000Z', 'javascript:alert(1)') // non-http skipped
  ]);
  const pack = links['VN:hanoi'];
  assert.deepEqual(pack.terrorism.map((x) => x.url), [
    'https://news.example/a', 'https://news.example/b', 'https://news.example/c'
  ]);
  assert.deepEqual(pack.unrest.map((x) => x.url), [
    'https://news.example/p', 'https://news.example/r'
  ]);
  assert.equal(pack.terrorism[0].status, null);
  assert.equal(pack.terrorism[0].ok, true);
  sec.applyNewsLinkChecks(links, {
    'https://news.example/a': { status: 404, contentType: 'text/html' },
    'https://news.example/b': { status: 200, contentType: 'application/json' }
  });
  assert.equal(pack.terrorism[0].ok, false, 'non-200 means check failed');
  assert.equal(pack.terrorism[0].status, 404);
  assert.equal(pack.terrorism[1].ok, false, 'non-html means check failed');
  assert.equal(pack.terrorism[2].ok, true, 'unchecked link stays visible');
});

test('applyOverallFloor: Bangkok 3->4, no-trigger, cap at 5, and tie order', () => {
  // (a) Bangkok: pre 3, terrorism 5 -> 4.
  assert.deepEqual(sec.applyOverallFloor(3, { terrorism: 5, unrest: 2, theft: 2 }),
    { score: 4, applied: true, preFloorScore: 3, item: 'terrorism', max: 5 });
  // (b) Highest sub-score - 1 <= original composite: unchanged, not applied.
  assert.deepEqual(sec.applyOverallFloor(3, { terrorism: 4, unrest: 2, theft: 2 }),
    { score: 3, applied: false, preFloorScore: 3, item: 'terrorism', max: 4 });
  // (c) Cap at 5: max 5 with pre 5 stays 5; max 5 with pre 4 stays 4.
  assert.deepEqual(sec.applyOverallFloor(5, { terrorism: 5, unrest: 1, theft: 1 }),
    { score: 5, applied: false, preFloorScore: 5, item: 'terrorism', max: 5 });
  assert.deepEqual(sec.applyOverallFloor(4, { terrorism: 5, unrest: 1, theft: 1 }),
    { score: 4, applied: false, preFloorScore: 4, item: 'terrorism', max: 5 });
  // Ties keep the terrorism -> unrest -> theft order for the item name.
  assert.equal(sec.applyOverallFloor(1, { terrorism: 3, unrest: 3, theft: 3 }).item, 'terrorism');
  assert.equal(sec.applyOverallFloor(1, { unrest: 3, theft: 3 }).item, 'unrest');
});

test('applyOverallFloorToSecurity is idempotent and never cascades', () => {
  const sample = {
    countries: {
      TH: {
        overall: { baseScore: 2, score: 2 },
        indicators: { terrorism: { score: 4 }, unrest: { score: 2 }, theft: { score: 2 } }
      },
      VN: {
        overall: { baseScore: 1, score: 1 },
        indicators: { terrorism: { score: 2 }, unrest: { score: 1 }, theft: { score: 1 } }
      }
    },
    cities: {
      'TH:bangkok': {
        overall: { nationalBase: 2, gdeltCorrection: 1, score: 3, components: { terrorism: 5, unrest: 2, theft: 2 } }
      }
    }
  };
  const once = applyOverallFloorToSecurity(sample);
  assert.equal(once.countries.TH.overall.score, 3);
  assert.equal(once.countries.TH.overall.floorApplied, true);
  assert.equal(once.countries.TH.overall.preFloorScore, 2);
  assert.equal(once.countries.VN.overall.score, 1);
  assert.equal(once.countries.VN.overall.floorApplied, false);
  assert.equal(once.cities['TH:bangkok'].overall.nationalBase, 2, 'city base is not the raised country score');
  assert.equal(once.cities['TH:bangkok'].overall.preFloorScore, 3);
  assert.equal(once.cities['TH:bangkok'].overall.score, 4);
  assert.equal(once.countries.TH.indicators.unrest.score, 2, 'unrest subscore not cascaded');
  assert.equal(sample.countries.TH.overall.score, 2, 'input not mutated');
  assert.deepEqual(applyOverallFloorToSecurity(once), once, 'second pass is identical');
});

test('assemble applies the floor once per layer without cascading the country score into cities', () => {
  const national = {
    countries: {
      TH: {
        iso: 'TH', name: 'Thailand',
        overall: { sources: [{ id: 'fcdo', score: 2 }, { id: 'usState', score: 2 }, { id: 'canada', score: 2 }] },
        indicators: {
          terrorism: {
            score: 4, tier: 3, sentence: 'Terrorists are likely to attack in Thailand.',
            usMention: false, caMention: true, sources: []
          },
          unrest: { sources: [] }, theft: { sources: [] }
        }
      }
    },
    status: {}
  };
  const gdelt = {
    cities: {
      'TH:bangkok': {
        country: 'TH', siteId: 'th', id: 'bangkok', name: 'Bangkok', lat: 13.7, lon: 100.5,
        gdelt: { events: { protest: 0, riot: 0, violence: 3 }, matchedEvents: 10 }
      }
    },
    stats: {}
  };
  const snap = sec.assemble(national, gdelt, {}, []);
  assert.equal(snap.countries.TH.overall.baseScore, 2);
  assert.equal(snap.countries.TH.overall.score, 3, 'max(2, 4-1)');
  assert.equal(snap.countries.TH.overall.floorApplied, true);
  assert.equal(snap.countries.TH.indicators.unrest.score, 2, 'country unrest not cascaded');
  const city = snap.cities['TH:bangkok'];
  assert.equal(city.nationalBase, 2, 'city base comes from baseScore, not the raised overall.score');
  assert.equal(city.overall.preFloorScore, 3, '2 + one GDELT correction');
  assert.equal(city.overall.score, 4, 'max(3, 5-1)');
  assert.equal(city.overall.floorApplied, true);
});
