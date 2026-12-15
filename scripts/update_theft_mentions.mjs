/* YETU-LINK-01 · official "named-place" theft evidence generator (MANUAL RUN).
 *
 * Run on a Mac with internet:  node scripts/update_theft_mentions.mjs
 * Writes data/theft-mentions.json (generated locally, not committed by the
 * agent). No scheduling, no cron, no build hooks: only run on demand.
 *
 * Evidence must be findable verbatim on a human-facing official page:
 *   - FCDO  : API for content, but links point at the public safety page.
 *   - Canada: the public travel.gc.ca page (NOT the 2014 JSON detailUrl).
 *   - US    : travel.state.gov page; only its status is recorded, never RSS.
 *
 * Everything below main() is pure and exported for offline tests. Importing
 * this module never fetches anything (main is guarded by process.argv[1]). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/* ------------------------------- rule constants ------------------------------ */

const THEFT_WORDS = [
  'pickpock', 'snatch', 'theft', 'thief', 'thieves', 'robber', 'mugg', 'burglar', 'bag-snatch'
];
const EXCLUDE_WORDS = [
  'piracy', 'ships', 'vessel', 'at sea', 'strait', 'maritime',
  'sulu', 'celebes', 'malacca',
  'drug', 'drink', 'alcohol', 'spik', 'snack'
];
const NEGATIVE_WORDS = ['rare', 'low risk', 'safe'];
const PICKPOCKET_WORDS = ['pickpock', 'snatch'];

/* Extra aliases that cannot be derived from the city name alone. */
const FIXED_ALIASES = {
  'VN:hcm': ['Ho Chi Minh City', 'Ho Chi Minh', 'Saigon'],
  'TH:bangkok': ['Bangkok'],
  'MY:kl': ['Kuala Lumpur'],
  'MY:penang': ['Penang', 'George Town'],
  'MY:kotakinabalu': ['Kota Kinabalu', 'Sabah'],
  'MY:johor': ['Johor Bahru', 'Johor'],
  'ID:bali': ['Bali', 'Denpasar'],
  'ID:jakarta': ['Jakarta'],
  'ID:yogyakarta': ['Yogyakarta'],
  'PH:manila': ['Manila'],
  'PH:cebu': ['Cebu'],
  'PH:boracay': ['Boracay'],
  'PH:davao': ['Davao']
};

export const RULES = {
  theft: 'Sentence must contain one of: ' + THEFT_WORDS.join(', ') + '.',
  exclude: 'Drop piracy/sea, drugs/alcohol/spiking and "rare / low risk / safe" sentences: ' +
    EXCLUDE_WORDS.concat(NEGATIVE_WORDS).join(', ') + '.',
  city: 'Case-sensitive whole-word alias match. Aliases = city name split on / ( ) plus a fixed alias table. ' +
    'Singapore (SG:*) cities are excluded: naming Singapore is country-level, not city-level.',
  country: 'For each source, take the first pickpock/snatch sentence that names no city (max one).',
  sources: 'FCDO API content -> public /safety-and-security#<heading id>; ' +
    'Canada public travel.gc.ca page (not the 2014 JSON detailUrl); ' +
    'US travel.state.gov page status only (403 on automation, no RSS fallback).'
};

/* --------------------------------- pure helpers ------------------------------ */

/* A sentence longer than this is almost always several unpunctuated blocks
 * joined into one string, so it is never used as naming evidence. */
const MAX_SENTENCE_LENGTH = 400;

/* Sentinel for block-level boundaries. It is a control character that cannot
 * occur in real page text, so splitting on it never changes a sentence's
 * verbatim content (only whitespace is normalised). */
const BOUNDARY = '\u0001';
const BLOCK_TAG_RE = /<\/?(?:p|li|ul|ol|h[1-6]|div|section|tr|td|br|dt|dd|blockquote)\b[^>]*>/gi;

function stripNonContent(html) {
  return String(html == null ? '' : html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ');
}

function decodeAndNormalise(text) {
  return String(text)
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&rsquo;|&#8217;|&#x2019;/gi, '’')
    .replace(/&ldquo;|&#8220;|&#x201c;/gi, '“')
    .replace(/&rdquo;|&#8221;|&#x201d;/gi, '”')
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strip script/style/tags, decode common entities, normalise whitespace. */
export function htmlToText(html) {
  return decodeAndNormalise(stripNonContent(html).replace(/<[^>]+>/g, ' '));
}

/** Like htmlToText, but turns block-level boundaries into a sentinel so each
 * block becomes its own sentence unit even without sentence-ending punctuation. */
function htmlToBlockText(html) {
  return decodeAndNormalise(
    stripNonContent(html).replace(BLOCK_TAG_RE, BOUNDARY).replace(/<[^>]+>/g, ' ')
  );
}

/** Split on block boundaries and on sentence-ending punctuation (. ! ? followed
 * by whitespace). Characters are kept verbatim (only whitespace is normalised),
 * so every returned sentence is a substring of the input. */
export function splitSentences(text) {
  return String(text == null ? '' : text)
    .split(/\u0001+|(?<=[.!?])\s+(?=[A-Z0-9"“'])/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function hasAny(lower, words) {
  return words.some((w) => lower.indexOf(w) !== -1);
}

/** Deterministic theft sentence test: no model, no guessing. */
export function isTheftSentence(sentence) {
  const lower = String(sentence == null ? '' : sentence).toLowerCase();
  if (!hasAny(lower, THEFT_WORDS)) return false;
  if (hasAny(lower, EXCLUDE_WORDS)) return false;
  if (hasAny(lower, NEGATIVE_WORDS)) return false;
  return true;
}

function wholeWord(text, alias) {
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('\\b' + escaped + '\\b').test(text);
}

function aliasesFor(key, city) {
  const fromName = String((city && city.name) || '')
    .split(/[\/()]/).map((s) => s.trim()).filter(Boolean);
  const all = fromName.concat(FIXED_ALIASES[key] || []);
  return Array.from(new Set(all));
}

/** Case-sensitive whole-word city matching. Each city yields at most one hit,
 * recording the alias that matched. SG:* cities are skipped entirely. */
export function matchCities(sentence, cities) {
  const text = String(sentence == null ? '' : sentence);
  const out = [];
  for (const key of Object.keys(cities || {})) {
    if (/^SG:/.test(key)) continue; // island nation: Singapore is country-level
    for (const alias of aliasesFor(key, cities[key])) {
      if (wholeWord(text, alias)) {
        out.push({ key, matched: alias });
        break;
      }
    }
  }
  return out;
}

/** FCDO safety-and-security part -> [{ sentence, section }], section being the
 * id of the nearest preceding h2/h3 (null before the first heading). */
export function extractFcdoSentences(parts) {
  const out = [];
  const part = (parts || []).find((p) => p && p.slug === 'safety-and-security');
  if (!part || !part.body) return out;
  const body = String(part.body);
  // Consume the whole heading element so its visible title ("Crime") never
  // becomes the first word of a sentence from the following paragraph.
  const headingRe = /<h[23]\b[^>]*\bid=["']([^"']+)["'][^>]*>[\s\S]*?<\/h[23]\s*>/gi;
  const marks = [];
  let m;
  while ((m = headingRe.exec(body))) marks.push({ index: m.index, end: headingRe.lastIndex, id: m[1] });

  const segments = [];
  let prevEnd = 0;
  for (let i = 0; i < marks.length; i++) {
    const start = i === 0 ? 0 : marks[i - 1].end;
    const end = marks[i].index;
    if (end > start) segments.push({ html: body.slice(start, end), section: i === 0 ? null : marks[i - 1].id });
    prevEnd = marks[i].end;
  }
  if (marks.length) {
    if (prevEnd < body.length) segments.push({ html: body.slice(prevEnd), section: marks[marks.length - 1].id });
  } else {
    segments.push({ html: body, section: null });
  }

  for (const seg of segments) {
    for (const sentence of splitSentences(htmlToBlockText(seg.html))) {
      if (sentence.length > MAX_SENTENCE_LENGTH) continue;
      out.push({ sentence, section: seg.section });
    }
  }
  return out;
}

/** Canada public page -> [{ sentence }] (no invented anchors). */
export function extractCanadaSentences(html) {
  return splitSentences(htmlToBlockText(html))
    .filter((sentence) => sentence.length <= MAX_SENTENCE_LENGTH)
    .map((sentence) => ({ sentence }));
}

/** "Last updated: ..." text from the public Canada page, or null. */
export function extractLastUpdated(html) {
  const m = /Last updated:\s*(.+)/i.exec(htmlToText(html));
  if (!m) return null;
  const rest = m[1].trim();
  if (!rest) return null;
  // The page appends navigation text ("On this page ...") with no separator.
  // Keep only through a timezone abbreviation (ET/GMT/...) when one is present.
  const tz = /\b(?:ET|GMT|UTC|EST|EDT|CST|CDT|MST|MDT|PST|PDT|BST|CET|CEST|EET|EEST|JST|AEST|AEDT|NZST|NZDT|HKT|SGT|IST)\b/i.exec(rest);
  if (tz) return rest.slice(0, tz.index + tz[0].length).trim();
  const dot = rest.indexOf('.');
  if (dot !== -1) return rest.slice(0, dot).trim() || null;
  const nav = /\bOn this page\b/i.exec(rest);
  if (nav) return rest.slice(0, nav.index).trim() || null;
  return rest;
}

function countrySlug(data, iso) {
  const sources = (((data && data.countries && data.countries[iso]) || {}).overall || {}).sources || [];
  const src = sources.find((s) => s && s.id === 'fcdo' && s.url);
  if (!src) return '';
  const parts = String(src.url).split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

function numOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function addSentence(out, source, sourceUrl, section, sentence, iso, data, countryDone) {
  if (String(sentence == null ? '' : sentence).length > MAX_SENTENCE_LENGTH) return;
  if (!isTheftSentence(sentence)) return;
  const matches = matchCities(sentence, data.cities);
  for (const hit of matches) {
    const rows = out.cities[hit.key] || (out.cities[hit.key] = []);
    rows.push({
      source,
      sourceUrl,
      section: source === 'fcdo' ? (section || null) : null,
      matched: hit.matched,
      sentence
    });
  }
  if (!countryDone[source] && matches.length === 0 && hasAny(sentence.toLowerCase(), PICKPOCKET_WORDS)) {
    const rows = out.countries[iso] || (out.countries[iso] = []);
    rows.push({ source, sourceUrl, sentence });
    countryDone[source] = true;
  }
}

/**
 * Build the full output from already-fetched originals. No network here.
 *
 * inputs = {
 *   data,                 // parsed data/security.json
 *   generatedAt?,         // ISO timestamp (defaults to now)
 *   fetched: {
 *     [iso]: {
 *       fcdo:   { status, json },        // json = gov.uk API response object
 *       canada: { status, html, lastUpdated? },
 *       usState:{ status }
 *     }
 *   }
 * }
 */
export function buildMentions(inputs) {
  const data = (inputs && inputs.data) || {};
  const fetched = (inputs && inputs.fetched) || {};
  const out = {
    schemaVersion: 1,
    generatedAt: (inputs && inputs.generatedAt) || new Date().toISOString(),
    rules: RULES,
    sourceStatus: {},
    cities: {},
    countries: {}
  };

  for (const iso of Object.keys(data.countries || {})) {
    const slug = countrySlug(data, iso);
    const got = fetched[iso] || {};
    const fcdoBase = 'https://www.gov.uk/foreign-travel-advice/' + slug + '/safety-and-security';
    const canadaUrl = 'https://travel.gc.ca/destinations/' + slug;
    const usUrl = 'https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories/' +
      slug + '-travel-advisory.html';

    out.sourceStatus[iso] = {
      fcdo: { status: numOrNull(got.fcdo && got.fcdo.status), url: fcdoBase },
      canada: {
        status: numOrNull(got.canada && got.canada.status),
        url: canadaUrl,
        lastUpdated: got.canada ? (got.canada.lastUpdated || null) : null
      },
      usState: { status: numOrNull(got.usState && got.usState.status), url: usUrl }
    };

    const countryDone = { fcdo: false, canada: false };

    const fcdo = got.fcdo || {};
    if (Number(fcdo.status) === 200 && fcdo.json) {
      const details = fcdo.json.details || {};
      const parts = details.parts || fcdo.json.parts || [];
      for (const rec of extractFcdoSentences(parts)) {
        const section = rec.section || null;
        const sourceUrl = section ? fcdoBase + '#' + section : fcdoBase;
        addSentence(out, 'fcdo', sourceUrl, section, rec.sentence, iso, data, countryDone);
      }
    }

    const canada = got.canada || {};
    if (Number(canada.status) === 200 && canada.html) {
      for (const rec of extractCanadaSentences(canada.html)) {
        addSentence(out, 'canada', canadaUrl, null, rec.sentence, iso, data, countryDone);
      }
    }

    // US State: status only. A non-200 (currently 403) is skipped; no RSS and
    // no stale data are used. A 200 is recorded but yields no naming entries
    // because the cities schema only accepts fcdo/canada evidence.
  }

  return out;
}

/* ------------------------------------- main ---------------------------------- */

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow' });
  return { status: res.status, json: res.ok ? await res.json() : null };
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow' });
  return { status: res.status, html: res.ok ? await res.text() : null };
}

async function main() {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/security.json'), 'utf8'));
  const fetched = {};

  for (const iso of Object.keys(data.countries)) {
    const slug = countrySlug(data, iso);
    fetched[iso] = {};

    // FCDO API is only used to obtain content; links stay on the public page.
    const apiUrl = 'https://www.gov.uk/api/content/foreign-travel-advice/' + slug;
    try {
      fetched[iso].fcdo = await fetchJson(apiUrl);
    } catch (e) {
      fetched[iso].fcdo = { status: 0, json: null, error: String(e && e.message || e) };
    }

    const canadaUrl = 'https://travel.gc.ca/destinations/' + slug;
    try {
      const r = await fetchText(canadaUrl);
      fetched[iso].canada = {
        status: r.status,
        html: r.html,
        lastUpdated: r.html ? extractLastUpdated(r.html) : null
      };
    } catch (e) {
      fetched[iso].canada = { status: 0, html: null, lastUpdated: null };
    }

    const usUrl = 'https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories/' +
      slug + '-travel-advisory.html';
    try {
      const res = await fetch(usUrl, { headers: { 'user-agent': UA }, redirect: 'follow' });
      fetched[iso].usState = { status: res.status, url: res.url || usUrl };
      // Drain the body so the socket can be reused; the content is not trusted.
      await res.arrayBuffer().catch(() => {});
    } catch (e) {
      fetched[iso].usState = { status: 0, url: usUrl };
    }
  }

  const out = buildMentions({ data, fetched, generatedAt: new Date().toISOString() });
  const outPath = path.join(ROOT, 'data/theft-mentions.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log('Wrote ' + outPath + ': ' + Object.keys(out.cities).length +
    ' cities, ' + Object.keys(out.countries).length + ' countries');
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exitCode = 1; });
}
