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
  var LICENCE_URL = {
    fcdo: 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
    canada: 'https://open.canada.ca/en/open-government-licence-canada',
    usState: 'https://www.state.gov/copyright-information/',
    gdelt: 'https://www.gdeltproject.org/about.html'
  };
  // Terrorism and theft chapters have stable ids on every FCDO safety page.
  // The unrest chapter does not: its id is taken from the data's own section
  // title (e.g. "Protests and public demonstrations" -> protests-and-public-demonstrations).
  var FCDO_ANCHOR = { terrorism: 'terrorism', theft: 'crime' };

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
  // Lowercase, turn whitespace into hyphens, then drop punctuation.
  function slugify(text) {
    return String(text == null ? '' : text)
      .toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
  }
  // The unrest anchor comes from the first section title of the country's FCDO
  // unrest source; no section means no anchor at all.
  function unrestAnchor(data, iso) {
    var country = data && data.countries && data.countries[iso];
    var sources = (country && country.indicators && country.indicators.unrest && country.indicators.unrest.sources) || [];
    for (var i = 0; i < sources.length; i++) {
      if (sources[i].id !== 'fcdo') continue;
      var section = sources[i].section;
      if (section && section.length && section[0]) return slugify(section[0]);
      return '';
    }
    return '';
  }
  function fcdoAnchor(data, iso, section) {
    if (section === 'unrest') return unrestAnchor(data, iso);
    return (section && FCDO_ANCHOR[section]) || '';
  }
  function sourceWebUrl(data, iso, id, section) {
    var slug = countrySlug(data, iso);
    if (id === 'fcdo') {
      var base = 'https://www.gov.uk/foreign-travel-advice/' + slug;
      var anchor = fcdoAnchor(data, iso, section);
      if (anchor) base += '/safety-and-security#' + anchor;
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

  /* Government of Canada excerpts come from data/canada-live.json (display
   * only, scoring unchanged). A null excerpt or a missing snapshot means the
   * live page has no paragraph for this item; never fall back to the stale
   * 2014 raw text or to level codes such as "0"/"1". */
  function canadaExcerpt(canada, iso, section) {
    var c = canada && canada.countries && canada.countries[iso];
    var v = c && c.excerpts && c.excerpts[section];
    return (typeof v === 'string' && v.trim()) ? v : null;
  }
  function canadaLastUpdated(canada, iso) {
    var c = canada && canada.countries && canada.countries[iso];
    return (c && c.lastUpdated) || '';
  }
  /* GDELT news links live in data/security.json under each city's newsLinks.
   * ok === false means the link checker rejected it (non-200 or non-HTML);
   * such links are hidden. Only http(s) targets are ever rendered. */
  function newsLinkList(city, part, t, lang) {
    var lists = (city && city.newsLinks) || {};
    var items = (lists[part] || []).filter(function (n) {
      if (!n || n.ok === false) return false;
      return /^https?:\/\//i.test(String(n.url || ''));
    }).slice(0, 3);
    if (!items.length) return '';
    var html = '<div class="sec-news-links"><div class="sec-news-note">' +
      esc(t('security.newsReportsNote')) + '</div><ul>';
    items.forEach(function (n) {
      var domain = newsDomain(n.url);
      // The visible stamp is the UTC date only; the full UTC time moves into
      // the title so it stays available without stretching the link text.
      var full = n.stamp ? fmtNewsStamp(n.stamp) : '';
      var date = /^\d{4}-\d{2}-\d{2}/.test(full) ? full.slice(0, 10) : '';
      var tail = date
        ? '<span class="sec-news-stamp" title="' + esc(full) + '"> · ' + date + '</span>'
        : '';
      html += '<li><a href="' + esc(n.url) + '" target="_blank" rel="noopener noreferrer">' +
        esc(domain) + '</a>' + tail + '</li>';
    });
    return html + '</ul></div>';
  }

  /* GDELT news stamps are UTC instants, not localized dates. Render them in a
   * single fixed format on every language page: YYYY-MM-DD HH:MM UTC. Accepts
   * YYYYMMDDHHMMSS plus the T/colon variants. Unparseable input is shown as-is. */
  /* Registrable domain for a news link: strip a leading "www.", then keep the
   * last two labels, or the last three when a generic second-level label
   * (co/com/org/net/gov/edu/ac) sits before a two-letter country suffix.
   * Unparseable input falls back to the original text verbatim. */
  function newsDomain(url) {
    var raw = String(url == null ? '' : url);
    var host;
    try { host = new URL(raw).hostname; } catch (e) { return raw; }
    host = host.toLowerCase();
    if (host.slice(0, 4) === 'www.') host = host.slice(4);
    var labels = host.split('.').filter(Boolean);
    if (!labels.length) return raw;
    var n = labels.length;
    var generic = { co: 1, com: 1, org: 1, net: 1, gov: 1, edu: 1, ac: 1 };
    if (n >= 3 && generic[labels[n - 2]] && /^[a-z]{2}$/.test(labels[n - 1])) {
      return labels.slice(-3).join('.');
    }
    if (n >= 2) return labels.slice(-2).join('.');
    return labels[0];
  }

  function fmtNewsStamp(stamp) {
    var raw = String(stamp == null ? '' : stamp);
    // YYYYMMDDHHMMSS, or the same instant with T/colon separators and Z suffix.
    if (!/^\d{8}(?:\d{6}|[Tt]\d{2}:?\d{2}:?\d{2}[Zz]?)$/.test(raw)) return raw;
    var s = raw.replace(/[Tt:Zz]/g, '');
    var y = Number(s.slice(0, 4)), mo = Number(s.slice(4, 6)), d = Number(s.slice(6, 8));
    var hh = Number(s.slice(8, 10)), mm = Number(s.slice(10, 12));
    var dt = new Date(Date.UTC(y, mo - 1, d, hh, mm));
    if (isNaN(dt.getTime()) || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 ||
        dt.getUTCDate() !== d || dt.getUTCHours() !== hh || dt.getUTCMinutes() !== mm) return raw;
    return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8) + ' ' +
      s.slice(8, 10) + ':' + s.slice(10, 12) + ' UTC';
  }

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
  function scoreRows(parts, t, detailFor, tierFor) {
    var out = '<div class="sec-scores">';
    KEYS.forEach(function (key) {
      var tier = key === 'theft' && tierFor ? tierFor(key) : null;
      var note = '';
      if (key === 'terrorism') note = '<span class="sec-note heuristic">' + esc(t('security.terrorHeuristic')) + '</span>';
      if (key === 'theft' && (!tier || tier.estimate)) {
        note = '<span class="sec-note estimate">' + esc(t('security.countryEstimate')) + '</span>';
      }
      var tierText = tier
        ? '<span class="sec-tier sec-tier-' + tier.cls + '">' + esc(tier.label) + '</span>'
        : '';
      var summary = '<span class="sec-name">' + esc(t('security.' + key)) + '</span>' +
        badge(parts[key], t) + '<span class="sec-num">/ 5</span>' + tierText + note;
      var body = detailFor ? detailFor(key) : '';
      out += '<details class="sec-row" data-part="' + key + '"' + (body ? '' : ' data-sec-static="1"') + '>' +
        '<summary>' + summary + '<span class="sec-caret" aria-hidden="true">▾</span></summary>' +
        body + '</details>';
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
  /* Three theft tiers, using only committed fields. A city whose name appears
   * verbatim in an official advisory is "high"; every other city is a country
   * -level estimate driven by its theft.nationalScore (>=2 typical, 1 low).
   * If the theft snapshot failed to load, every city takes the estimate branch
   * and no city counts as named. */
  function namedMentions(theft, cityKey) {
    return (theft && theft.cities && theft.cities[cityKey]) || [];
  }
  function theftTier(cityKey, city, theft, t) {
    if (namedMentions(theft, cityKey).length) {
      return { id: 'high', cls: 'high', label: t('security.tierHigh'), estimate: false };
    }
    var ns = Number(city && city.theft && city.theft.nationalScore);
    if (ns >= 2) return { id: 'typical', cls: 'typical', label: t('security.tierTypical'), estimate: true };
    return { id: 'low', cls: 'low', label: t('security.tierLow'), estimate: true };
  }
  // Short city-list labels: terror/protest keep the 1-5 sec-lv colour, theft
  // adopts its tier colour. Each label is self-contained (never wraps itself).
  function shortLabel(key, score, tier, t) {
    if (key === 'theft') return t('security.shortTheft') + '·' + tier.label;
    return t(key === 'terrorism' ? 'security.shortTerror' : 'security.shortProtest') + ' ' + score;
  }
  function shortAria(key, score, tier, t) {
    if (key === 'theft') {
      return fill(t('security.miniTheftAria'), { name: t('security.theft'), tier: tier.label });
    }
    return miniAria(key, score, t);
  }
  function cityListIcons(city, t, theft, cityKey) {
    if (!city) return '';
    var out = '<span class="sec-mini-icons" data-security-mini="1">';
    KEYS.forEach(function (key) {
      var s = scoreOf(city[key] && city[key].score);
      var tier = key === 'theft' ? theftTier(cityKey, city, theft, t) : null;
      var cls = key === 'theft' ? 'sec-mini sec-theft-' + tier.cls : 'sec-mini sec-lv' + s;
      out += '<span class="' + cls + '" role="img" aria-label="' + esc(shortAria(key, s, tier, t)) + '">' +
        esc(shortLabel(key, s, tier, t)) + '</span>';
    });
    return out + '</span>';
  }
  // The "watch your wallet" tag is shown ONLY for officially named cities.
  // It is a <span> (no button/link inside <summary>); a delegated click handler
  // expands the city row and its theft details.
  function walletTag(cityKey, city, t, theft) {
    if (!city || !namedMentions(theft, cityKey).length) return '';
    var tier = theftTier(cityKey, city, theft, t);
    return '<span class="sec-wallet sec-wallet-' + tier.cls + '" data-security-wallet="1" tabindex="0" ' +
      'aria-label="' + esc(fill(t('security.walletAria'), { tier: tier.label })) + '">' +
      esc(t('security.walletReminder')) + '</span>';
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
  function num(v) { var n = Number(v); return Number.isFinite(n) ? n : 0; }
  function sourceUpdated(src, data, iso, lang) {
    var stamp = src.sourceUpdatedAt || src.fetchedAt;
    if (!stamp) {
      var c = data && data.countries && data.countries[iso];
      var list = (c && c.overall && c.overall.sources) || [];
      for (var i = 0; i < list.length; i++) {
        if (list[i].fetchedAt) { stamp = list[i].fetchedAt; break; }
      }
    }
    return fmtDate(stamp, lang);
  }
  function latestOverallUpdated(data, iso, lang) {
    var c = data && data.countries && data.countries[iso];
    var list = (c && c.overall && c.overall.sources) || [];
    var latest = null;
    list.forEach(function (s) {
      var u = s.sourceUpdatedAt || s.fetchedAt;
      if (u && (!latest || u > latest)) latest = u;
    });
    return fmtDate(latest, lang);
  }

  /* Three official publishers, each with a human-facing link, the original
   * text (FCDO kept in English as a quotation) and a localized update time. */
  function officialSourceList(data, iso, t, lang, opt) {
    opt = opt || {};
    var country = data && data.countries && data.countries[iso];
    var list = opt.indicator
      ? (((country && country.indicators[opt.indicator]) || {}).sources || [])
      : ((country && country.overall && country.overall.sources) || []);
    var canada = opt.canada || null;
    var wanted = { fcdo: 1, usState: 1, canada: 1 };
    var html = '<ul class="sec-source-detail">';
    list.forEach(function (s) {
      if (!wanted[s.id]) return;
      var name = esc(t('security.' + s.id));
      var url = sourceWebUrl(data, iso, s.id, opt.section);
      html += '<li>' + (url
        ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + name + '</a>'
        : name);
      if (s.score != null) {
        html += ' <span class="sec-detail-score">' + esc(t('security.level.' + scoreOf(s.score))) +
          ' (' + scoreOf(s.score) + ')</span>';
      }
      /* The US original sentence is intentionally never quoted. Canada uses
       * the live-page excerpt (or an explicit note), never the stale 2014 raw
       * text / level code. FCDO keeps its verbatim quotation. */
      if (s.id === 'usState') {
        // no verbatim quote
      } else if (s.id === 'canada') {
        if (opt.section && KEYS.indexOf(opt.section) !== -1) {
          var ex = canadaExcerpt(canada, iso, opt.section);
          if (ex) {
            html += ' <q class="sec-original">' + esc(ex) + '</q>';
            var updatedLive = canadaLastUpdated(canada, iso);
            if (updatedLive) html += ' <small class="sec-last-updated">' + esc(updatedLive) + '</small>';
          } else {
            html += ' <span class="sec-no-mention">' + esc(t('security.canadaNoMention')) + '</span>';
          }
        }
      } else if (s.raw) {
        html += ' <q class="sec-original">' + esc(s.raw) + '</q>';
      }
      html += ' · ' + esc(t('security.sourceUpdated')) + ': ' +
        esc(sourceUpdated(s, data, iso, lang)) + '</li>';
    });
    return html + '</ul>';
  }

  function detailBox(summaryHtml, body, cls) {
    return '<details class="' + esc(cls) + '">' +
      '<summary>' + summaryHtml + '<span class="sec-caret" aria-hidden="true">▾</span></summary>' +
      (body || '') + '</details>';
  }
  function fill(template, vars) {
    var out = String(template);
    Object.keys(vars || {}).forEach(function (k) {
      out = out.split('{' + k + '}').join(String(vars[k]));
    });
    return out;
  }
  function summaryLine(t, template, vars) {
    return '<p class="sec-summary">' + esc(fill(t('security.summaryPrefix') + t(template), vars)) + '</p>';
  }

  /* Verbatim official sentences that named this city. Links are the human-
   * facing web pages; the update time is taken only from sourceStatus, and is
   * omitted entirely when the source has no lastUpdated field. */
  function mentionEvidenceList(theft, cityKey, t) {
    var mentions = namedMentions(theft, cityKey);
    if (!mentions.length) return '';
    var iso = String(cityKey).split(':')[0];
    var status = (theft && theft.sourceStatus && theft.sourceStatus[iso]) || {};
    var html = '<ul class="sec-mentions-list">';
    mentions.forEach(function (m) {
      var name = esc(t('security.' + m.source));
      var link = m.sourceUrl
        ? '<a href="' + esc(m.sourceUrl) + '" target="_blank" rel="noopener">' + name + '</a>'
        : name;
      var src = status[m.source] || {};
      var updated = src.lastUpdated
        ? ' · ' + esc(t('security.sourceUpdated')) + ': ' + esc(src.lastUpdated) : '';
      html += '<li>' + link + ' <q class="sec-original">' + esc(m.sentence) + '</q>' + updated + '</li>';
    });
    return html + '</ul>';
  }

  /* "Main concern" is the highest of the three scores; ties keep the
   * terrorism -> protest -> theft order. Theft shows its tier name, not a
   * fabricated city-level number. */
  function mainConcern(city, t, theft, cityKey) {
    var candidates = [
      { key: 'terrorism', n: scoreOf(city.terrorism && city.terrorism.score) },
      { key: 'unrest', n: scoreOf(city.unrest && city.unrest.score) },
      { key: 'theft', n: scoreOf(city.theft && city.theft.score) }
    ];
    var best = candidates[0];
    for (var i = 1; i < candidates.length; i++) {
      if (candidates[i].n > best.n) best = candidates[i];
    }
    var item;
    if (best.key === 'theft') {
      item = fill(t('security.concernTheft'), { tier: theftTier(cityKey, city, theft, t).label });
    } else {
      var k = best.key === 'terrorism' ? 'security.concernTerror' : 'security.concernProtest';
      item = fill(t(k), { n: best.n });
    }
    return fill(t('security.mainConcern'), { item: item });
  }
  function mainConcernLine(city, t, theft, cityKey) {
    if (!city) return '';
    return '<div class="sec-main-concern" data-security-concern="1">' +
      esc(mainConcern(city, t, theft, cityKey)) + '</div>';
  }

  /* Country-page top notice (once, before the city list). Each source gets a
   * human-facing link plus its verbatim English sentence. */
  function renderCountryTheftNotice(theft, iso, t) {
    var rows = (theft && theft.countries && theft.countries[iso]) || [];
    if (!rows.length) return '';
    var html = '<div class="sec-country-theft-notice" data-security-theft-notice="1">' +
      '<div class="sec-theft-notice-title">' + esc(t('security.officialTheftNotice')) + '</div>' +
      '<ul class="sec-theft-notice-list">';
    rows.forEach(function (m) {
      var name = esc(t('security.' + m.source));
      var link = m.sourceUrl
        ? '<a href="' + esc(m.sourceUrl) + '" target="_blank" rel="noopener">' + name + '</a>'
        : name;
      html += '<li>' + link + ' <q class="sec-original">' + esc(m.sentence) + '</q></li>';
    });
    html += '</ul><p class="sec-theft-notice-tip">' + esc(t('security.officialTheftTip')) + '</p></div>';
    return html;
  }

  /* app.js owns the weather badge. We only prefix its localized text once,
   * marking the node with a data attribute so a re-render / sea:updated never
   * produces a doubled "Weather · Weather · " prefix. */
  function applyWeatherBadge(badge, t) {
    if (!badge || typeof badge.getAttribute !== 'function') return false;
    if (badge.getAttribute('data-security-weather')) return false;
    var nodes = badge.childNodes || [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.nodeType === 3 && String(n.nodeValue || '').trim()) {
        var level = String(n.nodeValue).trim();
        n.nodeValue = t('security.weatherPrefix') + level;
        badge.setAttribute('data-security-weather', '1');
        badge.setAttribute('aria-label', fill(t('security.weatherAria'), { level: level }));
        return true;
      }
    }
    return false;
  }

  /* Shown only when the floor rule actually raised the composite. {item} is
   * translated with the existing security.<name> keys. */
  function floorNote(o, t, to) {
    if (!o || !o.floorApplied) return '';
    return '<p class="sec-floor-note">' + esc(fill(t('security.floorNote'), {
      item: t('security.' + o.floorItem), max: num(o.floorMax), to: to
    })) + '</p>';
  }

  function countryOverallDetail(data, iso, t, lang, canada) {
    var o = data.countries[iso].overall;
    var s = scoreOf(o.score);
    var html = '<div class="sec-detail"><div class="sec-detail-title">' +
      esc(t('security.overall')) + ' · ' + esc(t('security.level.' + s)) + '</div>';
    html += officialSourceList(data, iso, t, lang, { canada: canada });
    html += '<p class="sec-rule">' + esc(t('security.overallRule')) + '</p>';
    html += floorNote(o, t, s);
    html += '<p class="sec-rule-meta">' + esc(t('security.used')) + ': ' + num(o.used) + ' / ' + num(o.total) +
      (o.partial ? ' · ' + esc(t('security.partial')) : '') + '</p>';
    html += summaryLine(t, 'security.summaryOverall', {
      n: s, level: t('security.level.' + s), used: num(o.used), total: num(o.total),
      partial: o.partial ? t('security.summaryPartial') : ''
    });
    return html + '</div>';
  }

  function countryPartDetail(data, iso, key, t, lang, canada) {
    var ind = data.countries[iso].indicators[key];
    var s = scoreOf(ind.score);
    var html = '<div class="sec-detail"><div class="sec-detail-title">' +
      esc(t('security.' + key)) + ' · ' + esc(t('security.level.' + s)) + '</div>';
    html += officialSourceList(data, iso, t, lang, {
      indicator: key, section: key, quote: true, canada: canada
    });
    if (key === 'terrorism') {
      html += '<p class="sec-rule">' + esc(t('security.terrorRule')) + '</p>';
      html += '<p class="sec-rule-meta">' + esc(t('security.tier')) + ': ' + esc(num(ind.tier)) +
        ' · ' + esc(t('security.bonus')) + ': ' + esc(num(ind.bonus)) + '</p>';
      html += summaryLine(t, 'security.summaryTerror', {
        tier: num(ind.tier), bonus: num(ind.bonus), n: s, level: t('security.level.' + s)
      });
    } else {
      html += '<p class="sec-rule">' + esc(t('security.baseRule')) + '</p>';
      html += summaryLine(t, 'security.summaryBase', { n: s, level: t('security.level.' + s) });
    }
    return html + '</div>';
  }

  function cityOverallDetail(data, key, t, lang, canada) {
    var city = data.cities[key];
    var o = city.overall;
    var comp = o.components || {};
    var s = scoreOf(o.score);
    var corr = num(o.gdeltCorrection);
    var corrText = (corr > 0 ? '+' : '') + corr;
    var html = '<div class="sec-detail"><div class="sec-detail-title">' +
      esc(t('security.overall')) + ' · ' + esc(t('security.level.' + s)) + '</div>';
    html += '<p class="sec-rule">' + esc(t('security.components')) + ': ' +
      KEYS.map(function (k) {
        return esc(t('security.' + k)) + ' ' + num(comp[k]);
      }).join(' · ') + '</p>';
    html += '<p class="sec-rule-meta">' + esc(t('security.nationalBase')) + ': ' + num(o.nationalBase) +
      ' · ' + esc(t('security.gdeltCorrection')) + ': ' + corrText + '</p>';
    html += floorNote(o, t, s);
    html += officialSourceList(data, city.country, t, lang, { canada: canada });
    html += summaryLine(t, 'security.summaryCityOverall', {
      base: num(o.nationalBase), corr: corrText, n: s, level: t('security.level.' + s)
    });
    return html + '</div>';
  }

  function cityPartDetail(data, key, part, t, lang, theft) {
    var city = data.cities[key];
    var node = city[part];
    var iso = city.country;
    var ev = node.events || {};
    var g = data.meta.gdelt || {};
    var s = scoreOf(node.score);
    var adjusted = node.source === 'gdelt';
    var html = '<div class="sec-detail"><div class="sec-detail-title">' +
      esc(t('security.' + part)) + ' · ' + esc(t('security.level.' + s)) + '</div>';
    html += '<p class="sec-rule-meta">' + esc(t('security.nationalScore')) + ': ' + num(node.nationalScore) +
      ' · ' + esc(t(adjusted ? 'security.adjusted' : 'security.notAdjusted')) + '</p>';
    if (ev.protest != null || ev.riot != null || ev.violence != null || ev.total != null) {
      html += '<p class="sec-rule-meta">' + esc(fill(t('security.eventsLine'), {
        p: num(ev.protest), r: num(ev.riot), v: num(ev.violence), tot: num(ev.total)
      })) + '</p>';
    }
    html += '<p class="sec-rule-meta">' + esc(t('security.sampleWindow')) + ': ' +
      esc(fmtDate(g.utcStart, lang)) + ' — ' + esc(fmtDate(g.utcEnd, lang)) +
      ' · ' + esc(fill(t('security.radius'), { n: num(g.radiusKm) })) + '</p>';
    html += '<p class="sec-rule">' + esc(t('security.gdeltNote')) + '</p>';
    var gdeltUrl = sourceWebUrl(data, iso, 'gdelt');
    var fcdoUrl = sourceWebUrl(data, iso, 'fcdo');
    html += '<p class="sec-rule-meta">' + esc(t('security.sourceLabel')) + ': ' +
      '<a href="' + esc(gdeltUrl) + '" target="_blank" rel="noopener">' + esc(t('security.gdelt')) + '</a>' +
      ' (<a href="' + esc(licenceWebUrl('gdelt')) + '" target="_blank" rel="noopener">' + esc(t('security.gdeltAbout')) + '</a>)' +
      ' · ' + esc(t('security.sourceUpdated')) + ': ' + esc(fmtDate(g.utcEnd, lang)) + '</p>';
    html += '<p class="sec-rule-meta">' + esc(t('security.sourceLabel')) + ': ' +
      '<a href="' + esc(fcdoUrl) + '" target="_blank" rel="noopener">' + esc(t('security.fcdo')) + '</a>' +
      ' · ' + esc(t('security.sourceUpdated')) + ': ' + esc(latestOverallUpdated(data, iso, lang)) + '</p>';
    if (part === 'theft') {
      var tier = theftTier(key, city, theft, t);
      if (tier.id === 'high') {
        html += '<div class="sec-mentions"><div class="sec-mentions-title">' +
          esc(t('security.theftEvidence')) + '</div>' +
          mentionEvidenceList(theft, key, t) + '</div>';
      }
      html += summaryLine(t, 'security.summaryCityTheft', {
        ns: num(node.nationalScore), estimate: t('security.estimateNote'),
        n: s, level: t('security.level.' + s)
      });
    } else {
      html += newsLinkList(city, part, t, lang);
      html += summaryLine(t, 'security.summaryCityPart', {
        ns: num(node.nationalScore), adj: t(adjusted ? 'security.adjusted' : 'security.notAdjusted'),
        p: num(ev.protest), r: num(ev.riot), v: num(ev.violence), tot: num(ev.total),
        n: s, level: t('security.level.' + s)
      });
    }
    return html + '</div>';
  }

  function renderCountryPanel(data, iso, t, lang, canada) {
    var country = data.countries && data.countries[iso];
    if (!country) return '';
    var parts = {
      terrorism: country.indicators.terrorism.score,
      unrest: country.indicators.unrest.score,
      theft: country.indicators.theft.score
    };
    var overallSummary = '<div class="sec-overall"><b>' + esc(t('security.overall')) + '</b>' +
      badge(country.overall.score, t) + flags(t, country, false) + '</div>';
    var rows = scoreRows(parts, t, function (key) {
      return countryPartDetail(data, iso, key, t, lang, canada);
    });
    return '<section class="section security-panel" data-security-country="' + esc(iso) + '">' +
      '<div class="section-head"><h2>' + esc(t('security.title')) + ' · ' + esc(locName(country, lang)) + '</h2>' +
      '<span class="sec-hint">' + esc(t('security.subtitle')) + '</span></div>' +
      '<div class="panel">' +
      detailBox(overallSummary, countryOverallDetail(data, iso, t, lang, canada), 'sec-overall-box') +
      rows + sourceLinks(data, country, t, lang) + '</div></section>';
  }
  function renderCityPanel(data, key, t, lang, theft, canada) {
    lang = lang || 'en';
    var city = data.cities && data.cities[key];
    if (!city) return '';
    var parts = { terrorism: city.terrorism.score, unrest: city.unrest.score, theft: city.theft.score };
    var tier = theftTier(key, city, theft, t);
    var overallSummary = '<div class="sec-overall"><b>' + esc(t('security.overall')) + '</b>' +
      badge(city.overall.score, t) + flags(t, city, true) + '</div>';
    var rows = scoreRows(parts, t, function (part) {
      return cityPartDetail(data, key, part, t, lang, theft);
    }, function () { return tier; });
    return '<div class="city-security" data-security-city="' + esc(key) + '">' +
      '<div class="sec-city-head">' + esc(t('security.citySafety')) + '</div>' +
      mainConcernLine(city, t, theft, key) +
      detailBox(overallSummary, cityOverallDetail(data, key, t, lang, canada), 'sec-overall-box') +
      rows + '</div>';
  }
  /* security-ui:pure:end */

  var DATA = null;
  var THEFT = null;
  var CANADA = null;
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
    Array.prototype.forEach.call(main.querySelectorAll(
      '[data-security-country],[data-security-city],[data-security-mini],[data-security-wallet],[data-security-concern],[data-security-theft-notice]'
    ), function (n) { n.remove(); });
    var country = DATA.countries && DATA.countries[iso];
    if (country) {
      var box = document.createElement('div');
      box.innerHTML = renderCountryPanel(DATA, iso, tr, lang(), CANADA);
      if (box.firstChild) main.appendChild(box.firstChild);
    }
    // One country-level notice, at the very top of the main area, before the city list.
    var notice = renderCountryTheftNotice(THEFT, iso, tr);
    if (notice) {
      var nbox = document.createElement('div');
      nbox.innerHTML = notice;
      if (nbox.firstChild) main.insertBefore(nbox.firstChild, main.firstChild);
    }
    Array.prototype.forEach.call(main.querySelectorAll('.city-row[data-city]'), function (row) {
      var key = iso + ':' + row.getAttribute('data-city');
      var city = DATA.cities && DATA.cities[key];
      if (!city) return;
      var summary = row.querySelector('summary');
      if (summary) {
        var metrics = summary.querySelector('.city-metrics');
        var icons = cityListIcons(city, tr, THEFT, key);
        if (metrics) metrics.insertAdjacentHTML('beforebegin', icons);
        else summary.insertAdjacentHTML('beforeend', icons);
        summary.insertAdjacentHTML('beforeend', walletTag(key, city, tr, THEFT));
      }
      row.insertAdjacentHTML('beforeend', renderCityPanel(DATA, key, tr, lang(), THEFT, CANADA));
    });
    // Weather badge belongs to app.js; only prefix it once (data-attribute marker).
    Array.prototype.forEach.call(main.querySelectorAll('.city-row summary .badge'), function (b) {
      applyWeatherBadge(b, tr);
    });
  }

  // Clicking the wallet tag reveals the official naming evidence: expand the
  // city row and its theft details, then scroll the row into view.
  function onWalletClick(e) {
    var tag = e.target && e.target.closest ? e.target.closest('[data-security-wallet]') : null;
    if (!tag) return;
    e.preventDefault();
    var row = tag.closest ? tag.closest('.city-row') : null;
    if (!row) return;
    row.open = true;
    var theftRow = row.querySelector('.sec-row[data-part="theft"]');
    if (theftRow) theftRow.open = true;
    if (row.scrollIntoView) row.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  function loadJson(url) {
    return fetch(url, { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
  }
  function load() {
    Promise.all([
      loadJson('data/security.json'),
      loadJson('data/theft-mentions.json'),
      loadJson('data/canada-live.json')
    ]).then(function (res) {
      if (res[0] && res[0].meta && res[0].countries) {
        DATA = res[0];
        THEFT = res[1]; // null on failure: page still renders, no tags / notice
        CANADA = res[2]; // null on failure: no Canada original sentences
        inject();
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();
  if (root.addEventListener) {
    root.addEventListener('sea:updated', function () { if (DATA) inject(); });
    root.addEventListener('click', onWalletClick);
    root.addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && e.target && e.target.getAttribute &&
          e.target.getAttribute('data-security-wallet')) onWalletClick(e);
    });
  }

  root.SEA_SECURITY = {
    load: load, inject: inject,
    renderCountryPanel: renderCountryPanel, renderCityPanel: renderCityPanel,
    sourceLinks: sourceLinks, scoreRows: scoreRows, flags: flags, badge: badge,
    cityListIcons: cityListIcons, walletTag: walletTag,
    namedMentions: namedMentions, theftTier: theftTier,
    mainConcern: mainConcern, mainConcernLine: mainConcernLine,
    mentionEvidenceList: mentionEvidenceList,
    renderCountryTheftNotice: renderCountryTheftNotice, applyWeatherBadge: applyWeatherBadge,
    countrySlug: countrySlug, sourceWebUrl: sourceWebUrl, licenceWebUrl: licenceWebUrl,
    slugify: slugify, unrestAnchor: unrestAnchor,
    countryOverallDetail: countryOverallDetail, countryPartDetail: countryPartDetail,
    cityOverallDetail: cityOverallDetail, cityPartDetail: cityPartDetail,
    ISO_BY_SITE: ISO_BY_SITE, KEYS: KEYS
  };
})(window);
