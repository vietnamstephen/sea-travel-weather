import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

// Pin both URLs in tests so no assertion depends on the default constant in js/risk.js.
const PLACEHOLDER_WORKER = 'https://shortlink.example.workers.dev';
const REAL_WORKER = 'https://yetu-shortlink.vietnamstephen.workers.dev';

// Load risk.js in a VM with a fully fake fetch — no network is ever used.
function loadRisk(fetchImpl) {
  const ctx = {
    window: {},
    fetch: fetchImpl,
    AbortController,
    setTimeout,
    clearTimeout
  };
  vm.runInNewContext(read('js/data.js'), ctx);
  vm.runInNewContext(read('js/risk.js'), ctx);
  return ctx.window.SEA_RISK;
}

function jsonRes(obj, ok = true) {
  return { ok, status: ok ? 200 : 400, json: async () => obj };
}

function fakeFetch({ workerPayload = null, geoName = 'Hoan Kiem Lake' } = {}) {
  const calls = [];
  const fn = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('worker-re.test/expand') || u.includes(REAL_WORKER)) {
      if (workerPayload === 'fail') throw new Error('worker offline');
      if (workerPayload === 'status400') return jsonRes({ error: 'bad' }, false);
      return jsonRes(workerPayload);
    }
    if (u.includes('geocoding-api.open-meteo.com')) {
      return jsonRes({ results: [{
        name: geoName, admin1: '', country: 'Vietnam', country_code: 'VN',
        latitude: 21.0285, longitude: 105.8542
      }] });
    }
    if (u.includes('photon.komoot.io')) return jsonRes({ features: [] });
    if (u.includes('nominatim.openstreetmap.org')) return jsonRes([]);
    throw new Error('unexpected fetch: ' + u);
  };
  fn.calls = calls;
  return fn;
}

function loadI18n(file) {
  const sandbox = { window: {} };
  vm.runInNewContext(read(file), sandbox, { filename: file });
  return sandbox.window.I18N;
}

// 1. Share text with a place name + short link, separated by a newline.
test('newline-separated share text geocodes only the place name', async () => {
  const ff = fakeFetch();
  const R = loadRisk(ff);
  const r = await R.resolveLocation('Hoan Kiem Lake\nhttps://maps.app.goo.gl/AbCdEf123', 'en', { workerUrl: PLACEHOLDER_WORKER });
  assert.equal(r.lat, 21.0285);
  assert.equal(r.lon, 105.8542);
  assert.equal(r.method, 'geocoder');
  assert.ok(ff.calls.some((u) => u.includes('name=Hoan%20Kiem%20Lake')), 'must geocode the place name only');
  assert.ok(!ff.calls.some((u) => u.includes('maps.app.goo.gl')), 'short link must not reach the geocoder');
  assert.ok(!ff.calls.some((u) => u.includes('shortlink.example.workers.dev')), 'placeholder worker must be skipped');
});

// 1b. Space-separated share text using the old goo.gl/maps short-link format.
test('space-separated share text (old goo.gl/maps form) drops the link', async () => {
  const ff = fakeFetch({ geoName: 'Marina Bay Sands' });
  const R = loadRisk(ff);
  const r = await R.resolveLocation('Marina Bay Sands https://goo.gl/maps/XYZ789', 'en', { workerUrl: PLACEHOLDER_WORKER });
  assert.equal(r.method, 'geocoder');
  assert.ok(ff.calls.some((u) => u.includes('name=Marina%20Bay%20Sands')));
  assert.ok(!ff.calls.some((u) => u.includes('goo.gl/maps')));
});

// 2. Only a short link, no place name, Worker disabled -> friendly error, no throw.
test('short link alone returns the shortlink error without throwing', async () => {
  const R = loadRisk(fakeFetch());
  const r = await R.resolveLocation('https://maps.app.goo.gl/OnlyLink123', 'en', { workerUrl: PLACEHOLDER_WORKER });
  assert.equal(r.error, 'shortlink');
});

// 3. Full Google Maps link with coordinates -> parsed locally, zero requests.
test('full Google Maps link is parsed locally without any fetch', async () => {
  const ff = fakeFetch();
  const R = loadRisk(ff);
  const r = await R.resolveLocation('https://www.google.com/maps/place/Marina+Bay+Sands/@1.2834,103.8607,17z', 'en');
  assert.equal(r.lat, 1.2834);
  assert.equal(r.lon, 103.8607);
  assert.equal(r.method, 'maps-at');
  assert.equal(ff.calls.length, 0, 'coordinate maps link must not hit the network');
});

// 4. Plain latitude,longitude -> parsed locally, zero requests.
test('latitude,longitude is parsed locally without any fetch', async () => {
  const ff = fakeFetch();
  const R = loadRisk(ff);
  const r = await R.resolveLocation('21.0285,105.8542', 'en');
  assert.equal(r.lat, 21.0285);
  assert.equal(r.lon, 105.8542);
  assert.equal(ff.calls.length, 0);
});

// Worker call: short link alone, Worker enabled -> use expanded coordinates.
test('Worker expands a short link and supplies coordinates', async () => {
  const ff = fakeFetch({
    workerPayload: {
      url: 'https://www.google.com/maps/place/Wat+Phra+Kaew/@13.7516,100.4926,17z',
      lat: 13.7516, lon: 100.4926, place: 'Wat Phra Kaew'
    }
  });
  const R = loadRisk(ff);
  const r = await R.resolveLocation('https://maps.app.goo.gl/AbCd', 'en', {
    workerUrl: 'https://worker-re.test/expand'
  });
  assert.equal(r.lat, 13.7516);
  assert.equal(r.lon, 100.4926);
  assert.equal(r.method, 'worker');
  assert.ok(ff.calls.some((u) =>
    u.includes('url=https%3A%2F%2Fmaps.app.goo.gl%2FAbCd')), 'short link passed to Worker as ?url=');
  assert.equal(ff.calls.filter((u) => u.includes('geocoding-api')).length, 0, 'coords need no geocoding');
});

// Real deployed Worker address + mock fetch: the front end calls the Worker
// (no network) and uses the expanded coordinates it returns.
test('real Worker URL is called and its expanded result is used', async () => {
  const ff = fakeFetch({
    workerPayload: {
      url: 'https://www.google.com/maps/place/Hoan+Kiem+Lake/@21.0285,105.8542,17z',
      lat: 21.0285, lon: 105.8542, place: 'Hoan Kiem Lake'
    }
  });
  const R = loadRisk(ff);
  const r = await R.resolveLocation('https://maps.app.goo.gl/RealLink123', 'en', {
    workerUrl: REAL_WORKER
  });
  assert.equal(r.method, 'worker');
  assert.equal(r.lat, 21.0285);
  assert.equal(r.lon, 105.8542);
  assert.ok(ff.calls.some((u) => u.startsWith(REAL_WORKER + '?url=')), 'real Worker URL must be called');
  assert.ok(ff.calls.some((u) =>
    u.includes('url=https%3A%2F%2Fmaps.app.goo.gl%2FRealLink123')), 'short link passed to Worker as ?url=');
  assert.equal(ff.calls.filter((u) => u.includes('geocoding-api')).length, 0, 'coords need no geocoding');
});

// Worker failure -> fall back to the place name that came with the share.
test('Worker failure falls back to the place name in the share text', async () => {
  const ff = fakeFetch({ workerPayload: 'fail' });
  const R = loadRisk(ff);
  const r = await R.resolveLocation('Hoan Kiem Lake\nhttps://maps.app.goo.gl/AbCd', 'en', {
    workerUrl: 'https://worker-re.test/expand'
  });
  assert.equal(r.method, 'geocoder');
  assert.ok(ff.calls.some((u) => u.includes('name=Hoan%20Kiem%20Lake')), 'fallback geocodes the place name');
});

test('short-link and hint copy are localized in all five languages', () => {
  const FULL = loadI18n('js/i18n.js');
  const ZH = loadI18n('js/i18n-zh.js');
  for (const lang of ['zh', 'en', 'vi', 'th', 'id']) {
    for (const key of ['trip.shortLink', 'trip.addrHint']) {
      const v = FULL.t(key, lang);
      assert.ok(typeof v === 'string' && v.trim(), `${key} missing in ${lang}`);
      assert.notEqual(v, key, `${key} untranslated in ${lang}`);
    }
  }
  assert.match(FULL.t('trip.shortLink', 'zh'), /短链接需先展开.*地名.*完整链接/);
  assert.match(FULL.t('trip.shortLink', 'en'), /place name/i);
  assert.equal(ZH.t('trip.shortLink', 'zh'), FULL.t('trip.shortLink', 'zh'));
  assert.equal(ZH.t('trip.addrHint', 'zh'), FULL.t('trip.addrHint', 'zh'));
});
