import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  htmlToText, splitSentences, isTheftSentence, matchCities,
  extractFcdoSentences, extractCanadaSentences, extractLastUpdated, buildMentions
} from '../scripts/update_theft_mentions.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/security.json'), 'utf8'));

function fcdoFetch(body) {
  return { fcdo: { status: 200, json: { details: { parts: [{ slug: 'safety-and-security', body }] } } } };
}
function build(iso, fetched) {
  return buildMentions({ data: DATA, fetched: { [iso]: fetched }, generatedAt: '2026-12-15T00:00:00.000Z' });
}

test('htmlToText strips tags/scripts, decodes entities and normalises whitespace', () => {
  assert.equal(
    htmlToText('<p>Pickpocketing &amp; theft&nbsp; are &rsquo;common&rsquo;.</p>'),
    'Pickpocketing & theft are ’common’.'
  );
  assert.equal(
    htmlToText('<script>alert(1)</script><style>x{}</style><p>Bag snatching</p>'),
    'Bag snatching'
  );
});

test('splitSentences keeps every character of the source sentence', () => {
  const text = 'There are often reports of bag-snatching in Bali. Violent crime and theft are rare in Singapore.';
  const sentences = splitSentences(text);
  assert.deepEqual(sentences, [
    'There are often reports of bag-snatching in Bali.',
    'Violent crime and theft are rare in Singapore.'
  ]);
  for (const s of sentences) assert.ok(text.includes(s), 'split sentence must be a verbatim substring');
});

test('isTheftSentence drops rare, piracy and drug/spiking sentences', () => {
  assert.equal(isTheftSentence('There are often reports of bag-snatching in Bali.'), true);
  assert.equal(isTheftSentence('Violent crime and theft are rare in Singapore.'), false);
  assert.equal(isTheftSentence('There is a risk of piracy and theft aboard ships in the Strait of Malacca.'), false);
  assert.equal(isTheftSentence('Avoid spiked drinks; drug-facilitated theft has been reported.'), false);
});

test('matchCities uses case-sensitive whole-word aliases and skips SG cities', () => {
  assert.deepEqual(matchCities('There are often reports of bag-snatching in Bali.', DATA.cities),
    [{ key: 'ID:bali', matched: 'Bali' }]);
  assert.deepEqual(matchCities('Bag snatching is common in Ho Chi Minh City.', DATA.cities),
    [{ key: 'VN:hcm', matched: 'Ho Chi Minh City' }]);
  assert.deepEqual(matchCities('Theft is rare in Singapore.', DATA.cities), []);
  assert.deepEqual(matchCities('Pickpocketing in bali is common.', DATA.cities), [], 'aliases are case sensitive');
});

test('extractFcdoSentences records the h2/h3 id for each sentence', () => {
  const body = '<h2 id="crime">Crime</h2><p>There are often reports of bag-snatching in Bali.</p>' +
    '<h3 id="theft">Theft</h3><p>Petty crime occurs in tourist areas.</p>';
  const recs = extractFcdoSentences([{ slug: 'safety-and-security', body }]);
  assert.deepEqual(recs.map((r) => r.section), ['crime', 'theft']);
  assert.equal(recs[0].sentence, 'There are often reports of bag-snatching in Bali.');
  for (const r of recs) assert.ok(body.includes(r.sentence), 'sentence verbatim in FCDO body');
});

test('extractCanadaSentences reads the public page and finds Last updated', () => {
  const html = '<html><body><p>Purse snatching is common in Kuala Lumpur.</p>' +
    '<p>Last updated: March 3, 2026</p><script>x</script></body></html>';
  assert.deepEqual(extractCanadaSentences(html).map((r) => r.sentence), [
    'Purse snatching is common in Kuala Lumpur.',
    'Last updated: March 3, 2026'
  ]);
  assert.equal(extractLastUpdated(html), 'March 3, 2026');
});

test('buildMentions records a named city from FCDO with the section anchor', () => {
  const sentence = 'There are often reports of bag-snatching in Bali.';
  const body = '<h2 id="crime">Crime</h2><p>' + sentence + '</p>';
  const out = build('ID', fcdoFetch(body));
  const hits = out.cities['ID:bali'];
  assert.equal(out.schemaVersion, 1);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].source, 'fcdo');
  assert.equal(hits[0].matched, 'Bali');
  assert.equal(hits[0].section, 'crime');
  assert.equal(hits[0].sentence, sentence);
  assert.equal(hits[0].sourceUrl,
    'https://www.gov.uk/foreign-travel-advice/indonesia/safety-and-security#crime');
  assert.ok(body.includes(hits[0].sentence), 'emitted sentence verbatim in input');
  assert.equal(out.sourceStatus.ID.fcdo.status, 200);
});

test('buildMentions ignores the rare-in-Singapore sentence (not a city naming)', () => {
  const sentence = 'Violent crime and theft are rare in Singapore.';
  const out = build('SG', fcdoFetch('<h2 id="crime">Crime</h2><p>' + sentence + '</p>'));
  assert.equal(out.cities['SG:singapore'], undefined);
  assert.equal(out.countries.SG, undefined);
});

test('buildMentions names Bali from a multi-city sentence but not the country tip', () => {
  const sentence = 'Petty crime, such as pickpocketing and purse snatching, occurs throughout Indonesia, ' +
    'specifically in tourist areas, such as Bali and Lombok.';
  const out = build('ID', fcdoFetch('<h2 id="crime">Crime</h2><p>' + sentence + '</p>'));
  assert.ok(out.cities['ID:bali'], 'ID:bali must be named');
  assert.equal(out.cities['ID:bali'][0].matched, 'Bali');
  assert.equal(out.countries.ID, undefined, 'a city was named, so no country-level tip');
});

test('buildMentions stores one country-level pickpocket sentence per source', () => {
  const sentence = 'Pickpocketing is common in tourist areas throughout Thailand.';
  const body = '<h2 id="crime">Crime</h2><p>' + sentence + '</p>' +
    '<p>Purse snatching also occurs in markets.</p>';
  const out = build('TH', fcdoFetch(body));
  assert.equal(out.countries.TH.length, 1);
  assert.equal(out.countries.TH[0].sentence, sentence);
  assert.equal(out.countries.TH[0].source, 'fcdo');
});

test('buildMentions skips US 403 content and records the status code', () => {
  const out = build('ID', { usState: { status: 403 } });
  assert.equal(out.sourceStatus.ID.usState.status, 403);
  assert.match(out.sourceStatus.ID.usState.url, /travel\.state\.gov/);
  assert.equal(Object.keys(out.cities).length, 0);
  assert.equal(Object.keys(out.countries).length, 0);
});

test('buildMentions reads the Canada public page without inventing an anchor', () => {
  const html = '<div><p>Purse snatching is common in Kuala Lumpur.</p>' +
    '<p>Last updated: March 3, 2026.</p></div>';
  const out = build('MY', { canada: { status: 200, html, lastUpdated: extractLastUpdated(html) } });
  const hits = out.cities['MY:kl'];
  assert.equal(hits.length, 1);
  assert.equal(hits[0].source, 'canada');
  assert.equal(hits[0].section, null);
  assert.equal(hits[0].sourceUrl, 'https://travel.gc.ca/destinations/malaysia');
  assert.equal(out.sourceStatus.MY.canada.lastUpdated, 'March 3, 2026');
});

test('Canada: a Bali hit from a list is confined to that single list item', () => {
  const html = '<ul>' +
    '<li>Avoid showing signs of affluence and keep your personal belongings secure at all times.</li>' +
    '<li>Ensure that your belongings are secure, especially in Bali and other tourist areas.</li>' +
    '</ul>';
  const recs = extractCanadaSentences(html);
  const bali = recs.find((r) => r.sentence.includes('Bali'));
  assert.ok(bali, 'a Bali sentence must be emitted');
  assert.equal(
    bali.sentence,
    'Ensure that your belongings are secure, especially in Bali and other tourist areas.'
  );
  assert.ok(html.includes(bali.sentence), 'the sentence is verbatim in the page');
});

test('Canada: list items without terminal punctuation are separate sentences', () => {
  const html = '<ul><li>Keep valuables out of sight</li><li>Ensure bags are zipped</li>' +
    '<li>Avoid displays of wealth</li></ul>';
  assert.deepEqual(extractCanadaSentences(html).map((r) => r.sentence), [
    'Keep valuables out of sight',
    'Ensure bags are zipped',
    'Avoid displays of wealth'
  ]);
});

test('extractLastUpdated keeps only the timestamp through the timezone', () => {
  const html = '<div><p>Last updated: 19 October 2026 10:37 ET On this page Risk level ' +
    'Avoid showing signs of affluence</p></div>';
  assert.equal(extractLastUpdated(html), '19 October 2026 10:37 ET');
});

test('a sentence longer than 400 characters is dropped as naming evidence', () => {
  const longSentence = 'There are frequent reports of pickpocketing and bag snatching in Bali. ' +
    'x'.repeat(420);
  const body = '<h2 id="crime">Crime</h2><p>' + longSentence + '</p>';
  assert.equal(extractFcdoSentences([{ slug: 'safety-and-security', body }]).length, 0,
    'overlong sentence is not emitted');
  assert.equal(build('ID', fcdoFetch(body)).cities['ID:bali'], undefined,
    'overlong sentence must not name a city');
});

test('FCDO list items become individual sentences', () => {
  const body = '<h2 id="crime">Crime</h2><ul>' +
    '<li>Pickpocketing is common in tourist areas.</li>' +
    '<li>Bag snatching occurs in Bali.</li></ul>';
  const recs = extractFcdoSentences([{ slug: 'safety-and-security', body }]);
  assert.deepEqual(recs.map((r) => r.sentence), [
    'Pickpocketing is common in tourist areas.',
    'Bag snatching occurs in Bali.'
  ]);
  assert.deepEqual(recs.map((r) => r.section), ['crime', 'crime']);
});

test('every emitted sentence is a verbatim substring of an input original', () => {
  const named = 'There are often reports of bag-snatching in Bali.';
  const country = 'Pickpocketing is common in tourist areas throughout Thailand.';
  const fcdoBody = '<h2 id="crime">Crime</h2><p>' + named + '</p><p>' + country + '</p>';
  const canadaHtml = '<p>Purse snatching is common in Kuala Lumpur.</p>';
  const out = buildMentions({
    data: DATA,
    fetched: {
      ID: fcdoFetch(fcdoBody),
      MY: { canada: { status: 200, html: canadaHtml } }
    }
  });
  const originals = [fcdoBody, canadaHtml].join(' ');
  const sentences = [];
  for (const rows of Object.values(out.cities)) for (const r of rows) sentences.push(r.sentence);
  for (const rows of Object.values(out.countries)) for (const r of rows) sentences.push(r.sentence);
  assert.ok(sentences.length > 0, 'fixtures must produce at least one sentence');
  for (const s of sentences) assert.ok(originals.includes(s), 'not verbatim: ' + s);
});
