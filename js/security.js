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
  var MINI_ICON = { terrorism: '🚨', unrest: '📣', theft: '👛' };
  var LICENCE_URL = {
    fcdo: 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
    canada: 'https://open.canada.ca/en/open-government-licence-canada',
    usState: 'https://www.state.gov/copyright-information/',
    gdelt: 'https://www.gdeltproject.org/about.html'
  };
  var FCDO_ANCHOR = { terrorism: 'terrorism', unrest: 'political-situation', theft: 'crime' };

  /* Human-facing web pages. The API/RSS addresses in data/security.json are
   * kept in the data only and are never rendered as hrefs. The slug is taken
   * from the FCDO source URL's last segment (vietnam, thailand, ...). */
  function countrySlug(data, iso) {
    var country = data && data.countries && data.countries[iso];
    var sources = (country && country.overall && country.overall.sources) || [];
    for (var i = 0; i < sources.length; i++) {
      if (sources[i].id === 'fcdo' && sources[i].url) {
        var parts = String(sources[i].url).split('/').filter(Boolean);
        return parts[parts.length - 1] || '';
      }
    }
    return '';
  }
  function sourceWebUrl(data, iso, id, section) {
    var slug = countrySlug(data, iso);
    if (id === 'fcdo') {
      var base = 'https://www.gov.uk/foreign-travel-advice/' + slug;
      if (section && FCDO_ANCHOR[section]) base += '/safety-and-security#' + FCDO_ANCHOR[section];
      return base;
    }
    if (id === 'usState') {
      return 'https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories/' + slug + '-travel-advisory.html';
    }
    if (id === 'canada') return 'https://travel.gc.ca/destinations/' + slug;
    if (id === 'gdelt') return 'https://www.gdeltproject.org/';
    return '';
  }
  function licenceWebUrl(id) { return LICENCE_URL[id] || ''; }

  function fmtDate(iso, lang) {
    if (!iso) return '—';
    var raw = String(iso);
    // GDELT slot stamps may be YYYYMMDDTHHMMSSZ or YYYYMMDDTHH:MM:SSZ.
    var stamp = /^(\d{4})(\d{2})(\d{2})T(\d{2}):?(\d{2}):?(\d{2})Z$/.exec(raw);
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
    if (isCity && node && node.sampleInsufficient) {
      out += '<span class="sec-flag insufficient">' + esc(t('security.sampleInsufficient')) + '</span>';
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
  function miniAria(key, score, t) {
    var s = scoreOf(score);
    return t('security.miniAria')
      .replace('{name}', t('security.' + key))
      .replace('{n}', s)
      .replace('{level}', t('security.level.' + s));
  }
  function cityListIcons(city, t) {
    if (!city) return '';
    var out = '<span class="sec-mini-icons" data-security-mini="1">';
    KEYS.forEach(function (key) {
      var s = scoreOf(city[key] && city[key].score);
      out += '<span class="sec-mini sec-lv' + s + '" role="img" aria-label="' + esc(miniAria(key, s, t)) + '">' +
        '<span class="sec-mini-ico" aria-hidden="true">' + MINI_ICON[key] + '</span>' +
        '<span class="sec-mini-num" aria-hidden="true">' + s + '</span></span>';
    });
    return out + '</span>';
  }
  function walletTag(city, t) {
    if (!city) return '';
    var theft = scoreOf(city.theft && city.theft.score);
    var tone = theft === 2 ? 'alert' : (theft >= 3 ? 'danger' : 'normal');
    return '<span class="sec-wallet sec-wallet-' + tone + '" data-security-wallet="1">' +
      esc(t('security.walletReminder')) + '<span class="sec-wallet-sep"> · </span>' +
      esc(t('security.countryEstimate')) + '</span>';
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
      var url = sourceWebUrl(data, country.iso, s.id);
      var updated = s.id === 'gdelt'
        ? ((meta.gdelt && meta.gdelt.utcEnd) || latest)
        : (src.sourceUpdatedAt || src.fetchedAt || latest);
      html += '<li><a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(t('security.' + s.id)) + '</a>' +
        ' · ' + esc(t('security.updated')) + ': ' + esc(fmtDate(updated, lang)) + '</li>';
    });
    html += '</ul><div class="sec-licenses"><h3>' + esc(t('security.licenses')) + '</h3><ul>';
    sources.forEach(function (s) {
      var text = esc(t('security.lic.' + s.id));
      var url = licenceWebUrl(s.id);
      html += '<li>' + (url
        ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + text + '</a>'
        : text) + '</li>';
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
    Array.prototype.forEach.call(main.querySelectorAll('[data-security-country],[data-security-city],[data-security-mini],[data-security-wallet]'), function (n) { n.remove(); });
    var country = DATA.countries && DATA.countries[iso];
    if (country) {
      var box = document.createElement('div');
      box.innerHTML = renderCountryPanel(DATA, iso, tr, lang());
      if (box.firstChild) main.appendChild(box.firstChild);
    }
    Array.prototype.forEach.call(main.querySelectorAll('.city-row[data-city]'), function (row) {
      var key = iso + ':' + row.getAttribute('data-city');
      var city = DATA.cities && DATA.cities[key];
      if (!city) return;
      var summary = row.querySelector('summary');
      if (summary) {
        var metrics = summary.querySelector('.city-metrics');
        var icons = cityListIcons(city, tr);
        if (metrics) metrics.insertAdjacentHTML('beforebegin', icons);
        else summary.insertAdjacentHTML('beforeend', icons);
        summary.insertAdjacentHTML('beforeend', walletTag(city, tr));
      }
      row.insertAdjacentHTML('beforeend', renderCityPanel(DATA, key, tr));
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
    cityListIcons: cityListIcons, walletTag: walletTag,
    countrySlug: countrySlug, sourceWebUrl: sourceWebUrl, licenceWebUrl: licenceWebUrl,
    ISO_BY_SITE: ISO_BY_SITE, KEYS: KEYS
  };
})(window);
