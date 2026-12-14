/* =============================================================================
 * YETU-RISK-01 · personal safety panels
 * -----------------------------------------------------------------------------
 * Reads the static data/security.json snapshot built by scripts/update_security.mjs
 * (manual run, not scheduled). Pure render helpers live between the markers
 * below so they can be unit-tested in Node without a browser. No changes to
 * js/risk.js: this module only appends panels after app.js has rendered.
 * =========================================================================== */
(function (root) {
  'use strict';

  /* security-ui:pure:start */
  var ISO_BY_SITE = { vn: 'VN', th: 'TH', my: 'MY', sg: 'SG', id: 'ID', ph: 'PH' };
  var KEYS = ['terrorism', 'unrest', 'theft'];
  var LOCALE = { zh: 'zh-CN', en: 'en-US', vi: 'vi-VN', th: 'th-TH', id: 'id-ID' };

  function fmtDate(iso, lang) {
    if (!iso) return '—';
    var raw = String(iso);
    // GDELT slot stamps are YYYYMMDDTHHMMSSZ rather than ISO 8601.
    var stamp = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(raw);
    if (stamp) raw = stamp[1] + '-' + stamp[2] + '-' + stamp[3] + 'T' + stamp[4] + ':' + stamp[5] + ':' + stamp[6] + 'Z';
    var d = new Date(raw);
    if (isNaN(d.getTime())) return String(iso);
    try {
      return new Intl.DateTimeFormat(LOCALE[lang] || 'en-US', {
        year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC'
      }).format(d);
    } catch (e) { return String(iso); }
  }
  function locName(country, lang) {
    var names = country && country.nameI18n;
    return (names && (names[lang] || names.en)) || (country && country.name) || '';
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function scoreOf(v) {
    var n = Number(v);
    return Number.isFinite(n) ? Math.max(1, Math.min(5, Math.round(n))) : 1;
  }
  function badge(score, t) {
    var s = scoreOf(score);
    return '<span class="sec-badge sec-lv' + s + '" aria-label="' + esc(t('security.level.' + s)) + '">' + s + '</span>' +
      '<span class="sec-level">' + esc(t('security.level.' + s)) + '</span>';
  }
  function flags(t, node, isCity) {
    var out = '';
    if (node && node.partial) out += '<span class="sec-flag partial">' + esc(t('security.partial')) + '</span>';
    if (isCity) {
      if (node && node.sampleInsufficient) out += '<span class="sec-flag insufficient">' + esc(t('security.sampleInsufficient')) + '</span>';
      out += '<span class="sec-flag">' + esc(t('security.countryEstimate')) + '</span>';
    }
    return out;
  }
  function scoreRows(parts, t) {
    var out = '<div class="sec-scores">';
    KEYS.forEach(function (key) {
      var note = '';
      if (key === 'terrorism') note = '<span class="sec-note heuristic">' + esc(t('security.terrorHeuristic')) + '</span>';
      if (key === 'theft') note = '<span class="sec-note estimate">' + esc(t('security.countryEstimate')) + '</span>';
      out += '<div class="sec-row"><span class="sec-name">' + esc(t('security.' + key)) + '</span>' +
        badge(parts[key], t) + '<span class="sec-num">/ 5</span>' + note + '</div>';
    });
    return out + '</div>';
  }
  function sourceLinks(data, country, t, lang) {
    var meta = data.meta || {};
    var sources = meta.sources || [];
    var byId = {};
    var overallSources = (country && country.overall && country.overall.sources) || [];
    var latest = null;
    overallSources.forEach(function (s) {
      byId[s.id] = s;
      if (s.fetchedAt && (!latest || s.fetchedAt > latest)) latest = s.fetchedAt;
    });
    var html = '<div class="sec-sources"><h3>' + esc(t('security.sources')) + '</h3><ul>';
    sources.forEach(function (s) {
      var src = byId[s.id] || {};
      var url = s.id === 'gdelt' ? 'https://data.gdeltproject.org/gdeltv2/' : (src.url || s.url);
      var updated = s.id === 'gdelt'
        ? ((meta.gdelt && meta.gdelt.utcEnd) || latest)
        : (src.sourceUpdatedAt || src.fetchedAt || latest);
      html += '<li><a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(t('security.' + s.id)) + '</a>' +
        ' · ' + esc(t('security.updated')) + ': ' + esc(fmtDate(updated, lang)) + '</li>';
    });
    html += '</ul><div class="sec-licenses"><h3>' + esc(t('security.licenses')) + '</h3><ul>';
    sources.forEach(function (s) {
      html += '<li>' + esc(t('security.lic.' + s.id)) + '</li>';
    });
    html += '</ul></div>';
    var nat = meta.gdelt && meta.gdelt.national && meta.gdelt.national[country.iso];
    if (nat) {
      html += '<div class="sec-stats"><span>' + esc(t('security.nationalEvents')) + ': ' + esc(nat.events) + '</span>' +
        '<span>' + esc(t('security.topCities')) + ': ' + esc((nat.topCities || []).map(function (c) {
          return String(c.name).split(',')[0] + ' (' + c.total + ')';
        }).join(' · ') || '—') + '</span></div>';
    }
    html += '<p class="sec-gdelt">' + esc(t('security.gdeltNote')) + '</p>' +
      '<p class="sec-disclaimer">' + esc(t('security.disclaimer')) + '</p></div>';
    return html;
  }
  function renderCountryPanel(data, iso, t, lang) {
    var country = data.countries && data.countries[iso];
    if (!country) return '';
    var parts = {
      terrorism: country.indicators.terrorism.score,
      unrest: country.indicators.unrest.score,
      theft: country.indicators.theft.score
    };
    return '<section class="section security-panel" data-security-country="' + esc(iso) + '">' +
      '<div class="section-head"><h2>' + esc(t('security.title')) + ' · ' + esc(locName(country, lang)) + '</h2>' +
      '<span class="sec-hint">' + esc(t('security.subtitle')) + '</span></div>' +
      '<div class="panel"><div class="sec-overall"><b>' + esc(t('security.overall')) + '</b>' +
      badge(country.overall.score, t) + flags(t, country, false) + '</div>' +
      scoreRows(parts, t) + sourceLinks(data, country, t, lang) + '</div></section>';
  }
  function renderCityPanel(data, key, t) {
    var city = data.cities && data.cities[key];
    if (!city) return '';
    var parts = { terrorism: city.terrorism.score, unrest: city.unrest.score, theft: city.theft.score };
    return '<div class="city-security" data-security-city="' + esc(key) + '">' +
      '<div class="sec-city-head">' + esc(t('security.citySafety')) + '</div>' +
      '<div class="sec-overall"><b>' + esc(t('security.overall')) + '</b>' +
      badge(city.overall.score, t) + flags(t, city, true) + '</div>' +
      scoreRows(parts, t) + '</div>';
  }
  /* security-ui:pure:end */

  var DATA = null;
  function lang() {
    return (root.SEA_APP && root.SEA_APP.lang) ||
      (document.documentElement && document.documentElement.getAttribute('lang')) || 'zh';
  }
  function tr(k) { return root.I18N ? root.I18N.t(k, lang()) : k; }

  function inject() {
    if (!DATA) return;
    var main = document.getElementById('main');
    if (!main || !document.body || document.body.getAttribute('data-page') !== 'country') return;
    var iso = ISO_BY_SITE[document.body.getAttribute('data-country')];
    if (!iso) return;
    // app.js rebuilds #main on language change; drop any panels from a prior pass.
    Array.prototype.forEach.call(main.querySelectorAll('[data-security-country],[data-security-city]'), function (n) { n.remove(); });
    var country = DATA.countries && DATA.countries[iso];
    if (country) {
      var box = document.createElement('div');
      box.innerHTML = renderCountryPanel(DATA, iso, tr, lang());
      if (box.firstChild) main.appendChild(box.firstChild);
    }
    Array.prototype.forEach.call(main.querySelectorAll('.city-row[data-city]'), function (row) {
      var key = iso + ':' + row.getAttribute('data-city');
      if (DATA.cities && DATA.cities[key]) row.insertAdjacentHTML('beforeend', renderCityPanel(DATA, key, tr));
    });
  }

  function load() {
    fetch('data/security.json', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d && d.meta && d.countries) { DATA = d; inject(); } })
      .catch(function () { /* leave panels absent if the snapshot is unavailable */ });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();
  if (root.addEventListener) root.addEventListener('sea:updated', function () { if (DATA) inject(); });

  root.SEA_SECURITY = {
    load: load, inject: inject,
    renderCountryPanel: renderCountryPanel, renderCityPanel: renderCityPanel,
    sourceLinks: sourceLinks, scoreRows: scoreRows, flags: flags, badge: badge,
    ISO_BY_SITE: ISO_BY_SITE, KEYS: KEYS
  };
})(window);
