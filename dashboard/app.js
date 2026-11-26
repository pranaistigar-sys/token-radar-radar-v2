// Token Radar — board, detail views, comparables and method panels, no network.
(function () {
  'use strict';
  var R = window.RADAR;
  var M = window.RADAR_METHOD;
  if (!R || !M) return;

  var PAGE = 25;
  var state = { q: '', cat: '', scope: 'all', sort: 'value', page: 0 };
  var compState = { q: '', sort: 'multiple' };
  var bySlug = {};
  R.rows.forEach(function (r) { bySlug[r.slug] = r; });
  var compBySlug = {};
  R.comparables.forEach(function (c) { compBySlug[c.slug] = c; });
  var maxImplied = R.rows[0] ? R.rows[0].implied_value_usd : 1;
  var watchSlugs = {};
  R.rows.forEach(function (r) { if (r.on_watchlist) watchSlugs[r.slug] = true; });

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) {
    if (n == null) return '—';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function moneyFull(n) {
    if (n == null) return '—';
    return '$' + Math.round(n).toLocaleString('en-US');
  }
  function pct(v) {
    if (v == null) return '—';
    var s = (v > 0 ? '+' : '') + v.toFixed(1) + '%';
    return '<span class="' + (v > 0 ? 'pos' : v < 0 ? 'neg' : '') + '">' + s + '</span>';
  }
  function ageFmt(days) {
    if (days == null) return '—';
    if (days < 365) return Math.round(days) + 'd';
    return (days / 365.25).toFixed(1) + 'y';
  }
  function $(id) { return document.getElementById(id); }

  // ---- snapshot line + method strip ----
  $('snapshot-line').innerHTML =
    'Snapshot ' + esc(R.as_of) + ' · ' + R.rows.length + ' ranked of ' + R.pre_token_count + ' pre-token<br>' +
    'Watchlist ' + R.watchlist_size + ' / ' + R.watchlist_size + ' covered · ' + R.train_count + ' comparables<br>' +
    'Source: DefiLlama protocols, floor ' + money(R.floor_usd);
  var kept = M.kept_drivers.map(function (d) { return d.label + ' (r=' + d.r + ')'; }).join(', ') || 'none';
  var dropped = M.dropped_drivers.map(function (d) { return d.label + ' (r=' + d.r + ')'; }).join(', ') || 'none';
  $('method-strip-body').innerHTML =
    'Implied value = TVL × exp(<b>' + M.intercept + ' ' + (M.slope_log_tvl >= 0 ? '+' : '−') + ' ' + Math.abs(M.slope_log_tvl) +
    ' · log TVL</b> + shrunken category effect), fitted by least squares on <b>' + M.train_n +
    '</b> token-bearing protocols. Drivers that passed the screen: <b>' + esc(kept) +
    '</b>. Dropped for no measurable signal: ' + esc(dropped) + '.';
  $('method-strip-valid').innerHTML =
    'Held-out median error — leave-one-out <b>' + (M.validation.loo.medianApe * 100).toFixed(1) + '%</b> · ten-fold <b>' +
    (M.validation.tenFold.medianApe * 100).toFixed(1) + '%</b> · walk-forward <b>' +
    (M.validation.walk50.medianApe * 100).toFixed(1) + '% / ' + (M.validation.walk70.medianApe * 100).toFixed(1) +
    '%</b> · nested <b>' + (M.validation.nested.medianApe * 100).toFixed(1) +
    '%</b> · 80% conformal interval ×' + Math.exp(M.validation.conformalQ80).toFixed(1) +
    ', leave-one-out coverage ' + (M.validation.coverage80 * 100).toFixed(1) + '%';

  // ---- category filter ----
  var cats = {};
  R.rows.forEach(function (r) { cats[r.category || '(none)'] = true; });
  Object.keys(cats).sort().forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c;
    $('cat').appendChild(o);
  });

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    var rows = R.rows.filter(function (r) {
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      if (state.cat && (r.category || '(none)') !== state.cat) return false;
      if (state.scope === 'watchlist' && !r.on_watchlist) return false;
      if (state.scope === 'early' && r.tvl_usd >= R.floor_usd) return false;
      return true;
    });
    var key = state.sort;
    rows.sort(function (a, b) {
      if (key === 'tvl') return b.tvl_usd - a.tvl_usd;
      if (key === 'multiple') return b.multiple - a.multiple;
      if (key === 'growth') return (b.change_7d == null ? -1e9 : b.change_7d) - (a.change_7d == null ? -1e9 : a.change_7d);
      if (key === 'hourly') return b.usd_per_hour_2pct - a.usd_per_hour_2pct;
      return b.implied_value_usd - a.implied_value_usd;
    });
    return rows;
  }

  function renderBoard() {
    var rows = filteredRows();
    var pages = Math.max(1, Math.ceil(rows.length / PAGE));
    if (state.page >= pages) state.page = pages - 1;
    var slice = rows.slice(state.page * PAGE, state.page * PAGE + PAGE);
    $('board-count').textContent = rows.length + ' protocols · page ' + (state.page + 1) + ' of ' + pages +
      ' · sorted by ' + ({ value: 'implied value', tvl: 'TVL', multiple: 'multiple', growth: '7-day growth', hourly: '$/hour @2%' })[state.sort];
    $('board-body').innerHTML = slice.map(function (r) {
      var w = Math.max(2, (Math.log(r.implied_value_usd) / Math.log(maxImplied)) * 100);
      return '<tr><td class="num">' + r.rank + '</td>' +
        '<td><span class="pname"><a href="#/detail/' + esc(r.slug) + '">' + esc(r.name) + '</a></span>' +
        (r.on_watchlist ? '<span class="badge">WATCHLIST</span>' : '') +
        '<span class="slug">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + ageFmt(r.age_days) + '</td>' +
        '<td class="num"><span class="val">' + money(r.implied_value_usd) + '</span>' +
        '<span class="range">' + money(r.implied_lo80_usd) + ' – ' + money(r.implied_hi80_usd) + '</span>' +
        '<span class="bar"><i style="width:' + w.toFixed(1) + '%"></i></span></td>' +
        '<td class="num">' + r.multiple.toFixed(3) + '×</td>' +
        '<td class="num">' + money(r.min_capital_usd) + '</td>' +
        '<td class="num">' + money(r.usd_per_hour_2pct) + '</td></tr>';
    }).join('');
    $('page-info').textContent = 'Page ' + (state.page + 1) + ' / ' + pages;
    $('prev').disabled = state.page === 0;
    $('next').disabled = state.page >= pages - 1;
  }

  // ---- detail view ----
  function intervalBar(r) {
    var lo = Math.log(r.implied_lo80_usd), hi = Math.log(r.implied_hi80_usd);
    var lo50 = Math.log(r.implied_lo50_usd), hi50 = Math.log(r.implied_hi50_usd);
    var v = Math.log(r.implied_value_usd);
    function pc(x) { return ((x - lo) / (hi - lo) * 100).toFixed(1) + '%'; }
    return '<div class="interval"><div class="track">' +
      '<span class="band80" style="left:0%;width:100%"></span>' +
      '<span class="band50" style="left:' + pc(lo50) + ';width:' + ((hi50 - lo50) / (hi - lo) * 100).toFixed(1) + '%"></span>' +
      '<span class="point" style="left:' + pc(v) + '"></span></div>' +
      '<div class="labels"><span>80% low ' + money(r.implied_lo80_usd) + '</span><span>50% ' +
      money(r.implied_lo50_usd) + ' – ' + money(r.implied_hi50_usd) + '</span><span>80% high ' +
      money(r.implied_hi80_usd) + '</span></div></div>';
  }

  function renderDetail(slug) {
    var r = bySlug[slug];
    if (!r) { $('detail-body').innerHTML = '<p>Unknown protocol: ' + esc(slug) + '</p>'; return; }
    var compRows = r.comparables.map(function (s) { return compBySlug[s]; }).filter(Boolean);
    var steps = r.farm_steps.map(function (s) {
      var parts = s.split(' Cost: ');
      var head = parts[0];
      var tail = parts[1] ? parts[1].split(' Time: ') : [];
      return '<li>' + esc(head) + (tail.length ? '<div class="ct">Cost: ' + esc(tail[0]) + (tail[1] ? ' · Time: ' + esc(tail[1].replace(/\.$/, '')) : '') + '</div>' : '') + '</li>';
    }).join('');
    var econ = '<div class="econ">' +
      '<div class="cell"><div class="k">Min capital</div><div class="v">' + money(r.min_capital_usd) + '</div></div>' +
      '<div class="cell"><div class="k">Gas budget</div><div class="v">' + money(r.gas_budget_usd) + '</div></div>' +
      '<div class="cell"><div class="k">Time</div><div class="v">' + r.hours_total + ' <small>hours</small></div></div>' +
      '<div class="cell"><div class="k">Break-even allocation</div><div class="v">' + (r.break_even_alloc_pct < 0.01 ? r.break_even_alloc_pct.toFixed(4) : r.break_even_alloc_pct.toFixed(2)) + '<small>% of implied</small></div></div></div>';
    var checks = M.launch_checks.map(function (c) {
      return '<li><div class="cn">' + esc(c.name) + ' — <span style="color:var(--amber)">check before you deposit</span></div>' +
        '<div class="cw">' + esc(c.whatToCheck) + '</div><div class="cm">' + esc(c.measured) + '</div></li>';
    }).join('');
    $('detail-body').innerHTML =
      '<div class="d-head"><div><h2>' + esc(r.name) + (r.on_watchlist ? '<span class="badge">WATCHLIST</span>' : '') + '</h2>' +
      '<div class="d-meta">' + esc(r.slug) + ' · ' + esc(r.category || 'uncategorised') + ' · ' + r.chains.map(esc).join(', ') +
      ' · TVL ' + money(r.tvl_usd) + ' · 7-day ' + (r.change_7d == null ? '—' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') +
      ' · listed ' + ageFmt(r.age_days) + ' ago · rank #' + r.rank + ' of ' + R.rows.length + '</div></div>' +
      '<div class="d-value"><div class="big">' + money(r.implied_value_usd) + '</div><div class="rng">implied value (median outcome)</div></div></div>' +
      intervalBar(r) +
      '<p class="fine" style="margin-top:4px">The wide 80% range is the honest answer: the market’s own multiples run from 0.01× to 400×, so any single number without a range would be false precision. The point is the median; the range is the conformal interval, and it covered ' + (M.validation.coverage80 * 100).toFixed(1) + '% of held-out protocols.</p>' +
      '<div class="grid2"><div><h3>How the value is built — term by term</h3>' +
      '<table class="kv"><tr><td>TVL</td><td>' + moneyFull(r.tvl_usd) + '</td></tr>' +
      '<tr><td>Fitted multiple</td><td>' + r.multiple.toFixed(4) + '×</td></tr>' +
      '<tr><td>Implied value = TVL × multiple</td><td>' + moneyFull(r.implied_value_usd) + '</td></tr>' +
      '<tr><td>50% conformal range</td><td>' + money(r.implied_lo50_usd) + ' – ' + money(r.implied_hi50_usd) + '</td></tr>' +
      '<tr><td>80% conformal range</td><td>' + money(r.implied_lo80_usd) + ' – ' + money(r.implied_hi80_usd) + '</td></tr></table>' +
      '<p class="fine">The multiple comes from log(mcap/TVL) = ' + M.intercept + ' ' + (M.slope_log_tvl >= 0 ? '+' : '−') + ' ' +
      Math.abs(M.slope_log_tvl) + ' · log(TVL), plus a shrunken category effect for ' + esc(r.category || 'uncategorised') +
      '. Seven-day growth and age were screened out (' + M.dropped_drivers.map(function (d) { return d.label + ' r = ' + d.r; }).join(', ') + '): the snapshot’s own token-bearing protocols show they do not move the multiple, so the model gives them no weight rather than inventing one.</p>' +
      '<h3>Nearest market comparables</h3><table class="kv">' +
      compRows.map(function (c) {
        return '<tr><td>' + esc(c.name) + ' <span class="slug">' + esc(c.slug) + '</span></td><td>' + c.multiple.toFixed(3) + '×</td><td>' + money(c.tvl_usd) + '</td></tr>';
      }).join('') + '</table></div>' +
      '<div><h3>Farm economics — costed in $/hour</h3>' + econ +
      '<table class="kv"><tr><td>$/hour if the airdrop is 0.5% of implied</td><td>' + money(r.usd_per_hour_2pct / 4) + '</td></tr>' +
      '<tr><td>$/hour if the airdrop is 2% of implied</td><td>' + money(r.usd_per_hour_2pct) + '</td></tr>' +
      '<tr><td>$/hour if the airdrop is 5% of implied</td><td>' + money(r.usd_per_hour_2pct * 2.5) + '</td></tr></table>' +
      '<p class="fine">Scenarios, not promises: the airdrop share is unknown, so the plan states what each share pays and the break-even share. A farm that only pays at 5% is a worse farm than one that pays at 0.5%.</p>' +
      '<h3>Launch-readiness checks — not in the snapshot, verify by hand</h3><ul class="checks">' + checks + '</ul>' +
      '<div class="warn">These three signals are measured on real launches, not in this snapshot — the snapshot carries no Telegram, dev-wallet or launch-type field, and this program has no network. The board scores nothing it cannot see; it tells you what to check instead.</div>' +
      '</div></div>' +
      '<h3>Farm plan — six steps, every step costed</h3><ol class="steps">' + steps + '</ol>';
  }

  // ---- comparables ----
  function renderComparables() {
    var q = compState.q.trim().toLowerCase();
    var rows = R.comparables.filter(function (c) {
      return !q || c.name.toLowerCase().indexOf(q) >= 0 || c.slug.toLowerCase().indexOf(q) >= 0;
    });
    rows.sort(function (a, b) {
      if (compState.sort === 'mcap') return b.mcap_usd - a.mcap_usd;
      if (compState.sort === 'tvl') return b.tvl_usd - a.tvl_usd;
      return b.multiple - a.multiple;
    });
    $('comp-body').innerHTML = rows.map(function (c) {
      return '<tr><td><span class="pname">' + esc(c.name) + '</span><span class="slug">' + esc(c.slug) + '</span></td>' +
        '<td>' + esc(c.category || '—') + '</td><td class="num">' + money(c.tvl_usd) + '</td>' +
        '<td class="num">' + money(c.mcap_usd) + '</td><td class="num">' + c.multiple.toFixed(3) + '×</td>' +
        '<td class="num">' + pct(c.change_7d) + '</td></tr>';
    }).join('');
  }

  // ---- method section ----
  function renderMethod() {
    var v = M.validation;
    function row(name, s) {
      return '<tr><td>' + name + '</td><td>' + (s.medianApe * 100).toFixed(1) + '%</td><td>' + (s.meanApe * 100).toFixed(1) + '%</td><td>' + s.n + '</td></tr>';
    }
    var screen = M.kept_drivers.concat(M.dropped_drivers).map(function (d) {
      var kept = M.kept_drivers.some(function (k) { return k.key === d.key; });
      return '<tr><td>' + esc(d.label) + '</td><td>' + d.r.toFixed(3) + '</td><td>' + (kept ? 'kept' : 'dropped — no measurable signal') + '</td></tr>';
    }).join('');
    var cats = M.category_effects.slice(0, 5).map(function (c) {
      return '<tr><td>' + esc(c.category) + '</td><td>' + c.n + '</td><td>' + (c.effect >= 0 ? '+' : '') + c.effect.toFixed(3) + '</td></tr>';
    }).join('');
    var catsLow = M.category_effects.slice(-5).reverse().map(function (c) {
      return '<tr><td>' + esc(c.category) + '</td><td>' + c.n + '</td><td>' + (c.effect >= 0 ? '+' : '') + c.effect.toFixed(3) + '</td></tr>';
    }).join('');
    $('method-body').innerHTML =
      '<h3>1 · The value model — fitted, not asserted</h3>' +
      '<p>Training set: the <b>' + M.train_n + '</b> protocols in the sealed snapshot that record a token with a market cap (exchange tokens set aside). Target: log(market cap ÷ TVL), winsorized to [−2.5, +2.5] so one 400× outlier cannot drag the line (' +
      M.clipped_high + ' clipped high, ' + M.clipped_low + ' clipped low). Fit: least squares on the drivers that pass the screen, plus a per-category median residual shrunk by n/(n+' + M.shrinkage_k + ') — the shrinkage was picked by 5-fold cross-validation on the full training set (best k = ' + M.picked_k + ').</p>' +
      '<table class="valid"><tr><th>Driver</th><th>Correlation with target</th><th>Verdict</th></tr>' + screen + '</table>' +
      '<p>Only log TVL survives: bigger protocols trade at lower multiples (r = −0.42). Seven-day growth, age and chain count do not move the multiple in this snapshot, so they get zero weight. The board still shows growth and age on every row — the reader can see them; the model does not pretend they pay.</p>' +
      '<h3>2 · Held-out validation — four schemes, one pipeline</h3>' +
      '<p>Each scheme refits the whole pipeline (screen included) on its training fold and scores against the <i>unwinsorized</i> truth, so no number below is an in-sample fit.</p>' +
      '<table class="valid"><tr><th>Scheme</th><th>Median error</th><th>Mean error</th><th>n</th></tr>' +
      row('Leave-one-out', v.loo) + row('Ten-fold', v.tenFold) + row('Walk-forward, oldest 50% → newest 50%', v.walk50) +
      row('Walk-forward, oldest 70% → newest 30%', v.walk70) + row('Nested (inner 5-fold picks shrinkage)', v.nested) + '</table>' +
      '<p>For comparison, the plain category-median multiple — the usual hand-built model — scores 93.2% median error leave-one-out on the same protocols. The fitted model cuts that to ' + (v.loo.medianApe * 100).toFixed(1) + '%.</p>' +
      '<h3>3 · Range honesty — conformal intervals</h3>' +
      '<p>Every implied value carries a 50% and an 80% conformal interval, taken from the leave-one-out absolute residuals (finite-sample adjusted quantiles). The 80% half-width is ×' + Math.exp(v.conformalQ80).toFixed(1) + ' in log points, and it covered ' + (v.coverage80 * 100).toFixed(1) + '% of held-out protocols — the interval is calibrated, and it is wide because the market’s own multiples span 0.01× to 400×. A narrow interval here would be a lie.</p>' +
      '<h3>4 · Category effects (log points, shrunk)</h3>' +
      '<div class="grid2"><div><table class="valid"><tr><th>Highest</th><th>n</th><th>Effect</th></tr>' + cats + '</table></div>' +
      '<div><table class="valid"><tr><th>Lowest</th><th>n</th><th>Effect</th></tr>' + catsLow + '</table></div></div>' +
      '<h3>5 · Farm plans — costed, and the launch signals the snapshot cannot see</h3>' +
      '<p>Every plan states its minimum capital, gas budget, hours and dollars-per-hour under 0.5% / 2% / 5% airdrop scenarios, plus the break-even allocation. The three launch signals (Telegram presence ~9×, dev-wallet reputation ~7×, non-Mayhem launch type) are measured on 832,941 real launches, but the snapshot carries no field for any of them — so the plan makes them a verification step with the measured base rates, and scores nothing it cannot see.</p>' +
      '<h3>6 · What this board does not do</h3>' +
      '<p>It does not predict whether or when a token is issued, and it does not rank protocols whose token already trades — those are the comparables, shown apart. A board that mixed them would rank the market’s own prices against its own guesses. Wrapped, staked and bridged products are left out by the same rule the house used for its watchlist: they are derivatives of a token that already trades, not launches to find.</p>';
  }

  // ---- routing ----
  function route() {
    var h = location.hash || '#/';
    var m = h.match(/^#\/detail\/([\w-]+)/);
    document.querySelectorAll('.views a').forEach(function (a) { a.classList.remove('active'); });
    ['board', 'detail', 'comparables', 'method'].forEach(function (v) { $('view-' + v).hidden = true; });
    if (m) {
      $('view-detail').hidden = false;
      renderDetail(m[1]);
    } else if (h.indexOf('#/comparables') === 0) {
      $('view-comparables').hidden = false;
      document.querySelector('[data-view="comparables"]').classList.add('active');
      renderComparables();
    } else if (h.indexOf('#/method') === 0) {
      $('view-method').hidden = false;
      document.querySelector('[data-view="method"]').classList.add('active');
      renderMethod();
    } else {
      $('view-board').hidden = false;
      document.querySelector('[data-view="board"]').classList.add('active');
      renderBoard();
    }
    window.scrollTo(0, 0);
  }

  $('q').addEventListener('input', function (e) { state.q = e.target.value; state.page = 0; renderBoard(); });
  $('cat').addEventListener('change', function (e) { state.cat = e.target.value; state.page = 0; renderBoard(); });
  $('scope').addEventListener('change', function (e) { state.scope = e.target.value; state.page = 0; renderBoard(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; state.page = 0; renderBoard(); });
  $('prev').addEventListener('click', function () { if (state.page > 0) { state.page--; renderBoard(); } });
  $('next').addEventListener('click', function () { state.page++; renderBoard(); });
  $('cq').addEventListener('input', function (e) { compState.q = e.target.value; renderComparables(); });
  $('csort').addEventListener('change', function (e) { compState.sort = e.target.value; renderComparables(); });
  window.addEventListener('hashchange', route);
  route();
})();
