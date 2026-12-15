/* =============================================================================
 * YETU-ADDR-01 · Google Maps short-link expander (Cloudflare Worker)
 * -----------------------------------------------------------------------------
 * GET ?url=<maps.app.goo.gl/... | goo.gl/maps...> returns JSON only.
 * Page content is never returned, user input is never logged, no bindings.
 * Every redirect hop is re-validated so this cannot become an open proxy.
 * =========================================================================== */

const MAX_HOPS = 5;
const SHORT_HOST = 'maps.app.goo.gl';
const GOO_HOST = 'goo.gl';
const FINAL_HOSTS = new Set(['google.com', 'www.google.com', 'maps.google.com']);
const CORS_ORIGINS = new Set([
  'https://vietnamstephen.github.io',
  'https://raw.githack.com',
  'https://rawcdn.githack.com'
]);

export function decodeText(s) {
  const raw = String(s == null ? '' : s).replace(/\+/g, ' ');
  try { return decodeURIComponent(raw); } catch (e) { return raw; }
}

function normalize(raw) {
  try { return new URL(String(raw)); } catch (e) { return null; }
}

/* Only these two short-link forms are accepted as input and as redirect hops. */
export function isShortLinkInput(raw) {
  const u = normalize(raw);
  if (!u) return false;
  const host = u.hostname.toLowerCase();
  if (host === SHORT_HOST) return u.pathname.length > 1;
  if (host === GOO_HOST) return u.pathname.toLowerCase().startsWith('/maps');
  return false;
}

/* A final destination must be a Google Maps path on one of three hosts. */
export function isFinalMapsUrl(raw) {
  const u = normalize(raw);
  if (!u) return false;
  return FINAL_HOSTS.has(u.hostname.toLowerCase()) &&
    u.pathname.toLowerCase().startsWith('/maps');
}

/* Classification for the input and for every redirect target. */
export function classifyUrl(raw) {
  const u = normalize(raw);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  if (host === SHORT_HOST) return { type: 'short', url: u };
  if (host === GOO_HOST && u.pathname.toLowerCase().startsWith('/maps')) return { type: 'short', url: u };
  if (FINAL_HOSTS.has(host) && u.pathname.toLowerCase().startsWith('/maps')) return { type: 'final', url: u };
  return null;
}

export function isAllowedCorsOrigin(origin) {
  if (typeof origin !== 'string' || !origin) return false;
  if (CORS_ORIGINS.has(origin)) return true;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:') return false;
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  } catch (e) { return false; }
}

export function corsHeaders(origin) {
  const headers = { Vary: 'Origin' };
  if (isAllowedCorsOrigin(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

/* Pull latitude/longitude and/or a place name out of a final Maps URL. */
export function parseMapLink(raw) {
  const u = decodeText(raw);
  const n = '([+-]?\\d+(?:\\.\\d+)?)';
  const patterns = [
    new RegExp('@' + n + '\\s*,\\s*' + n),
    new RegExp('!3d' + n + '!4d' + n),
    new RegExp('!2d' + n + '!3d' + n),
    new RegExp('[?&](?:q|center|ll|destination|query)=' + n + '[,\\s]+' + n)
  ];
  let lat = null, lon = null;
  for (let i = 0; i < patterns.length; i++) {
    const m = patterns[i].exec(u);
    if (!m) continue;
    let a = Number(m[1]), b = Number(m[2]);
    if (i === 2) { const t = a; a = b; b = t; } // !2d is longitude, !3d is latitude
    if (Math.abs(a) <= 90 && Math.abs(b) <= 180) { lat = a; lon = b; break; }
  }
  const placeMatch = /\/(?:place|search)\/([^?#]+)/i.exec(u) ||
    /[?&](?:q|query|destination)=([^&#]*)/i.exec(u);
  let place = null;
  if (placeMatch) {
    const p = decodeText(placeMatch[1])
      .replace(/\/data=.*$/, '')
      .replace(/\/@.*$/, '')
      .replace(/\/+$/, '')
      .trim();
    if (p && !/^[+-]?[\d.]+[,\s]+[+-]?[\d.]+$/.test(p)) place = p;
  }
  return { lat: lat, lon: lon, place: place };
}

/* Follow redirects by hand; re-check the host of every hop; JSON in, JSON out. */
export async function expandShortLink(raw, fetchFn) {
  let current = String(raw || '').trim();
  const first = classifyUrl(current);
  if (!first || first.type !== 'short') return { error: 'invalid_url' };

  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const cls = classifyUrl(current);
    if (!cls) return { error: 'blocked_host' };
    if (cls.type === 'final') return Object.assign({ url: current }, parseMapLink(current));
    if (hop === MAX_HOPS) return { error: 'too_many_redirects' };

    let response;
    try { response = await fetchFn(current, { method: 'GET', redirect: 'manual' }); }
    catch (e) { return { error: 'upstream' }; }
    if (!response || !response.headers || typeof response.headers.get !== 'function') {
      return { error: 'upstream' };
    }
    const location = response.headers.get('Location');
    if (!location) return { error: 'no_redirect' };

    let next;
    try { next = new URL(location, current).toString(); }
    catch (e) { return { error: 'bad_redirect' }; }
    if (!classifyUrl(next)) return { error: 'blocked_host' };
    current = next;
  }
  return { error: 'too_many_redirects' };
}

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), {
    status: status,
    headers: Object.assign({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }, headers || {})
  });
}

export default {
  async fetch(request) {
    const headers = corsHeaders(request.headers.get('Origin'));

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: Object.assign({}, headers, {
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Origin',
        'Access-Control-Max-Age': '86400'
      }) });
    }
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, headers);

    let u;
    try { u = new URL(request.url); }
    catch (e) { return json({ error: 'invalid_url' }, 400, headers); }
    const target = u.searchParams.get('url');
    if (!target) return json({ error: 'missing_url' }, 400, headers);
    const first = classifyUrl(target);
    if (!first || first.type !== 'short') return json({ error: 'invalid_url' }, 400, headers);

    const result = await expandShortLink(target, fetch);
    if (result.error) return json({ error: result.error }, 400, headers);
    return json(result, 200, headers);
  }
};
