import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isShortLinkInput, isFinalMapsUrl, classifyUrl,
  isAllowedCorsOrigin, corsHeaders, parseMapLink, expandShortLink
} from '../src/index.js';

/* ---------- host validation (no open proxy) ---------- */
test('only maps.app.goo.gl and goo.gl/maps are accepted as input', () => {
  assert.equal(isShortLinkInput('https://maps.app.goo.gl/AbCdEf'), true);
  assert.equal(isShortLinkInput('http://maps.app.goo.gl/AbCdEf'), true);
  assert.equal(isShortLinkInput('https://goo.gl/maps/AbCdEf'), true);
  assert.equal(isShortLinkInput('https://goo.gl/MAPS/AbCdEf'), true);
  assert.equal(isShortLinkInput('https://goo.gl/other'), false);
  assert.equal(isShortLinkInput('https://example.com/x'), false);
  assert.equal(isShortLinkInput('https://maps.app.goo.gl.evil.test/x'), false);
  assert.equal(isShortLinkInput('https://evil.test/maps.app.goo.gl/x'), false);
  assert.equal(isShortLinkInput('not a url'), false);
});

test('redirect hops: short hosts continue, three Google hosts finish on /maps', () => {
  assert.deepEqual(classifyUrl('https://maps.app.goo.gl/X').type, 'short');
  assert.deepEqual(classifyUrl('https://goo.gl/maps/X').type, 'short');
  assert.equal(isFinalMapsUrl('https://www.google.com/maps/place/X'), true);
  assert.equal(isFinalMapsUrl('https://google.com/maps/place/X'), true);
  assert.equal(isFinalMapsUrl('https://maps.google.com/maps?cid=1'), true);
  assert.equal(isFinalMapsUrl('https://www.google.com/search?q=X'), false);
  assert.equal(isFinalMapsUrl('https://maps.google.com/'), false);
  assert.equal(isFinalMapsUrl('https://evil.test/maps/place/X'), false);
  assert.equal(classifyUrl('https://evil.test/maps/place/X'), null);
  assert.equal(classifyUrl('https://goo.gl/notmaps'), null);
});

/* ---------- coordinate / place parsing ---------- */
test('parseMapLink exits @lat,lon, !3d/!4d, !2d/!3d and query coords', () => {
  assert.deepEqual(parseMapLink('https://www.google.com/maps/place/X/@13.7516,100.4926,17z'),
    { lat: 13.7516, lon: 100.4926, place: 'X' });
  assert.equal(parseMapLink('https://maps.google.com/maps!3d21.0285!4d105.8542').lat, 21.0285);
  const q = parseMapLink('https://www.google.com/maps?q=1.2834,103.8607');
  assert.equal(q.lat, 1.2834);
  assert.equal(q.lon, 103.8607);
  // !2d is longitude and comes first.
  const d = parseMapLink('https://www.google.com/maps/place/X/!2d100.5!3d13.75');
  assert.equal(d.lat, 13.75);
  assert.equal(d.lon, 100.5);
});

test('parseMapLink decodes the place name and ignores coordinate-only names', () => {
  const p = parseMapLink('https://www.google.com/maps/place/Marina+Bay+Sands/@1.2834,103.8607');
  assert.equal(p.place, 'Marina Bay Sands');
  const withData = parseMapLink('https://www.google.com/maps/place/LOTTE+MART/data=!4m2!3m1!1s0x1:0x2?utm=x');
  assert.equal(withData.place, 'LOTTE MART');
  assert.equal(parseMapLink('https://www.google.com/maps/place/13.75,100.5').place, null);
});

/* ---------- CORS origin judgment ---------- */
test('CORS allows only the three hosts and localhost over http on any port', () => {
  for (const o of [
    'https://vietnamstephen.github.io',
    'https://raw.githack.com',
    'https://rawcdn.githack.com',
    'http://localhost:8787',
    'http://127.0.0.1:3000'
  ]) assert.equal(isAllowedCorsOrigin(o), true, o);
  for (const o of [
    'https://evil.test', 'http://example.com', 'https://localhost:8787',
    'http://127.0.0.1.evil.test', 'null', '', null
  ]) assert.equal(isAllowedCorsOrigin(o), false, String(o));
  assert.equal(corsHeaders('https://evil.test')['Access-Control-Allow-Origin'], undefined);
  assert.equal(corsHeaders('http://localhost:4321')['Access-Control-Allow-Origin'], 'http://localhost:4321');
});

/* ---------- redirect chain (pure, fake fetch) ---------- */
function redirectTo(location) {
  return { headers: { get: (k) => (k.toLowerCase() === 'location' ? location : null) } };
}

test('expandShortLink follows short -> short -> final Maps URL', async () => {
  const seen = [];
  const fake = async (u, init) => {
    seen.push([u, init.redirect]);
    if (u.includes('maps.app.goo.gl')) return redirectTo('https://goo.gl/maps/Second');
    return redirectTo('https://www.google.com/maps/place/Wat+Phra+Kaew/@13.7516,100.4926,17z');
  };
  const out = await expandShortLink('https://maps.app.goo.gl/First', fake);
  assert.equal(out.url, 'https://www.google.com/maps/place/Wat+Phra+Kaew/@13.7516,100.4926,17z');
  assert.equal(out.lat, 13.7516);
  assert.equal(out.lon, 100.4926);
  assert.equal(out.place, 'Wat Phra Kaew');
  assert.equal(seen.length, 2);
  assert.ok(seen.every((x) => x[1] === 'manual'));
});

test('expandShortLink rejects a redirect to a foreign host', async () => {
  const fake = async () => redirectTo('https://evil.test/steal');
  const out = await expandShortLink('https://maps.app.goo.gl/X', fake);
  assert.equal(out.error, 'blocked_host');
});

test('expandShortLink stops after five hops', async () => {
  const fake = async () => redirectTo('https://maps.app.goo.gl/loop');
  const out = await expandShortLink('https://maps.app.goo.gl/start', fake);
  assert.equal(out.error, 'too_many_redirects');
});

test('expandShortLink refuses a non-short-link input and a dead end', async () => {
  assert.equal((await expandShortLink('https://example.com/x', async () => {})).error, 'invalid_url');
  assert.equal((await expandShortLink('https://maps.app.goo.gl/X', async () => redirectTo(null))).error, 'no_redirect');
});

/* ---------- worker fetch handler (no network) ---------- */
test('worker fetch: 400 for a foreign host, 200 JSON for a short link', async () => {
  const worker = (await import('../src/index.js')).default;
  const bad = await worker.fetch(new Request('https://worker.test/?url=' + encodeURIComponent('https://example.com/x')));
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'invalid_url');
  assert.equal(bad.headers.get('Access-Control-Allow-Origin'), null);

  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => redirectTo('https://www.google.com/maps/place/Test/@1.2834,103.8607,17z');
  try {
    const ok = await worker.fetch(new Request('https://worker.test/?url=' +
      encodeURIComponent('https://maps.app.goo.gl/AbCd'), {
        headers: { Origin: 'https://vietnamstephen.github.io' }
      }));
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.lat, 1.2834);
    assert.equal(body.place, 'Test');
    assert.equal(ok.headers.get('Access-Control-Allow-Origin'), 'https://vietnamstephen.github.io');
  } finally {
    globalThis.fetch = realFetch;
  }
});
