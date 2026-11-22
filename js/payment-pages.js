(function () {
  'use strict';
  var C = window.SEA_CONFIG || {}, P = C.PADDLE || {}, api = window.SEA_PAYMENTS;
  var page = document.body.getAttribute('data-page'), main = document.getElementById('main');
  var subscription = null, refreshVersion = 0;
  var session = null, entitlement = null, loading = C.PAYMENTS_ENABLED && page === 'pricing';
  var selectedPlan = 'yearly';
  function t(key) { return window.I18N.t(key, (window.SEA_APP || {}).lang || 'zh'); }
  function e(value) { return window.SEA_RISK.esc(value == null ? '' : value); }
  function links() { return '<div class="payment-links"><a href="terms.html">' + e(t('legal.terms')) + '</a><a href="privacy.html">' + e(t('legal.privacy')) + '</a><a href="refund.html">' + e(t('legal.refund')) + '</a></div>'; }
  function render() {
    if (!main) return;
    // On pricing, reserve the current-plan label for the matching plan card.
    if (page === 'pricing') {
      var accountLink = document.querySelector('#account-menu a[href="pricing.html"]');
      if (accountLink) accountLink.textContent = t('pricing.title');
    }
    var html = '<div class="section-head"><h1>' + e(t(page === 'pricing' ? 'pricing.headline' : 'legal.' + page)) + '</h1></div>';
    if (page !== 'pricing') {
      html += '<article class="panel payment-legal">';
      if (page === 'terms') html += '<p>Weather and travel risk information is advisory. Verify conditions and flight changes with official sources before travel. Availability and accuracy are not guaranteed. 天气与出行风险仅供参考，请以官方信息为准。</p><p>Paddle is the Merchant of Record and handles checkout, taxes, billing and payment receipts. Recurring plans renew automatically unless canceled through the Paddle customer portal linked in your receipt. Access continues through the paid period. 7-day Trip Pack access does not renew. Paddle 为名义商户，负责结账、税费、账单与收据；定期方案可在收据中的客户门户取消。</p>';
      else if (page === 'privacy') html += '<p>We collect your Google login email and account identifier, saved trips (origin, destination, date, flight number and notes), and payment identifiers / recurring plan status. Supabase hosts account and trip data. Only enter information needed for your trip. 我们收集 Google 登录邮箱、用户标识、保存的行程和付款标识及访问状态；Supabase 托管这些数据。</p><p>Paddle handles payment details as Merchant of Record; this site does not receive or store full card details. Google handles login authentication. Weather and flight requests may be sent to data providers. Paddle 作为名义商户处理支付，本网站不接收或存储完整银行卡资料。Google 负责登录认证。</p><p>To request access, correction or deletion of your account data, contact vietnamstephen@gmail.com. Billing records may need to be retained for accounting or legal obligations. 数据查阅、更正、删除请联系 vietnamstephen@gmail.com；账务资料可能依法保留。</p>';
      if (page === 'terms' || page === 'refund') html += '<h2 id="refund">' + e(t('legal.refund')) + '</h2><p>' + e(t('legal.refundSummary')) + ' ' + e(t('legal.refundInstructions')) + '</p>';
      html += '</article>';
      main.innerHTML = html + links(); return;
    }
    if (!api.visible(entitlement)) { main.innerHTML = '<div class="panel"><p>' + e(t('pricing.unavailable')) + '</p><a href="trips.html">' + e(t('nav.trips')) + '</a></div>'; return; }
    var admin = entitlement && (entitlement.effective_role || entitlement.role) === 'admin';
    var beta = entitlement && entitlement.payments_beta === true;
    if ((admin || beta) && P.environment === 'sandbox') html += '<div class="notice warn">' + e(t('pricing.sandbox')) + '</div>';
    html += '<p id="payments-message" role="status" aria-live="polite"></p>';
    admin = entitlement && (entitlement.effective_role || entitlement.role) === 'admin';
    var vip = entitlement && entitlement.is_vip;
    if (admin || vip) {
      var status = admin ? t('pricing.adminStatus') : window.SEA_ACCOUNT.statusText(entitlement, subscription);
      html += '<div class="panel payment-status"><b>' + e(status) + '</b></div>';
    }
    function checkout(key) {
      var current = !admin && subscription && subscription.price_id && P.prices[key].priceId === subscription.price_id &&
        (/^(active|trialing|past_due)$/.test(subscription.status) || key === 'pass7' && vip);
      var disabled = loading || admin || vip || current;
      var noteId = 'payment-note-' + key;
      return '<button type="button" class="pill payment-buy" data-plan="' + e(key) + '"' +
        (disabled ? ' disabled aria-disabled="true"' : '') + (admin ? ' aria-describedby="' + noteId + '"' : '') + '>' +
        e(t(loading ? 'trips.loading' : current ? 'pricing.current' : session ? 'pricing.upgrade' : 'pricing.login')) + '</button>' +
        '<p class="payment-agreement">' + e(t('legal.refundSummary')) + ' ' + e(t('pricing.agreement')) + ' <a href="terms.html">' + e(t('pricing.agreementTerms')) + '</a>, <a href="privacy.html">' + e(t('legal.privacy')) + '</a> ' + e(t('pricing.agreementJoin')) + ' <a href="refund.html">' + e(t('pricing.agreementRefund')) + '</a></p>' +
        (admin ? '<p class="payment-plan-note" id="' + noteId + '">' + e(t('pricing.adminNote')) + '</p>' : '');
    }
    function price(key) {
      var plan = P.prices[key];
      return '<div class="payment-price">' + e(plan.display) + ' <small>/ ' + e(t('pricing.' + plan.period)) + '</small></div>';
    }
    function yearlySavePercent() {
      var monthly = P.prices.monthly, yearly = P.prices.yearly, baseline = monthly && yearly ? monthly.amount * 12 : 0;
      if (!monthly || !yearly || monthly.currency !== yearly.currency || !(baseline > yearly.amount) || yearly.amount < 0) return null;
      return Math.round((baseline - yearly.amount) / baseline * 100);
    }
    function yearlyLabel() {
      var percent = yearlySavePercent();
      return percent == null ? t('pricing.segYearlyPlain') : t('pricing.segYearly').replace('{percent}', String(percent));
    }
    if (!P.prices[selectedPlan]) selectedPlan = 'yearly';
    var percent = yearlySavePercent(), locale = (window.SEA_APP || {}).lang || 'zh';
    html += '<div class="payment-plans" id="plans"><section class="panel payment-plan featured"><div class="payment-toggle" role="tablist" aria-label="' + e(t('pricing.tripPack')) + '">';
    [['yearly', yearlyLabel()], ['monthly', t('pricing.segMonthly')], ['pass7', t('pricing.segPass7')]].forEach(function (item) {
      html += '<button type="button" class="pill" role="tab" id="price-tab-' + item[0] + '" aria-controls="price-panel-' + item[0] + '" tabindex="' + (item[0] === selectedPlan ? '0' : '-1') + '" data-price-tab="' + item[0] + '" aria-selected="' + (item[0] === selectedPlan ? 'true' : 'false') + '"' +
        (item[0] === selectedPlan ? ' aria-pressed="true"' : '') + '>' + e(item[1]) + '</button>';
    });
    html += '</div><h2>' + e(t('pricing.tripPack')) + '</h2>';
    ['yearly', 'monthly', 'pass7'].forEach(function (key) {
      html += '<div class="payment-plan-body" role="tabpanel" id="price-panel-' + key + '" aria-labelledby="price-tab-' + key + '" data-price-panel="' + key + '"' + (key === selectedPlan ? '' : ' hidden') + '>';
      if (key === 'pass7') html += '<p>' + e(t('pricing.oneTime')) + '</p>' + price(key) + checkout(key);
      else {
        html += price(key);
        var monthly = P.prices.monthly, yearly = P.prices.yearly, baseline = monthly.amount * 12;
        if (key === 'yearly' && percent != null) {
          var saving = new Intl.NumberFormat(locale, { style: 'currency', currency: yearly.currency }).format(baseline - yearly.amount);
          var percentLabel = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(percent / 100);
          html += '<p class="payment-saving">' + e(t('pricing.savings').replace('{amount}', saving).replace('{percent}', percentLabel)) + '</p>';
        }
        html += '<p>' + e(t('pricing.recurring')) + '</p>' + checkout(key);
      }
      html += '</div>';
    });
    html += '</section><section class="panel payment-plan payment-free"><h2>' + e(t('pricing.free')) + '</h2><ul class="payment-features">' +
      ['weatherOnly', 'risk', 'savedTrips'].map(function (key) { return '<li>' + e(t('pricing.' + key)) + '</li>'; }).join('') +
      '</ul><a class="pill" href="trips.html">' + e(t('trips.google')) + '</a></section></div>';
    html += '<section class="panel payment-comparison"><table class="payment-table"><colgroup span="1"></colgroup><colgroup span="1"></colgroup><colgroup span="3"></colgroup><thead><tr><th scope="col" rowspan="2">' + e(t('pricing.feature')) + '</th><th scope="col" rowspan="2">' + e(t('pricing.freeCol')) + '</th><th scope="colgroup" colspan="3">' + e(t('pricing.tripPackShort')) + '</th></tr><tr>';
    ['pricing.segPass7', 'pricing.segMonthly', 'pricing.segYearlyPlain'].forEach(function (key) {
      html += '<th scope="col">' + e(t(key)) + '</th>';
    });
    html += '</tr></thead><tbody>';
    ['weatherOnly', 'risk', 'savedTrips', 'flightStatus', 'suggestions'].forEach(function (key, index) {
      html += '<tr><th scope="row">' + e(t('pricing.' + key)) + '</th><td>' + (index < 3 ? '✓' : '—') + '</td><td>✓</td><td>✓</td><td>✓</td></tr>';
    });
    html += '</tbody></table></section><section class="panel payment-faq"><h2>' + e(t('pricing.faq')) + '</h2>';
    ['cancel', 'methods', 'refund'].forEach(function (key) {
      html += '<details><summary>' + e(t('pricing.' + key + 'Q')) + '</summary><p>' + (key === 'refund' ? '<a href="terms.html#refund">' + e(t('legal.refund')) + '</a>' : e(t('pricing.' + key + 'A'))) + '</p></details>';
    });
    main.innerHTML = html + '</section><button type="button" class="pill" data-payment-refresh>' + e(t('pricing.refresh')) + '</button>' + links();
  }
  async function refresh() {
    var version = ++refreshVersion;
    loading = true; entitlement = null; subscription = null;
    window.dispatchEvent(new CustomEvent('sea:payments-visibility', { detail: null }));
    render();
    try {
      var db = await api.client(), auth = await db.auth.getSession();
      if (auth.error) throw auth.error;
      var nextSession = auth.data.session, nextEntitlement = await api.entitlement(), nextSubscription = null;
      if (nextSession && api.visible(nextEntitlement) && nextEntitlement.effective_role !== 'admin') {
        var rows = await db.from('subscriptions').select('plan,price_id,status,current_period_end,cancel_at').order('last_event_at',{ascending:false,nullsFirst:false}).limit(1);
        if (!rows.error) nextSubscription = (rows.data || [])[0] || null;
      }
      if (version !== refreshVersion) return;
      session = nextSession; entitlement = nextEntitlement; subscription = nextSubscription; window.dispatchEvent(new CustomEvent('sea:payments-visibility', { detail: entitlement })); loading = false; render();
    } catch (err) { if (version !== refreshVersion) return; loading = false; render(); var host = document.getElementById('payments-message'); if (host) host.textContent = t('pricing.error'); }
  }
  main.addEventListener('keydown', function (event) {
    var tab = event.target.closest('[data-price-tab]');
    if (!tab) return;
    var tabs = Array.from(main.querySelectorAll('[data-price-tab]')), i = tabs.indexOf(tab);
    var next = event.key === 'ArrowRight' ? (i + 1) % tabs.length : event.key === 'ArrowLeft' ? (i + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
    if (next !== null) { event.preventDefault(); tabs[next].click(); tabs[next].focus(); }
  });
  main.addEventListener('click', function (event) {
    var tab = event.target.closest('[data-price-tab]');
    if (tab) {
      selectedPlan = tab.getAttribute('data-price-tab');
      main.querySelectorAll('[data-price-tab]').forEach(function (el) {
        var on = el === tab;
        el.setAttribute('aria-selected', on ? 'true' : 'false');
        el.tabIndex = on ? 0 : -1;
        if (on) el.setAttribute('aria-pressed', 'true'); else el.removeAttribute('aria-pressed');
      });
      main.querySelectorAll('[data-price-panel]').forEach(function (el) {
        el.hidden = el.getAttribute('data-price-panel') !== selectedPlan;
      });
      return;
    }
    var button = event.target.closest('[data-plan]');
    if (button && !button.disabled) api.openCheckout(button.getAttribute('data-plan'));
    if (event.target.closest('[data-payment-refresh]')) refresh();
  });
  window.addEventListener('sea:updated', render);
  window.addEventListener('sea:account', render);
  if (C.PAYMENTS_ENABLED && page === 'pricing') {
    window.addEventListener('sea:entitlement', function (event) { entitlement = event.detail; window.dispatchEvent(new CustomEvent('sea:payments-visibility', { detail: entitlement })); render(); });
    api.client().then(function (db) {
      db.auth.onAuthStateChange(function () { setTimeout(refresh, 0); });
      refresh();
    }).catch(function () { loading = false; render(); var host = document.getElementById('payments-message'); if (host) host.textContent = t('pricing.error'); });
  }
  render();
})();
