#!/usr/bin/env node
/* =============================================================================
 * YETU-RISK-01 · safety/security static snapshot builder
 * -----------------------------------------------------------------------------
 * Manual, run-by-hand only. No third-party or paid dependencies (Node builtins
 * only). Not wired into update_data.py, daily-data.yml, or any scheduler.
 *
 * National layer  : three whitelisted official publishers only (see SOURCES).
 * City layer      : GDELT 2.0 event files, systematic sampling, CAMEO filter,
 *                   ActionGeo coordinate match against the site's own cities.
 * Output          : data/security.json (in repo)
 *                   ~/WorkBuddy/reports/YETU-RISK-01/gdelt-sample.json (out of repo)
 * =========================================================================== */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { inflateRawSync } from 'node:zlib';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '..');

/* ------------------------------------------------------------------ config */

export const SOURCES = [
  {
    id: 'fcdo',
    name: 'UK FCDO Content API',
    url: 'https://www.gov.uk/api/content/foreign-travel-advice/<slug>',
    license: 'Open Government Licence v3.0',
    attribution: 'Contains public sector information licensed under the Open Government Licence v3.0'
  },
  {
    id: 'usState',
    name: 'US Department of State travel advisories RSS',
    url: 'https://travel.state.gov/_res/rss/TAsTWs.xml',
    license: 'Public domain',
    attribution: 'US Department of State'
  },
  {
    id: 'canada',
    name: 'Canada travel advice open data',
    url: 'https://data.international.gc.ca/travel-voyage/index-updated.json',
    license: 'Open Government Licence - Canada 2.0',
    attribution: 'Government of Canada'
  },
  {
    id: 'gdelt',
    name: 'GDELT 2.0 event export',
    url: 'https://data.gdeltproject.org/gdeltv2/YYYYMMDDHHMMSS.export.CSV.zip',
    license: 'GDELT open data',
    attribution: 'GDELT Project'
  }
];

export const COUNTRIES = [
  { iso: 'VN', name: 'Vietnam',     fcdo: 'vietnam',     us: 'Vietnam',     siteId: 'vn' },
  { iso: 'TH', name: 'Thailand',    fcdo: 'thailand',    us: 'Thailand',    siteId: 'th' },
  { iso: 'MY', name: 'Malaysia',    fcdo: 'malaysia',    us: 'Malaysia',    siteId: 'my' },
  { iso: 'SG', name: 'Singapore',   fcdo: 'singapore',   us: 'Singapore',   siteId: 'sg' },
  { iso: 'ID', name: 'Indonesia',   fcdo: 'indonesia',   us: 'Indonesia',   siteId: 'id' },
  { iso: 'PH', name: 'Philippines', fcdo: 'philippines', us: 'Philippines', siteId: 'ph' },
  { iso: 'KH', name: 'Cambodia',    fcdo: 'cambodia',    us: 'Cambodia',    siteId: null },
  { iso: 'LA', name: 'Laos',        fcdo: 'laos',        us: 'Laos',        siteId: null },
  { iso: 'CN', name: 'China',       fcdo: 'china',       us: 'China',       siteId: null }
];

function envInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}
function envFloat(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function options(overrides = {}) {
  const slotHours = (process.env.SECURITY_SLOT_HOURS || '0,6,12,18')
    .split(',').map((s) => Number(s.trim())).filter((h) => Number.isInteger(h) && h >= 0 && h < 24);
  return {
    windowDays: envInt('SECURITY_WINDOW_DAYS', 90),
    slotHours: slotHours.length ? slotHours : [0, 6, 12, 18],
    radiusKm: envFloat('SECURITY_RADIUS_KM', 50),
    concurrency: envInt('SECURITY_GDELT_CONCURRENCY', 4),
    fileLimit: envInt('SECURITY_GDELT_LIMIT', 0),
    fetchTimeoutMs: envInt('SECURITY_FETCH_TIMEOUT_MS', 30000),
    dataOut: process.env.SECURITY_DATA_OUT || resolve(ROOT, 'data/security.json'),
    sampleOut: process.env.SECURITY_SAMPLE_OUT ||
      resolve(homedir(), 'WorkBuddy/reports/YETU-RISK-01/gdelt-sample.json'),
    // Manual-run reproducibility knobs (never scheduled):
    //   gdeltCache  - out-of-repo directory for the 359 sampled ZIP files
    //   reuseSample - reuse the exact stamp list from a previous gdelt-sample.json
    gdeltCache: process.env.SECURITY_GDELT_CACHE || null,
    reuseSample: process.env.SECURITY_GDELT_REUSE || null,
    ...overrides
  };
}

/* --------------------------------------------------------------- stop rules */

export class QuotaStopped extends Error {
  constructor(message) { super('QUOTA_STOP: ' + message); this.name = 'QuotaStopped'; }
}

const QUOTA_WORDS = /429|quota|insufficient[ -]?(?:credit|fund|balance)|payment required|billing|billed|rate limit/i;
function guardResponse(res) {
  if (res.status === 429 || res.status === 402) {
    throw new QuotaStopped(`HTTP ${res.status} from ${res.url}`);
  }
}
function guardBody(status, text, url) {
  if (!status || (status >= 200 && status < 300)) return;
  if (QUOTA_WORDS.test(String(text || '').slice(0, 500))) {
    throw new QuotaStopped(`quota/billing wording in HTTP ${status} response from ${url}`);
  }
}

async function fetchBuffer(url, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'YETU-RISK-01/security-snapshot-builder (manual run)' }
    });
    guardResponse({ status: res.status, url });
    const buffer = Buffer.from(await res.arrayBuffer());
    if (!res.ok) guardBody(res.status, buffer.toString('utf8', 0, Math.min(buffer.length, 2048)), url);
    return { status: res.status, ok: res.ok, buffer, url };
  } finally {
    clearTimeout(timer);
  }
}
async function fetchText(url, timeoutMs) {
  const r = await fetchBuffer(url, timeoutMs);
  return { ...r, text: r.buffer.toString('utf8') };
}
async function fetchJSON(url, timeoutMs) {
  const r = await fetchText(url, timeoutMs);
  if (!r.ok) return { ...r, json: null };
  try { return { ...r, json: JSON.parse(r.text) }; }
  catch (e) { return { ...r, json: null, parseError: e.message }; }
}

/* ------------------------------------------------------------ pure helpers */

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function stripHtml(html) {
  return String(html == null ? '' : html)
    .replace(/<!\[CDATA\[|\]\]>/g, ' ')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#0?39;/gi, "'")
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ').trim();
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* Strict wording bands: very likely=4, likely=3, cannot/can't be ruled out=2,
 * no such sentence=1. "high threat" / "high risk" are NOT scoring wording. */
export function terrorismTierFromText(text) {
  const low = String(text || '').toLowerCase();
  const p = TERRORISM_HEURISTIC.patterns;
  if (p.veryLikely.some((w) => low.includes(w))) return TERRORISM_HEURISTIC.tiers.veryLikely;
  if (p.cannotBeRuledOut.some((w) => low.includes(w))) return TERRORISM_HEURISTIC.tiers.cannotBeRuledOut;
  if (p.likely.some((w) => low.includes(w))) return TERRORISM_HEURISTIC.tiers.likely;
  return TERRORISM_HEURISTIC.tiers.noSentence;
}

/* Pick the single country-specific likelihood sentence from FCDO Terrorism
 * sections. FCDO's global boilerplate is dropped unless it names this country. */
export function fcdoTerrorismTier(sections, countryName) {
  const text = (sections || []).map((s) => (s && s.text) || '').join(' ');
  const sentences = text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  const nameRe = countryName ? new RegExp('\\b' + escapeRegExp(countryName) + '\\b', 'i') : null;
  const p = TERRORISM_HEURISTIC.patterns;
  let tier = TERRORISM_HEURISTIC.tiers.noSentence;
  let sentence = null;
  for (const raw of sentences) {
    const low = raw.toLowerCase();
    const isGlobal = p.globalNoise.some((w) => low.includes(w));
    // Only a sentence about THIS country counts; global boilerplate and
    // sentences about other countries are ignored.
    if (isGlobal || !nameRe || !nameRe.test(raw)) continue;
    const t = terrorismTierFromText(raw);
    if (t > tier) { tier = t; sentence = raw; }
  }
  return { tier, sentence };
}

/* National terrorism indicator: FCDO likelihood tier + at most +1 when the
 * US or Canada advisory explicitly mentions terrorism. */
export function terrorismScore(fcdoSections, countryName, usText, caText) {
  const { tier, sentence } = fcdoTerrorismTier(fcdoSections, countryName);
  const re = new RegExp(TERRORISM_HEURISTIC.patterns.usCanadaMention.join('|'), 'i');
  const usMention = re.test(String(usText || ''));
  const caMention = re.test(String(caText || ''));
  const bonus = (usMention || caMention) ? TERRORISM_HEURISTIC.bonus.usCanadaMentionMax : 0;
  return {
    score: Math.min(TERRORISM_HEURISTIC.bonus.cap, tier + bonus),
    tier, sentence, usMention, caMention, bonus
  };
}

/* FCDO has no numeric advisory level; alert_status is converted to 1-5. */
export const FCDO_STATUS_SCORE = {
  '': 1,
  avoid_all_but_essential_travel_to_parts: 2,
  avoid_all_travel_to_parts: 3,
  avoid_all_but_essential_travel: 4,
  avoid_all_travel: 5
};
export function fcdoLevel(alertStatus) {
  const key = Array.isArray(alertStatus) ? (alertStatus[0] || '') : (alertStatus || '');
  return { raw: key || 'no countrywide warning', score: FCDO_STATUS_SCORE[key] ?? 1 };
}

export const US_LEVEL_SCORE = { 1: 1, 2: 2, 3: 3, 4: 4 };
export function usLevel(title) {
  const m = /Level\s+([1-4])\b/i.exec(String(title || ''));
  const raw = m ? `Level ${m[1]}` : 'no level in RSS title';
  return { raw, score: m ? US_LEVEL_SCORE[Number(m[1])] ?? null : null };
}

export const CANADA_STATE_SCORE = { 0: 1, 1: 2, 2: 4, 3: 5, 4: 5 };
export function canadaLevel(state) {
  const n = Number(state);
  return { raw: String(state), score: Number.isFinite(n) ? CANADA_STATE_SCORE[n] ?? null : null };
}

/* Median across available publishers. One missing => ceil(mean of the two). */
export function combineScores(entries, expected = 3) {
  const list = Array.isArray(entries) ? entries : [];
  const valid = list.filter((e) => e && typeof e.score === 'number' && Number.isFinite(e.score));
  if (!valid.length) return { score: null, partial: true, used: 0, total: list.length };
  const s = valid.map((e) => e.score).sort((a, b) => a - b);
  const mid = s.length >> 1;
  const score = s.length % 2 === 1 ? s[mid] : Math.ceil((s[mid - 1] + s[mid]) / 2);
  return {
    score,
    partial: valid.length < expected || valid.length < list.length,
    used: valid.length,
    total: list.length
  };
}

/* Keyword rules: deterministic, no model scoring. Patterns are strings. */
export const KEYWORD_RULES = {
  terrorism: {
    patterns: ['terroris', 'extremis', 'militan', 'insurgen', 'bombing', 'kidnap', 'attack'],
    high: ['frequent', 'armed', 'widespread', 'large.scale', 'clashes'],
    medium: ['risk of', 'threat of', 'some areas', 'possible', 'occasionally']
  },
  unrest: {
    patterns: ['unrest', 'demonstrat', 'protest', 'riot', 'civil disorder', 'strike', 'clashes', 'political situation'],
    high: ['frequent', 'widespread', 'violent', 'large', 'armed', 'fighting', 'arrest', 'deadly'],
    medium: ['occur', 'can occur', 'some areas', 'periodic', 'tension', 'disruption']
  },
  theft: {
    patterns: ['theft', 'crime', 'robber', 'pickpocket', 'bag.snatch', 'snatch', 'burglar', 'steal'],
    high: ['common', 'frequent', 'widespread', 'armed robbery', 'violent', 'tourist areas', 'valuables'],
    medium: ['petty', 'can occur', 'risk', 'some areas', 'unattended']
  }
};
export const FCDO_HEADING_RULES = {
  terrorism: ['terroris'],
  unrest: ['civil unrest', 'political situation', 'demonstrat', 'protest', 'riot'],
  theft: ['crime', 'theft', 'belongings', 'pickpocket']
};

/* I-096: terrorism is NOT a whole-text keyword score. Use one likelihood
 * sentence from the country's own FCDO Terrorism section, then add at most
 * +1 if the US or Canada text explicitly mentions terrorism. */
export const TERRORISM_HEURISTIC = {
  version: 2,
  method: 'heuristic wording bands: one country-specific likelihood sentence in the FCDO Terrorism section',
  tiers: {
    veryLikely: 4,
    likely: 3,
    cannotBeRuledOut: 2,
    noSentence: 1
  },
  patterns: {
    veryLikely: ['very likely', 'highly likely', 'high likelihood', 'extremely likely'],
    likely: ['likely'],
    cannotBeRuledOut: ['cannot be ruled out', "can't be ruled out", 'cannot be excluded', "can't be excluded"],
    globalNoise: ['globally', 'worldwide', 'around the world', 'uk interests', 'british nationals'],
    usCanadaMention: ['terroris', 'extremis', 'militan', 'insurgen', 'bombing', 'kidnap']
  },
  bonus: { usCanadaMentionMax: 1, cap: 5 },
  note: 'Deterministic wording bands (not a model score, not whole-text keyword counting). "high threat" and "high risk" are not scoring wording.'
};

/* I-097: city unrest is a 0/+1 adjustment over the national score. A city
 * with fewer than minEvents matched sample events is flagged sampleInsufficient
 * and receives no adjustment. Thresholds are derived from the 359-file sample. */
export const UNREST_SAMPLE = {
  minEvents: 3,
  correctionThreshold: 3,
  note: 'Systematic sample of 359 GDELT files (~4% of the full feed). Cities with < 3 matched events are sampleInsufficient; >= 3 matched events adds +1 to the national unrest score.'
};

export const MITIGATION_PATTERNS = ['rare', 'relatively low', 'low risk', 'unlikely', 'not common', 'minimal', 'generally safe', 'very safe'];
function countHits(text, patterns) {
  let n = 0;
  for (const p of patterns || []) {
    try { n += (String(text).match(new RegExp(p, 'gi')) || []).length; } catch { /* bad rule skipped */ }
  }
  return n;
}
export function keywordScore(text, rules) {
  const t = String(text || '');
  const hits = countHits(t, rules.patterns);
  if (!hits) return 1;
  let score = 2;
  if (hits >= 3) score += 1;
  if (countHits(t, rules.high)) score += 2;
  else if (countHits(t, rules.medium)) score += 1;
  // Official text often says the risk is rare/low; ignore that would overstate it.
  if (countHits(t, MITIGATION_PATTERNS)) score -= 2;
  return Math.max(1, Math.min(5, score));
}

/* Extract <h2>/<h3> sections from an FCDO part body by heading keywords. */
export function fcdoSection(bodyHtml, headingPatterns) {
  const re = /<h([23])[^>]*>([\s\S]*?)<\/h\1>/gi;
  const heads = [];
  let m;
  while ((m = re.exec(String(bodyHtml || '')))) {
    heads.push({ start: m.index, end: re.lastIndex, level: Number(m[1]), title: stripHtml(m[2]) });
  }
  const test = new RegExp((headingPatterns || []).join('|'), 'i');
  const out = [];
  for (let i = 0; i < heads.length; i++) {
    const h = heads[i];
    if (!test.test(h.title)) continue;
    let end = String(bodyHtml).length;
    for (let j = i + 1; j < heads.length; j++) {
      if (heads[j].level <= h.level) { end = heads[j].start; break; }
    }
    out.push({ heading: h.title, text: stripHtml(String(bodyHtml).slice(h.end, end)) });
  }
  return out;
}

export function cameoCategory(code) {
  const c = String(code == null ? '' : code).trim();
  if (/^14/.test(c)) return c === '145' ? 'riot' : 'protest';
  if (c === '180' || c === '181' || c === '183') return 'violence';
  return null;
}

export function scoreFromEvents(base, count, bands) {
  const b = typeof base === 'number' && Number.isFinite(base) ? base : 1;
  let add = 0;
  for (const [min, value] of bands) if (Number(count) >= min) add = value;
  return Math.max(1, Math.min(5, b + add));
}
export const UNREST_BANDS = [[1, 0], [3, 1]];
export const TERROR_BANDS = [[1, 1], [3, 2], [6, 3]];

export function clampScore(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 1;
  return Math.max(1, Math.min(5, Math.round(v)));
}
export function scoreOr1(n) {
  return typeof n === 'number' && Number.isFinite(n) ? clampScore(n) : 1;
}

/* Overall floor (Stephen 12:51): the composite is max(original, highest
 * sub-score - 1), capped at 5. Ties pick the first of terrorism/unrest/theft.
 * Applied once at the very end for country and city composites separately;
 * sub-scores and national bases are never cascaded upwards. */
export const OVERALL_KEYS = ['terrorism', 'unrest', 'theft'];
export const OVERALL_FLOOR_RULE = 'overall = max(base, highest of terrorism/unrest/theft - 1), capped at 5';
export const CITY_OVERALL_FLOOR_RULE = 'city overall = max(national base + GDELT correction, highest component - 1), capped at 5';

export function applyOverallFloor(preScore, subscores) {
  const pre = clampScore(preScore);
  let item = OVERALL_KEYS[0], max = 0;
  for (const key of OVERALL_KEYS) {
    const value = scoreOr1(subscores && subscores[key]);
    if (value > max) { max = value; item = key; }
  }
  const floored = Math.min(5, max - 1);
  const score = Math.min(5, Math.max(pre, floored));
  return { score, applied: score > pre, preFloorScore: pre, item, max };
}

export function loadSiteCountries(root = ROOT) {
  const code = readFileSync(resolve(root, 'js/data.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(code, sandbox, { filename: 'js/data.js' });
  const data = sandbox.window && sandbox.window.SEA_DATA;
  if (!data || !Array.isArray(data.countries)) throw new Error('js/data.js: SEA_DATA.countries missing');
  return data.countries;
}

export function flattenCities(siteCountries) {
  const out = [];
  for (const c of siteCountries || []) {
    for (const city of c.cities || []) {
      out.push({
        key: `${c.iso}:${city.id}`, country: c.iso, siteId: c.id, id: city.id,
        name: (city.name && city.name.en) || city.id,
        lat: Number(city.lat), lon: Number(city.lon)
      });
    }
  }
  return out;
}

export function matchCity(lat, lon, cities, radiusKm = 50) {
  const la = Number(lat), lo = Number(lon), r = Number(radiusKm);
  if (!Number.isFinite(la) || !Number.isFinite(lo) || !Number.isFinite(r)) return null;
  let best = null;
  for (const c of cities || []) {
    if (!Number.isFinite(c.lat) || !Number.isFinite(c.lon)) continue;
    const d = haversineKm(la, lo, c.lat, c.lon);
    if (d <= r && (!best || d < best.distanceKm)) best = { key: c.key, city: c, distanceKm: d };
  }
  return best;
}

/* Minimal ZIP reader (inflates the first stored/deflated member). */
export function unzipFirst(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip: end of central directory not found');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (!count) throw new Error('zip: empty archive');
  if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip: bad central directory');
  const method = buf.readUInt16LE(p + 10);
  const compSize = buf.readUInt32LE(p + 20);
  const nameLen = buf.readUInt16LE(p + 28);
  const extraLen = buf.readUInt16LE(p + 30);
  const commentLen = buf.readUInt16LE(p + 32);
  const localOffset = buf.readUInt32LE(p + 42);
  const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
  void extraLen; void commentLen;
  if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('zip: bad local header');
  const ln = buf.readUInt16LE(localOffset + 26);
  const le = buf.readUInt16LE(localOffset + 28);
  const start = localOffset + 30 + ln + le;
  const comp = buf.subarray(start, start + compSize);
  const raw = method === 0 ? comp : method === 8 ? inflateRawSync(comp) : null;
  if (!raw) throw new Error('zip: unsupported compression method ' + method);
  return { name, text: raw.toString('utf8') };
}

/* GDELT slot list: fixed UTC hours over the trailing window, newest first. */
export function gdeltSlots(now = new Date(), opts = options()) {
  const end = new Date(now);
  const endDay = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  const slots = [];
  for (let d = 0; d < opts.windowDays; d++) {
    const day = endDay - d * 86400000;
    for (const h of opts.slotHours) {
      const stamp = new Date(day + h * 3600000);
      if (stamp.getTime() > end.getTime()) continue;
      const yyyy = String(stamp.getUTCFullYear());
      const mm = String(stamp.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(stamp.getUTCDate()).padStart(2, '0');
      const hh = String(stamp.getUTCHours()).padStart(2, '0');
      slots.push(`${yyyy}${mm}${dd}${hh}0000`);
    }
  }
  return opts.fileLimit ? slots.slice(0, opts.fileLimit) : slots;
}
export function gdeltUrl(stamp) {
  return `https://data.gdeltproject.org/gdeltv2/${stamp}.export.CSV.zip`;
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function parseEventLine(line) {
  const f = String(line || '').split('\t');
  if (f.length < 10) return null;
  const code = f[26];
  const category = cameoCategory(code);
  if (!category) return null;
  const n = f.length;
  // GDELT 2.0 export (61 columns). ActionGeo_* are counted back from the end:
  // Type=n-10, FullName=n-9, CountryCode=n-8, Lat=n-5, Long=n-4.
  // SOURCEURL is the last field on every line; keep it for news links.
  const geoType = Number(f[n - 10]);
  if (geoType !== 3 && geoType !== 4) return null; // exclude country(1)/state(2)/province(5) centroids
  const fullName = String(f[n - 9] || '').trim();
  const countryCode = String(f[n - 8] || '').trim();
  const lat = Number(f[n - 5]);
  const lon = Number(f[n - 4]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    code, category, sqlDate: f[1] || '', lat, lon, geoType, fullName, countryCode,
    sourceUrl: String(f[n - 1] || '').trim()
  };
}

async function processGdeltFile(stamp, cities, opts) {
  const url = gdeltUrl(stamp);
  const cacheFile = opts.gdeltCache ? resolve(opts.gdeltCache, `${stamp}.export.CSV.zip`) : null;
  let res = null;
  if (cacheFile && existsSync(cacheFile)) {
    res = { status: 200, ok: true, buffer: readFileSync(cacheFile), url };
  } else {
    try { res = await fetchBuffer(url, opts.fetchTimeoutMs); }
    catch (e) {
      if (e instanceof QuotaStopped) throw e;
      return { stamp, url, status: 0, bytes: 0, rows: 0, events: [], geoEvents: [], error: e.message };
    }
    if (res.status === 404) return { stamp, url, status: 404, bytes: 0, rows: 0, events: [], geoEvents: [] };
    if (!res.ok) return { stamp, url, status: res.status, bytes: res.buffer.length, rows: 0, events: [], geoEvents: [], error: `HTTP ${res.status}` };
    if (cacheFile) {
      try { mkdirSync(opts.gdeltCache, { recursive: true }); writeFileSync(cacheFile, res.buffer); }
      catch { /* cache is optional; keep processing from memory */ }
    }
  }
  let text;
  try { text = unzipFirst(res.buffer).text; }
  catch (e) { return { stamp, url, status: res.status, bytes: res.buffer.length, rows: 0, events: [], geoEvents: [], error: 'unzip: ' + e.message }; }
  const lines = text.split(/\r?\n/).filter(Boolean);
  const events = [];
  const geoEvents = []; // every category event with a city-level ActionGeo (for national counts)
  for (const line of lines) {
    const ev = parseEventLine(line);
    if (!ev) continue;
    geoEvents.push({ stamp, code: ev.code, category: ev.category, sqlDate: ev.sqlDate,
      geoType: ev.geoType, fullName: ev.fullName, countryCode: ev.countryCode,
      lat: ev.lat, lon: ev.lon, sourceUrl: ev.sourceUrl });
    const m = matchCity(ev.lat, ev.lon, cities, opts.radiusKm);
    if (!m) continue;
    events.push({
      stamp, code: ev.code, category: ev.category, sqlDate: ev.sqlDate, sourceUrl: ev.sourceUrl,
      cityKey: m.key, lat: ev.lat, lon: ev.lon, distanceKm: Number(m.distanceKm.toFixed(2))
    });
  }
  return { stamp, url, status: 200, bytes: res.buffer.length, rows: lines.length, events, geoEvents };
}

/* ------------------------------------------------------------ national build */

function sourceEntry(id, raw, score, url, fetchedAt, extra = {}) {
  return { id, raw, score, url, fetchedAt, ...extra };
}
function indicatorSource(id, excerpt, score, url, fetchedAt, extra = {}) {
  return { id, raw: String(excerpt || '').slice(0, 260), score, url, fetchedAt, ...extra };
}
function condense(entries) {
  const { score, partial, used, total } = combineScores(entries);
  return { score, partial, used, total, sources: entries };
}
function excerptOf(sections) {
  return sections.map((s) => `${s.heading}: ${s.text}`).join(' | ').slice(0, 260);
}

async function buildNational(opts) {
  const fetchedAt = new Date().toISOString();
  const status = { fcdo: {}, usState: {}, canada: {} };
  const rawFCDO = new Map(), rawUS = new Map(), rawCA = new Map();

  for (const c of COUNTRIES) {
    const url = `https://www.gov.uk/api/content/foreign-travel-advice/${c.fcdo}`;
    try {
      const r = await fetchJSON(url, opts.fetchTimeoutMs);
      if (!r.ok || !r.json || !r.json.details) throw new Error(r.parseError || `HTTP ${r.status}`);
      rawFCDO.set(c.iso, { json: r.json, url, updatedAt: r.json.public_updated_at || r.json.updated_at || null });
      status.fcdo[c.iso] = 'ok';
    } catch (e) {
      if (e instanceof QuotaStopped) throw e;
      rawFCDO.set(c.iso, { json: null, url, error: e.message });
      status.fcdo[c.iso] = 'failed';
    }
  }

  const rssUrl = 'https://travel.state.gov/_res/rss/TAsTWs.xml';
  let rss = '';
  try {
    const r = await fetchText(rssUrl, opts.fetchTimeoutMs);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    rss = r.text;
    status.usState.index = 'ok';
  } catch (e) {
    if (e instanceof QuotaStopped) throw e;
    status.usState.index = 'failed';
    rss = '';
  }
  const items = [...rss.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map((m) => {
    const block = m[1];
    const pick = (tag) => {
      const mm = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(block);
      return mm ? mm[1].trim() : '';
    };
    return { title: stripHtml(pick('title')), link: stripHtml(pick('link')), description: stripHtml(pick('description')) };
  });
  for (const c of COUNTRIES) {
    const found = items.find((it) => new RegExp(`^${c.us}\\b`, 'i').test(it.title));
    rawUS.set(c.iso, found || null);
    status.usState[c.iso] = found ? 'ok' : 'missing';
  }

  const indexUrl = 'https://data.international.gc.ca/travel-voyage/index-updated.json';
  let indexData = null;
  try {
    const r = await fetchJSON(indexUrl, opts.fetchTimeoutMs);
    if (!r.ok || !r.json || !r.json.data) throw new Error(r.parseError || `HTTP ${r.status}`);
    indexData = r.json.data;
    status.canada.index = 'ok';
  } catch (e) {
    if (e instanceof QuotaStopped) throw e;
    status.canada.index = 'failed';
  }
  for (const c of COUNTRIES) {
    const isoUrl = `https://data.international.gc.ca/travel-voyage/countries/cta-cap-${c.iso}.json`;
    let detail = null, detailError = null;
    try {
      const r = await fetchJSON(isoUrl, opts.fetchTimeoutMs);
      if (r.ok && r.json && r.json.data) detail = r.json;
      else detailError = r.parseError || `HTTP ${r.status}`;
    } catch (e) {
      if (e instanceof QuotaStopped) throw e;
      detailError = e.message;
    }
    rawCA.set(c.iso, { index: indexData ? indexData[c.iso] || null : null, detail, detailUrl: isoUrl, detailError });
    status.canada[c.iso] = detail ? 'ok' : 'failed';
  }

  const countries = {};
  for (const c of COUNTRIES) {
    const siteCount = loadSiteCountries().find((s) => s.iso === c.iso);
    const cityCount = siteCount ? (siteCount.cities || []).length : 0;
    const fc = rawFCDO.get(c.iso) || {};
    const us = rawUS.get(c.iso) || null;
    const ca = rawCA.get(c.iso) || {};
    const fcdoParts = fc.json && fc.json.details ? fc.json.details.parts || [] : [];
    const securityBody = (fcdoParts.find((p) => p.slug === 'safety-and-security') || {}).body || '';

    const overallEntries = [];
    if (fc.url) {
      const lv = fcdoLevel(fc.json ? fc.json.details.alert_status : null);
      overallEntries.push(sourceEntry('fcdo', lv.raw, lv.score, fc.url, fetchedAt, { sourceUpdatedAt: fc.updatedAt || null }));
    }
    if (us) {
      const lv = usLevel(us.title);
      overallEntries.push(sourceEntry('usState', lv.raw, lv.score, us.link || rssUrl, fetchedAt, { rssTitle: us.title }));
    }
    if (ca.detailUrl) {
      const state = ca.index ? ca.index['advisory-state'] : (ca.detail && ca.detail.data ? ca.detail.data['advisory-state'] : null);
      const lv = canadaLevel(state);
      overallEntries.push(sourceEntry('canada', lv.raw, lv.score, indexUrl, fetchedAt, {
        detailUrl: ca.detailUrl,
        detailRawLevel: ca.detail && ca.detail.data ? String(ca.detail.data['advisory-state']) : null
      }));
    }

    const fcdoTerrorSections = fcdoSection(securityBody, FCDO_HEADING_RULES.terrorism);
    const usText = us ? String(us.description || '') : '';
    const caEng = (ca.detail && ca.detail.data && ca.detail.data.eng) || {};
    const caText = ca.detail ? stripHtml(`${caEng.security || ''} ${caEng.advisories || ''}`) : '';
    const terror = terrorismScore(fcdoTerrorSections, c.name, usText, caText);

    const indicators = {};
    for (const key of ['terrorism', 'unrest', 'theft']) {
      const entries = [];
      if (fc.url) {
        const secs = key === 'terrorism' ? fcdoTerrorSections : fcdoSection(securityBody, FCDO_HEADING_RULES[key]);
        const text = excerptOf(secs);
        const score = key === 'terrorism' ? terror.tier : null; // theft/unrest use the country base, not keywords
        entries.push(indicatorSource(
          'fcdo',
          key === 'terrorism' ? (terror.sentence || text || 'no likelihood sentence') : (text || `no ${key} section`),
          score, fc.url, fetchedAt,
          { section: secs.map((s) => s.heading), sourceUpdatedAt: fc.updatedAt || null,
            ...(key === 'terrorism' ? { tier: terror.tier, heuristic: 'terrorismHeuristic' } : {}) }
        ));
      }
      if (us) {
        const score = null; // theft/unrest use the country base, not keywords
        entries.push(indicatorSource(
          'usState',
          key === 'terrorism' ? (terror.usMention ? usText : 'no explicit terrorism mention') : usText,
          score, us.link || rssUrl, fetchedAt,
          key === 'terrorism' ? { mentionsTerrorism: terror.usMention } : {}
        ));
      }
      if (ca.detail) {
        const score = null; // theft/unrest use the country base, not keywords
        entries.push(indicatorSource(
          'canada',
          key === 'terrorism' ? (terror.caMention ? caText : 'no explicit terrorism mention') : caText,
          score, ca.detailUrl, fetchedAt,
          key === 'terrorism' ? { mentionsTerrorism: terror.caMention } : {}
        ));
      }
      if (key === 'terrorism') {
        indicators[key] = {
          score: terror.score, partial: entries.length < 3, used: entries.length, total: 3,
          method: 'terrorismHeuristic', base: terror.tier, sentence: terror.sentence,
          bonus: terror.bonus, usMention: terror.usMention, caMention: terror.caMention,
          sources: entries
        };
      } else {
        indicators[key] = condense(entries);
      }
    }

    countries[c.iso] = {
      iso: c.iso,
      name: c.name,
      onSite: !!siteCount,
      siteId: c.siteId,
      cityCount,
      overall: condense(overallEntries),
      indicators
    };
  }
  return { countries, status };
}

/* -------------------------------------------------------------- GDELT build */

/* FIPS 10-4 codes used by GDELT ActionGeo_CountryCode (verified against the
 * 359-file sample): Vietnam VM, Philippines RP, Singapore SN (SG is Senegal),
 * Cambodia CB, Laos LA, China CH. siteId/iso mappings stay unchanged. */
export const FIPS_BY_ISO = {
  VN: 'VM', TH: 'TH', MY: 'MY', SG: 'SN', ID: 'ID', PH: 'RP', KH: 'CB', LA: 'LA', CN: 'CH'
};
export const ISO_BY_FIPS = Object.fromEntries(Object.entries(FIPS_BY_ISO).map(([iso, fips]) => [fips, iso]));

/* Per-city news links taken from GDELT SOURCEURL. The builder emits candidate
 * urls (status null, ok true); the link checker fills status/ok afterwards via
 * applyNewsLinkChecks. ok === false means the check failed (non-200 or
 * non-text/html) and the page hides the link. Sorted newest -> oldest, deduped
 * by url, at most `limit` per section. violence -> terrorism, protest/riot ->
 * unrest; theft has no news links. */
export function buildNewsLinks(events, limit = 3) {
  const cap = Number.isFinite(limit) && limit > 0 ? limit : 3;
  const perCity = new Map();
  for (const ev of events || []) {
    if (!ev || !ev.cityKey) continue;
    const url = String(ev.sourceUrl || '').trim();
    if (!/^https?:\/\//i.test(url)) continue;
    let part = null;
    if (ev.category === 'violence') part = 'terrorism';
    else if (ev.category === 'protest' || ev.category === 'riot') part = 'unrest';
    if (!part) continue;
    const bucket = perCity.get(ev.cityKey) || { terrorism: [], unrest: [] };
    bucket[part].push({ url, stamp: ev.stamp || '', sqlDate: ev.sqlDate || '' });
    perCity.set(ev.cityKey, bucket);
  }
  const out = {};
  for (const [cityKey, bucket] of perCity) {
    const pack = { terrorism: [], unrest: [] };
    for (const part of ['terrorism', 'unrest']) {
      const seen = new Set();
      bucket[part]
        .sort((a, b) => String(b.stamp).localeCompare(String(a.stamp)) ||
          String(b.sqlDate).localeCompare(String(a.sqlDate)) || a.url.localeCompare(b.url))
        .forEach((item) => {
          if (seen.has(item.url) || pack[part].length >= cap) return;
          seen.add(item.url);
          pack[part].push({
            url: item.url, stamp: item.stamp, sqlDate: item.sqlDate,
            status: null, ok: true
          });
        });
    }
    out[cityKey] = pack;
  }
  return out;
}

/* Apply link-check results to emitted news links. Pure: no network. The pass
 * gate is the same as scripts/check_links.mjs: final 200 AND text/html. */
export function applyNewsLinkChecks(newsLinks, results) {
  for (const pack of Object.values(newsLinks || {})) {
    for (const part of ['terrorism', 'unrest']) {
      for (const item of pack[part] || []) {
        const r = results && results[item.url];
        if (!r) continue;
        item.status = Number(r.status) || 0;
        item.ok = Number(r.status) === 200 && /text\/html/i.test(String(r.contentType || ''));
      }
    }
  }
  return newsLinks;
}

async function buildGdelt(siteCountries, opts) {
  const started = new Date();
  let reused = null;
  let slots;
  if (opts.reuseSample && existsSync(opts.reuseSample)) {
    reused = JSON.parse(readFileSync(opts.reuseSample, 'utf8'));
    slots = (reused.files || []).map((f) => f.stamp).filter(Boolean);
  }
  if (!slots || !slots.length) slots = gdeltSlots(started, opts);
  const slotHours = reused && Array.isArray(reused.meta && reused.meta.slotHours)
    ? reused.meta.slotHours : opts.slotHours;
  const windowDays = reused && reused.meta && reused.meta.windowDays
    ? reused.meta.windowDays : opts.windowDays;
  const cities = flattenCities(siteCountries);
  const files = await mapLimit(slots, opts.concurrency, (stamp) => processGdeltFile(stamp, cities, opts));
  const ended = new Date();

  const counts = new Map();
  const allEvents = [];
  const nationalCounts = new Map();
  for (const f of files) {
    for (const ev of f.events || []) {
      const bucket = counts.get(ev.cityKey) || { protest: 0, riot: 0, violence: 0, total: 0 };
      bucket[ev.category] += 1;
      bucket.total += 1;
      counts.set(ev.cityKey, bucket);
      allEvents.push(ev);
    }
    for (const ev of f.geoEvents || []) {
      const iso = ISO_BY_FIPS[ev.countryCode];
      if (!iso) continue;
      const rec = nationalCounts.get(iso) || { total: 0, cities: new Map() };
      rec.total += 1;
      const name = ev.fullName || '(unknown)';
      const c = rec.cities.get(name) || { protest: 0, riot: 0, violence: 0, total: 0 };
      c[ev.category] += 1;
      c.total += 1;
      rec.cities.set(name, c);
      nationalCounts.set(iso, rec);
    }
  }
  const newsLinks = buildNewsLinks(allEvents);

  const national = {};
  for (const c of COUNTRIES) {
    const rec = nationalCounts.get(c.iso) || { total: 0, cities: new Map() };
    const topCities = Array.from(rec.cities.entries())
      .sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]))
      .slice(0, 5)
      .map(([name, counts]) => ({ name, ...counts }));
    national[c.iso] = {
      iso: c.iso, name: c.name, fips: FIPS_BY_ISO[c.iso],
      events: rec.total, topCities
    };
  }

  const citiesOut = {};
  for (const c of cities) {
    const bucket = counts.get(c.key) || { protest: 0, riot: 0, violence: 0, total: 0 };
    const iso = c.country;
    // National indicator scores are filled in by assemble(); placeholders here.
    citiesOut[c.key] = {
      key: c.key, country: iso, siteId: c.siteId, id: c.id, name: c.name,
      lat: c.lat, lon: c.lon,
      gdelt: {
        events: bucket,
        matchedEvents: bucket.total
      },
      newsLinks: newsLinks[c.key] || { terrorism: [], unrest: [] }
    };
  }

  const ok = files.filter((f) => f.status === 200);
  const notFound = files.filter((f) => f.status === 404);
  const failed = files.filter((f) => f.status !== 200 && f.status !== 404);
  const fileReport = files.map((f) => ({
    stamp: f.stamp, url: f.url, status: f.status, bytes: f.bytes || 0,
    rows: f.rows || 0, matched: (f.events || []).length, error: f.error || null
  }));
  const sampleNote = '抽样约 4%，不是全量（systematic sample ~4% of GDELT files, not the full feed）';
  const sample = {
    meta: {
      generatedAt: ended.toISOString(),
      method: `systematic sampling: ${slotHours.join(',')} UTC each day over the trailing ${windowDays} days`,
      slotHours,
      windowDays,
      radiusKm: opts.radiusKm,
      concurrency: opts.concurrency,
      utcStart: slots.length ? `${slots[slots.length - 1].slice(0, 8)}T${slots[slots.length - 1].slice(8, 10)}:00:00Z` : null,
      utcEnd: slots.length ? `${slots[0].slice(0, 8)}T${slots[0].slice(8, 10)}:00:00Z` : null,
      eventDateBasis: 'GDELT file slot timestamp (UTC); raw SQLDATE retained per matched event',
      note: 'Most recent 1-2 slots may 404 while GDELT publishes; those are counted, not retried.',
      sampleNote,
      geoFilter: 'ActionGeo_Type 3 or 4 only (city-level); country(1) and state/province(2/5) centroids excluded',
      geoCountBasis: 'CAMEO 14*/145/180/181/183 events with city-level ActionGeo, grouped by ActionGeo_CountryCode (FIPS) and ActionGeo_FullName',
      reusedFrom: reused ? opts.reuseSample : null
    },
    summary: {
      filesPlanned: slots.length,
      filesOk: ok.length,
      files404: notFound.length,
      filesFailed: failed.length,
      rowsScanned: ok.reduce((n, f) => n + (f.rows || 0), 0),
      eventsMatched: allEvents.length,
      eventCap: 20000
    },
    national,
    files: fileReport,
    matchedEvents: allEvents.slice(0, 20000)
  };
  return {
    cities: citiesOut,
    national,
    sample,
    stats: {
      method: sample.meta.method,
      slotHours,
      windowDays,
      radiusKm: opts.radiusKm,
      filesPlanned: slots.length,
      filesOk: ok.length,
      files404: notFound.length,
      filesFailed: failed.length,
      rowsScanned: sample.summary.rowsScanned,
      eventsMatched: allEvents.length,
      utcStart: sample.meta.utcStart,
      utcEnd: sample.meta.utcEnd,
      eventDateBasis: sample.meta.eventDateBasis,
      note: sample.meta.note,
      sampleNote,
      geoFilter: sample.meta.geoFilter,
      national
    }
  };
}

/* ----------------------------------------------------------------- assemble */

export function assemble(national, gdelt, opts, siteCountries) {
  // Country composite = median of the three official publishers. No uplift.
  const nameByIso = new Map((siteCountries || []).map((s) => [s.iso, s.name]));
  for (const n of Object.values(national.countries)) {
    const localized = nameByIso.get(n.iso);
    if (localized) n.nameI18n = localized;
    const med = combineScores((n.overall && n.overall.sources) || []);
    const base = scoreOr1(med.score);
    if (n.overall) {
      Object.assign(n.overall, {
        score: med.score, baseScore: base,
        partial: med.partial, used: med.used, total: med.total,
        rule: 'median of available official publishers (one missing => ceil(mean of two), partial=true); no upward adjustment'
      });
      delete n.overall.adjusted;
      delete n.overall.maxSubscore;
    }
    const ind = n.indicators || {};
    // Theft/robbery and protests/unrest are country-base estimates, not keyword
    // scores. Terrorism uses the strict FCDO wording bands plus a capped bonus.
    for (const key of ['unrest', 'theft']) {
      const node = ind[key];
      if (!node) continue;
      node.score = base;
      node.base = base;
      node.method = 'countryBase';
      node.partial = med.partial;
      node.rule = key + ' = country base (median of official sources); no keyword scoring';
      for (const s of (node.sources || [])) s.score = null;
    }
    const tn = ind.terrorism;
    if (tn) {
      const tier = terrorismTierFromText(tn.sentence || '');
      const bonus = (tn.usMention || tn.caMention) ? TERRORISM_HEURISTIC.bonus.usCanadaMentionMax : 0;
      tn.base = tier;
      tn.tier = tier;
      tn.sentence = tn.sentence || null;
      tn.bonus = bonus;
      tn.score = Math.min(TERRORISM_HEURISTIC.bonus.cap, tier + bonus);
      tn.partial = Array.isArray(tn.sources) ? tn.sources.length < 3 : true;
      tn.method = 'terrorismHeuristic';
      tn.rule = 'FCDO wording tier (very likely 4 / likely 3 / cannot be ruled out 2 / none 1) + at most +1 when US or Canada mentions terrorism';
    }
    // Overall floor, applied once to the country composite only. The base
    // (official median) stays untouched and is never cascaded into sub-scores.
    const floor = applyOverallFloor(base, {
      terrorism: tn && tn.score,
      unrest: ind.unrest && ind.unrest.score,
      theft: ind.theft && ind.theft.score
    });
    if (n.overall) {
      n.overall.score = floor.score;
      n.overall.preFloorScore = floor.preFloorScore;
      n.overall.floorApplied = floor.applied;
      n.overall.floorItem = floor.item;
      n.overall.floorMax = floor.max;
      n.overall.rule = OVERALL_FLOOR_RULE;
    }
  }

  const cities = {};
  for (const [key, c] of Object.entries(gdelt.cities)) {
    const nc = national.countries[c.country] || { overall: {}, indicators: {} };
    const ind = nc.indicators || {};
    // The city base is the official median (baseScore), never the country's
    // already-floored overall.score, so the rule is never applied twice.
    const nationalBase = scoreOr1(nc.overall && nc.overall.baseScore);
    const natTerror = scoreOr1(ind.terrorism && ind.terrorism.score);
    const natUnrest = scoreOr1(ind.unrest && ind.unrest.score);
    const e = c.gdelt.events;
    const unrestEvents = (e.protest || 0) + (e.riot || 0);
    const sampleInsufficient = (c.gdelt.matchedEvents || 0) < UNREST_SAMPLE.minEvents;
    const cityUnrest = sampleInsufficient
      ? natUnrest
      : scoreFromEvents(natUnrest, unrestEvents, UNREST_BANDS);
    const cityTerror = scoreFromEvents(natTerror, e.violence || 0, TERROR_BANDS);
    const cityTheft = nationalBase;
    // One GDELT correction of 0 or +1, applied once to the city composite.
    const gdeltCorrection = (cityUnrest > natUnrest || cityTerror > natTerror) ? 1 : 0;
    const cityFloor = applyOverallFloor(clampScore(nationalBase + gdeltCorrection),
      { terrorism: cityTerror, unrest: cityUnrest, theft: cityTheft });
    const cityOverall = cityFloor.score;

    cities[key] = {
      key, country: c.country, siteId: c.siteId, id: c.id, name: c.name,
      lat: c.lat, lon: c.lon,
      nationalBase,
      unrest: {
        score: cityUnrest, nationalScore: natUnrest, bands: UNREST_BANDS,
        events: { protest: e.protest || 0, riot: e.riot || 0, total: unrestEvents },
        correction: sampleInsufficient ? 0 : cityUnrest - natUnrest,
        sampleInsufficient,
        source: sampleInsufficient ? 'national' : 'gdelt'
      },
      terrorism: {
        score: cityTerror, nationalScore: natTerror, bands: TERROR_BANDS,
        events: { violence: e.violence || 0, total: e.violence || 0 },
        source: 'gdelt'
      },
      theft: { score: cityTheft, nationalScore: nationalBase, estimate: 'country', source: 'national' },
      overall: {
        score: cityOverall,
        nationalBase, gdeltCorrection,
        components: { terrorism: cityTerror, unrest: cityUnrest, theft: cityTheft },
        rule: CITY_OVERALL_FLOOR_RULE,
        preFloorScore: cityFloor.preFloorScore,
        floorApplied: cityFloor.applied,
        floorItem: cityFloor.item,
        floorMax: cityFloor.max
      },
      sampleInsufficient,
      partial: !!(nc.overall && nc.overall.partial),
      matchedEvents: c.gdelt.matchedEvents,
      newsLinks: c.newsLinks || { terrorism: [], unrest: [] }
    };
  }

  const coverage = COUNTRIES.map((c) => {
    const n = national.countries[c.iso] || {};
    return {
      iso: c.iso, name: c.name, onSite: !!n.onSite, siteId: n.siteId,
      cityCount: n.cityCount || 0,
      sourcesOk: {
        fcdo: national.status && national.status.fcdo && national.status.fcdo[c.iso],
        usState: national.status && national.status.usState && national.status.usState[c.iso],
        canada: national.status && national.status.canada && national.status.canada[c.iso]
      }
    };
  });

  return {
    meta: {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      builder: 'scripts/update_security.mjs (manual run; not scheduled)',
      scaleMap: {
        fcdo: {
          statusToScore: FCDO_STATUS_SCORE,
          note: 'FCDO publishes no numeric level; alert_status is mapped 1-5 as above.'
        },
        usState: { levelToScore: US_LEVEL_SCORE, note: 'Parsed from RSS item title.' },
        canada: {
          advisoryStateToScore: CANADA_STATE_SCORE,
          note: 'Current level from index-updated.json; country detail JSON supplies text.'
        },
        aggregation: 'median of available publishers; when one is missing use ceil(mean of the two) and mark partial=true'
      },
      indicatorRules: {
        scoring: 'Country composite = median of the three official publishers (one missing => ceil(mean of two) + partial=true). Terrorism = FCDO wording tier (very likely 4 / likely 3 / cannot be ruled out 2 / no sentence 1) + at most +1 when the US or Canada explicitly mentions terrorism. Unrest and theft = country base, never keyword scored. City composite = country base + a single GDELT correction (0 or +1), clamped 1-5.',
        note: 'Deterministic rules over the official texts plus a sampled GDELT feed; no model scoring and no upward consistency adjustment.'
      },
      terrorismHeuristic: TERRORISM_HEURISTIC,
      unrestSampling: UNREST_SAMPLE,
      sources: SOURCES,
      coverage,
      nationalStatus: national.status,
      gdelt: gdelt.stats,
      cityScoring: {
        unrest: {
          bands: UNREST_BANDS, base: 'country base', events: 'CAMEO 14* (incl. 145 riot)',
          sampleInsufficient: '< ' + UNREST_SAMPLE.minEvents + ' matched sample events => no correction; sampleInsufficient=true',
          correctionThreshold: UNREST_SAMPLE.correctionThreshold
        },
        terrorism: { bands: TERROR_BANDS, base: 'national terrorism indicator', events: 'CAMEO 180/181/183' },
        theft: { score: 'country base', estimate: 'country', display: 'country-level estimate' },
        overall: { base: 'country base', correction: 'single 0 or +1 GDELT correction; no consistency uplift' },
        radiusKm: opts.radiusKm,
        note: 'City scores are country-base estimates plus at most one GDELT correction, capped at 5.'
      },
      note: 'Static snapshot for display only, not a live advisory. Always link to the official source.'
    },
    countries: national.countries,
    cities
  };
}

function writeJSON(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

export async function main(opts = options()) {
  const siteCountries = loadSiteCountries(ROOT);
  const national = await buildNational(opts);
  const gdelt = await buildGdelt(siteCountries, opts);
  const snapshot = assemble(national, gdelt, opts, siteCountries);
  writeJSON(opts.dataOut, snapshot);
  writeJSON(opts.sampleOut, gdelt.sample);
  return {
    dataOut: opts.dataOut,
    sampleOut: opts.sampleOut,
    countries: Object.keys(snapshot.countries).length,
    cities: Object.keys(snapshot.cities).length,
    gdelt: gdelt.stats
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((r) => {
    process.stdout.write(JSON.stringify(r, null, 2) + '\n');
  }).catch((e) => {
    process.stderr.write((e instanceof QuotaStopped ? '' : 'ERROR: ') + e.message + '\n');
    process.exitCode = 1;
  });
}
