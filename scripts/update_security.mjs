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
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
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
    high: ['high threat', 'frequent', 'armed', 'widespread', 'large.scale', 'clashes'],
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
export const UNREST_BANDS = [[1, 0], [3, 1], [6, 2], [12, 3]];
export const TERROR_BANDS = [[1, 1], [3, 2], [6, 3]];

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

function parseEventLine(line) {
  const f = String(line || '').split('\t');
  if (f.length < 10) return null;
  const code = f[26];
  const category = cameoCategory(code);
  if (!category) return null;
  // ActionGeo_Lat/Long sit 5 and 4 columns before DATEADDED/SOURCEURL in both
  // the 58-column and the 61-column exports.
  const lat = Number(f[f.length - 5]);
  const lon = Number(f[f.length - 4]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { code, category, sqlDate: f[1] || '', lat, lon };
}

async function processGdeltFile(stamp, cities, opts) {
  const url = gdeltUrl(stamp);
  let res;
  try { res = await fetchBuffer(url, opts.fetchTimeoutMs); }
  catch (e) {
    if (e instanceof QuotaStopped) throw e;
    return { stamp, url, status: 0, bytes: 0, rows: 0, events: [], error: e.message };
  }
  if (res.status === 404) return { stamp, url, status: 404, bytes: 0, rows: 0, events: [] };
  if (!res.ok) return { stamp, url, status: res.status, bytes: res.buffer.length, rows: 0, events: [], error: `HTTP ${res.status}` };
  let text;
  try { text = unzipFirst(res.buffer).text; }
  catch (e) { return { stamp, url, status: res.status, bytes: res.buffer.length, rows: 0, events: [], error: 'unzip: ' + e.message }; }
  const lines = text.split(/\r?\n/).filter(Boolean);
  const events = [];
  for (const line of lines) {
    const ev = parseEventLine(line);
    if (!ev) continue;
    const m = matchCity(ev.lat, ev.lon, cities, opts.radiusKm);
    if (!m) continue;
    events.push({
      stamp, code: ev.code, category: ev.category, sqlDate: ev.sqlDate,
      cityKey: m.key, lat: ev.lat, lon: ev.lon, distanceKm: Number(m.distanceKm.toFixed(2))
    });
  }
  return { stamp, url, status: 200, bytes: res.buffer.length, rows: lines.length, events };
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

    const indicators = {};
    for (const key of ['terrorism', 'unrest', 'theft']) {
      const entries = [];
      if (fc.url) {
        const secs = fcdoSection(securityBody, FCDO_HEADING_RULES[key]);
        const text = excerptOf(secs);
        entries.push(indicatorSource('fcdo', text || `no ${key} section`, keywordScore(text, KEYWORD_RULES[key]), fc.url, fetchedAt,
          { section: secs.map((s) => s.heading), sourceUpdatedAt: fc.updatedAt || null }));
      }
      if (us) {
        entries.push(indicatorSource('usState', us.description, keywordScore(us.description, KEYWORD_RULES[key]), us.link || rssUrl, fetchedAt));
      }
      if (ca.detail) {
        const eng = (ca.detail.data && ca.detail.data.eng) || {};
        const text = stripHtml(`${eng.security || ''} ${eng.advisories || ''}`);
        entries.push(indicatorSource('canada', text, keywordScore(text, KEYWORD_RULES[key]), ca.detailUrl, fetchedAt));
      }
      indicators[key] = condense(entries);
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

async function buildGdelt(siteCountries, opts) {
  const started = new Date();
  const slots = gdeltSlots(started, opts);
  const cities = flattenCities(siteCountries);
  const files = await mapLimit(slots, opts.concurrency, (stamp) => processGdeltFile(stamp, cities, opts));
  const ended = new Date();

  const counts = new Map();
  const allEvents = [];
  for (const f of files) {
    for (const ev of f.events || []) {
      const bucket = counts.get(ev.cityKey) || { protest: 0, riot: 0, violence: 0, total: 0 };
      bucket[ev.category] += 1;
      bucket.total += 1;
      counts.set(ev.cityKey, bucket);
      allEvents.push(ev);
    }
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
      }
    };
  }

  const ok = files.filter((f) => f.status === 200);
  const notFound = files.filter((f) => f.status === 404);
  const failed = files.filter((f) => f.status !== 200 && f.status !== 404);
  const fileReport = files.map((f) => ({
    stamp: f.stamp, url: f.url, status: f.status, bytes: f.bytes || 0,
    rows: f.rows || 0, matched: (f.events || []).length, error: f.error || null
  }));
  const sample = {
    meta: {
      generatedAt: ended.toISOString(),
      method: `systematic sampling: ${opts.slotHours.join(',')} UTC each day over the trailing ${opts.windowDays} days`,
      slotHours: opts.slotHours,
      windowDays: opts.windowDays,
      radiusKm: opts.radiusKm,
      concurrency: opts.concurrency,
      utcStart: slots.length ? `${slots[slots.length - 1].slice(0, 8)}T${slots[slots.length - 1].slice(8, 10)}:00:00Z` : null,
      utcEnd: slots.length ? `${slots[0].slice(0, 8)}T${slots[0].slice(8, 10)}:00:00Z` : null,
      eventDateBasis: 'GDELT file slot timestamp (UTC); raw SQLDATE retained per matched event',
      note: 'Most recent 1-2 slots may 404 while GDELT publishes; those are counted, not retried.'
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
    files: fileReport,
    matchedEvents: allEvents.slice(0, 20000)
  };
  return {
    cities: citiesOut,
    sample,
    stats: {
      method: sample.meta.method,
      slotHours: opts.slotHours,
      windowDays: opts.windowDays,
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
      note: sample.meta.note
    }
  };
}

/* ----------------------------------------------------------------- assemble */

export function assemble(national, gdelt, opts, siteCountries) {
  const cities = {};
  for (const [key, c] of Object.entries(gdelt.cities)) {
    const nationalCountry = national.countries[c.country] || { overall: {}, indicators: {} };
    const base = nationalCountry.overall && nationalCountry.overall.score;
    const theft = nationalCountry.indicators && nationalCountry.indicators.theft;
    const unrest = nationalCountry.indicators && nationalCountry.indicators.unrest;
    const terrorism = nationalCountry.indicators && nationalCountry.indicators.terrorism;
    const e = c.gdelt.events;
    cities[key] = {
      key, country: c.country, siteId: c.siteId, id: c.id, name: c.name,
      lat: c.lat, lon: c.lon,
      nationalBase: base,
      unrest: {
        score: scoreFromEvents(unrest && unrest.score, e.protest + e.riot, UNREST_BANDS),
        nationalScore: unrest && unrest.score,
        bands: UNREST_BANDS,
        events: { protest: e.protest, riot: e.riot, total: e.protest + e.riot },
        source: 'gdelt'
      },
      terrorism: {
        score: scoreFromEvents(terrorism && terrorism.score, e.violence, TERROR_BANDS),
        nationalScore: terrorism && terrorism.score,
        bands: TERROR_BANDS,
        events: { violence: e.violence, total: e.violence },
        source: 'gdelt'
      },
      theft: {
        score: theft && theft.score,
        estimate: 'country',
        source: 'national'
      },
      matchedEvents: c.gdelt.matchedEvents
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
        keyword: KEYWORD_RULES,
        fcdoHeadings: FCDO_HEADING_RULES,
        mitigation: MITIGATION_PATTERNS,
        scoring: 'no keyword hit=1; hit=>=2; 3+ hits=+1; high modifier=+2 else medium=+1; rare/low wording=-2; clamped to 1-5',
        note: 'Deterministic keyword rules over the three official texts only; no model scoring.'
      },
      sources: SOURCES,
      coverage,
      nationalStatus: national.status,
      gdelt: gdelt.stats,
      cityScoring: {
        unrest: { bands: UNREST_BANDS, base: 'national unrest indicator', events: 'CAMEO 14* (incl. 145 riot)' },
        terrorism: { bands: TERROR_BANDS, base: 'national terrorism indicator', events: 'CAMEO 180/181/183' },
        theft: { score: 'national theft indicator', estimate: 'country', display: 'country-level estimate' },
        radiusKm: opts.radiusKm,
        note: 'City scores are adjustments to the national indicator, capped at 5.'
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
