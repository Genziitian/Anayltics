/*! GI Tracker — <script defer data-website-id="SITE_ID" src="https://YOUR-HOST/js/gi.js"></script>
 * Options (attributes on the script tag): data-api, data-domain, data-allow-localhost, data-razorpay="false",
 * data-hash (hash routes), data-manual (no automatic pageviews), data-exclude="/admin/*,/preview/*", data-dnt
 * (respect Do Not Track), data-404 (report pages titled "404"/"not found"), data-downloads="false",
 * data-outbound="false", data-vitals="false" (web vitals), data-errors="false" (JavaScript errors), data-debug.
 * Queue calls made before the script loads:
 *   window.gitracker = window.gitracker || function () { (window.gitracker.q = window.gitracker.q || []).push(arguments); };
 */
(function () {
  'use strict';
  var w = window, d = document, loc = w.location, nav = w.navigator;
  var script = d.currentScript;
  if (!script) return;

  var siteId = script.getAttribute('data-website-id');
  var endpoint = script.getAttribute('data-api') || new URL(script.src).origin + '/api/event';
  var allowLocal = script.hasAttribute('data-allow-localhost');
  var cookieDomain = script.getAttribute('data-domain');
  var instrumentRazorpay = script.getAttribute('data-razorpay') !== 'false';
  var hashMode = script.hasAttribute('data-hash');
  var manual = script.hasAttribute('data-manual');
  var auto404 = script.hasAttribute('data-404');
  var trackDownloads = script.getAttribute('data-downloads') !== 'false';
  var trackOutbound = script.getAttribute('data-outbound') !== 'false';
  var debug = script.hasAttribute('data-debug');
  var trackVitals = script.getAttribute('data-vitals') !== 'false';
  var trackErrors = script.getAttribute('data-errors') !== 'false';
  // data-cookieless: nothing is stored in the browser. The server derives a daily visitor id from a salted hash.
  var cookieless = script.hasAttribute('data-cookieless');
  var dnt = script.hasAttribute('data-dnt') && (nav.doNotTrack === '1' || w.doNotTrack === '1' || nav.globalPrivacyControl === true);
  // data-exclude="/admin/*, /preview/*": pages matching these (* is a wildcard) aren't tracked.
  var exclude = (script.getAttribute('data-exclude') || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean).map(function (g) {
    return new RegExp('^' + g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
  });
  var VID = 'gi_vid', SID = 'gi_sid', YEAR = 31536000, SESSION = 1800;

  var queued = (w.gitracker && w.gitracker.q) || [];
  function noop() {}

  // Opt yourself out: visit any page with ?gi_ignore=true (undo with ?gi_ignore=false).
  try {
    var ig = new URLSearchParams(loc.search).get('gi_ignore');
    if (ig === 'true') localStorage.setItem('gi_ignore', '1');
    if (ig === 'false') localStorage.removeItem('gi_ignore');
  } catch (e) {}
  var ignored = false;
  try { ignored = localStorage.getItem('gi_ignore') === '1'; } catch (e) {}
  var local = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|.*\.local$)/.test(loc.hostname) || loc.protocol === 'file:';
  if (!siteId || ignored || dnt || nav.webdriver || (local && !allowLocal)) {
    w.gitracker = noop;
    w.gitracker.attribution = w.gitracker.razorpayNotes = function () { return {}; };
    w.gitracker.checkoutUrl = function (href) { return String(href); };
    w.gitracker.visitorId = w.gitracker.sessionId = function () { return null; };
    return;
  }

  // ---- cookies (first-party, shared across subdomains so app.site.com and site.com are one visitor)
  function readCookie(name) {
    var m = d.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : null;
  }
  function rootDomain() {
    if (cookieDomain) return cookieDomain;
    var parts = loc.hostname.split('.');
    if (parts.length < 2 || /^\d+$/.test(parts[parts.length - 1])) return null;
    for (var i = parts.length - 2; i >= 0; i--) {
      var cand = parts.slice(i).join('.');
      d.cookie = 'gi_t=1; path=/; domain=' + cand + '; SameSite=Lax';
      if (readCookie('gi_t')) {
        d.cookie = 'gi_t=; path=/; domain=' + cand + '; max-age=0';
        return cand;
      }
    }
    return null;
  }
  var domain = cookieless ? null : rootDomain();
  if (cookieless) {
    // Remove ids left from before the site went cookieless, on this host and every parent domain.
    var hp = loc.hostname.split('.');
    for (var hi = 0; hi < hp.length; hi++) {
      var dm = hi ? '; domain=' + hp.slice(hi - 1).join('.') : '';
      d.cookie = VID + '=; path=/; max-age=0' + dm;
      d.cookie = SID + '=; path=/; max-age=0' + dm;
    }
  }
  function writeCookie(name, value, maxAge) {
    d.cookie = name + '=' + encodeURIComponent(value) + '; path=/; max-age=' + maxAge + '; SameSite=Lax' +
      (domain ? '; domain=' + domain : '') + (loc.protocol === 'https:' ? '; Secure' : '');
  }
  function uuid() {
    if (w.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 3) | 8).toString(16);
    });
  }
  var pageIds = null;
  function ids() {
    // Cookieless: placeholders for this page load only; the server replaces them.
    if (cookieless) return pageIds || (pageIds = { vid: uuid(), sid: uuid() });
    var vid = readCookie(VID) || uuid();
    var sid = readCookie(SID) || uuid();
    writeCookie(VID, vid, YEAR);
    writeCookie(SID, sid, SESSION); // sliding 30 minute session
    return { vid: vid, sid: sid };
  }

  // ---- transport
  // Personal data in URLs (e.g. ?email= on a payment return page) never leaves the browser.
  var PRIVATE_PARAM = /^(e-?mail|name|phone|contact|password|pass|token|access_token|id_token|auth|code|secret|key|api_key|license_key|license|razorpay_signature)$/i;
  function cleanUrl(href) {
    try {
      var u = new URL(href);
      var drop = [];
      u.searchParams.forEach(function (_, k) { if (PRIVATE_PARAM.test(k)) drop.push(k); });
      for (var i = 0; i < drop.length; i++) u.searchParams.delete(drop[i]);
      return u.toString();
    } catch (e) { return href; }
  }
  // With data-hash, #/pricing and #!/pricing are pages of their own.
  function hashPath() {
    return hashMode && /^#[!/]/.test(loc.hash) ? loc.hash.split('?')[0] : '';
  }
  function excluded() {
    var p = loc.pathname + hashPath();
    for (var i = 0; i < exclude.length; i++) if (exclude[i].test(p)) return true;
    return false;
  }
  function send(type, extra, beacon) {
    // Payments are recorded on every page; everything else respects data-exclude.
    if (type !== 'claim' && type !== 'revenue' && type !== 'ping' && excluded()) return;
    var id = ids();
    var body = { w: siteId, t: type, u: cleanUrl(loc.href), hp: hashPath() || undefined, vid: id.vid, sid: id.sid, sw: w.screen ? screen.width : 0 };
    for (var k in extra) if (extra[k] !== undefined) body[k] = extra[k];
    if (debug) try { console.log('[gi]', type, body); } catch (e) {}
    var json = JSON.stringify(body);
    // text/plain keeps this a "simple" request: no CORS preflight, works with sendBeacon.
    if (beacon && nav.sendBeacon) {
      try { if (nav.sendBeacon(endpoint, new Blob([json], { type: 'text/plain' }))) return; } catch (e) {}
    }
    try {
      fetch(endpoint, { method: 'POST', body: json, keepalive: true, credentials: 'omit', headers: { 'Content-Type': 'text/plain' } }).catch(noop);
    } catch (e) {}
  }

  // ---- engaged time (only while the tab is visible) and scroll depth, for the page being read.
  // The page is remembered (curUrl): in single-page apps the address has already changed by the time the
  // previous page's last ping goes out.
  var visibleSince = d.visibilityState === 'visible' ? Date.now() : 0;
  var pending = 0, pings = 0, maxScroll = 0, curUrl = null, curHash = '', curExcluded = false;
  function measureScroll() {
    var el = d.documentElement, b = d.body;
    if (!el) return;
    var h = Math.max(el.scrollHeight || 0, b ? b.scrollHeight : 0);
    var vh = w.innerHeight || el.clientHeight || 0;
    var top = w.pageYOffset || el.scrollTop || 0;
    var pct = h <= vh ? 100 : Math.round(Math.min(1, (top + vh) / h) * 100);
    if (pct > maxScroll) maxScroll = pct;
  }
  var scrollQueued = false;
  w.addEventListener('scroll', function () {
    if (scrollQueued) return;
    scrollQueued = true;
    setTimeout(function () { scrollQueued = false; measureScroll(); }, 250);
  }, { passive: true });
  function flushTime(beacon) {
    if (visibleSince) { pending += Date.now() - visibleSince; visibleSince = d.visibilityState === 'visible' ? Date.now() : 0; }
    if (pending >= 1000 && curUrl && !curExcluded) {
      measureScroll();
      send('ping', { d: Math.round(pending), s: maxScroll, u: curUrl, hp: curHash || undefined }, beacon);
      pending = 0;
    }
  }
  d.addEventListener('visibilitychange', function () {
    if (d.visibilityState === 'visible') visibleSince = Date.now();
    else { flushTime(true); sendVitals(); }
  });
  w.addEventListener('pagehide', function () { flushTime(true); sendVitals(); });
  setInterval(function () {
    if (d.visibilityState === 'visible' && pings < 30) { pings++; flushTime(false); }
  }, 60000);

  // ---- pageviews (including single-page-app navigation)
  var lastPage = null, firstView = true;
  // The address the page was opened with. Sites often strip ?payment_id= or ?utm_… with history.replaceState
  // before this (deferred) script runs; the browser's navigation record still has them.
  function landingUrl() {
    try {
      var nav = w.performance && performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
      if (nav && nav.name) {
        var o = new URL(nav.name);
        if (o.origin === loc.origin && o.pathname === loc.pathname && o.search && !loc.search) return o.href;
      }
    } catch (e) {}
    return loc.href;
  }
  function pageview() {
    var page = loc.pathname + loc.search + hashPath();
    if (page === lastPage) return;
    // Web vitals describe the page load, so they're sent when the visitor moves on from the first page.
    if (!firstView) sendVitals();
    if (lastPage !== null) flushTime(false);
    lastPage = page;
    pings = 0;
    pending = 0;
    maxScroll = 0;
    curUrl = cleanUrl(loc.href);
    curHash = hashPath();
    curExcluded = excluded();
    installRazorpayHook();
    if (firstView) { vitUrl = cleanUrl(landingUrl()); vitHash = hashPath(); }
    send('pageview', firstView ? { r: d.referrer, u: cleanUrl(landingUrl()) } : { r: '' });
    firstView = false;
    setTimeout(measureScroll, 500);
    if (auto404 && /\b404\b|not found/i.test(d.title || '')) goal('404', { path: loc.pathname + hashPath() });
  }
  var hist = w.history;
  if (!manual && hist && hist.pushState) {
    ['pushState', 'replaceState'].forEach(function (fn) {
      var orig = hist[fn];
      hist[fn] = function () { var r = orig.apply(this, arguments); setTimeout(pageview, 0); return r; };
    });
    w.addEventListener('popstate', pageview);
    if (hashMode) w.addEventListener('hashchange', pageview);
  }

  // ---- web vitals of the page load (LCP, INP, CLS, FCP, TTFB), measured with the browser's own PerformanceObserver.
  var vit = {}, vitUrl = null, vitHash = '', vitSent = false, interactions = {};
  var clsValue = 0, clsWindow = 0, clsFirst = 0, clsPrev = 0;
  function observe(type, cb, opts) {
    try {
      var o = new w.PerformanceObserver(function (list) { list.getEntries().forEach(cb); });
      var init = { type: type, buffered: true };
      for (var k in opts || {}) init[k] = opts[k];
      o.observe(init);
    } catch (e) {}
  }
  if (trackVitals && w.PerformanceObserver) {
    observe('largest-contentful-paint', function (e) { vit.lcp = e.startTime; });
    observe('paint', function (e) { if (e.name === 'first-contentful-paint') vit.fcp = e.startTime; });
    // CLS: the largest burst of shifts (shifts less than 1s apart, within 5s), ignoring shifts right after input.
    observe('layout-shift', function (e) {
      if (e.hadRecentInput) return;
      if (clsWindow && e.startTime - clsPrev < 1000 && e.startTime - clsFirst < 5000) clsWindow += e.value;
      else { clsWindow = e.value; clsFirst = e.startTime; }
      clsPrev = e.startTime;
      if (clsWindow > clsValue) clsValue = clsWindow;
      vit.cls = clsValue;
    });
    // INP: the slowest interaction (or the 98th percentile when there are many), from event timing entries.
    var onInteraction = function (e) {
      var id = e.interactionId || (e.entryType === 'first-input' ? 'first' : 0);
      if (id && (!interactions[id] || interactions[id] < e.duration)) interactions[id] = e.duration;
    };
    observe('event', onInteraction, { durationThreshold: 40 });
    observe('first-input', onInteraction);
    try {
      var navEntry = performance.getEntriesByType('navigation')[0];
      if (navEntry && navEntry.responseStart > 0) vit.ttfb = Math.max(0, navEntry.responseStart - (navEntry.activationStart || 0));
    } catch (e) {}
  }
  function sendVitals() {
    if (!trackVitals || vitSent || !vitUrl) return;
    var times = [];
    for (var k in interactions) times.push(interactions[k]);
    times.sort(function (a, b) { return b - a; });
    if (times.length) vit.inp = times[Math.min(times.length - 1, Math.floor(times.length / 50))];
    var p = {}, any = false;
    ['lcp', 'inp', 'fcp', 'ttfb'].forEach(function (m) { if (typeof vit[m] === 'number') { p[m] = Math.round(vit[m]); any = true; } });
    if (typeof vit.cls === 'number') { p.cls = Math.round(vit.cls * 1000) / 1000; any = true; }
    if (!any) return;
    vitSent = true;
    send('vitals', { p: p, u: vitUrl, hp: vitHash || undefined }, true);
  }

  // ---- JavaScript errors: uncaught errors and unhandled promise rejections (not failed image or script loads).
  var errCount = 0, errSeen = {};
  function reportError(message, stack) {
    var msg = String(message || '').slice(0, 300);
    if (!trackErrors || !msg || errCount >= 10) return;
    var key = msg + '|' + String(stack || '').slice(0, 200);
    if (errSeen[key]) return;
    errSeen[key] = 1;
    errCount++;
    send('error', { n: msg, p: { stack: stack ? String(stack).slice(0, 4000) : undefined } }, true);
  }
  if (trackErrors) {
    w.addEventListener('error', function (e) {
      if (!e || (e.target && e.target !== w)) return;
      var err = e.error;
      reportError(e.message || (err && err.message), err && err.stack ? err.stack : e.filename ? 'at ' + e.filename + ':' + e.lineno + ':' + e.colno : '');
    }, true);
    w.addEventListener('unhandledrejection', function (e) {
      var r = e && e.reason;
      reportError('Unhandled rejection: ' + (r && r.message ? r.message : String(r)).slice(0, 250), r && r.stack);
    });
  }

  // ---- goals and outbound links
  function goal(name, props) {
    if (!name) return;
    send('goal', { n: String(name).slice(0, 64), p: props || undefined }, true);
  }
  function attribution() {
    // Cookieless visitors have no lasting id to pass on; payments match through the checkout handler, return pages,
    // identify, email or phone instead.
    if (cookieless) return {};
    var id = ids();
    return { gi_visitor_id: id.vid, gi_session_id: id.sid };
  }

  // ---- Razorpay Checkout: tag every payment with the visitor, and report successful payments.
  // Wraps window.Razorpay (whether checkout.js loads before or after this script), so `new Razorpay(options)`
  // gets gi_visitor_id / gi_session_id in options.notes, and options.handler also tells us the payment id.
  function withNotes(options) {
    var o = {}, k;
    for (k in options) o[k] = options[k];
    var notes = {}, src = options.notes, count = 0;
    if (src && typeof src === 'object' && !(src instanceof Array)) for (k in src) { notes[k] = src[k]; count++; }
    var att = attribution();
    // Razorpay allows at most 15 notes; never push out the merchant's own.
    if (att.gi_visitor_id && !notes.gi_visitor_id && count < 15) { notes.gi_visitor_id = att.gi_visitor_id; count++; }
    if (att.gi_session_id && !notes.gi_session_id && count < 15) notes.gi_session_id = att.gi_session_id;
    o.notes = notes;
    // Only wrap a handler the merchant set: adding one where there was none would stop Razorpay from
    // redirecting to callback_url (that redirect is claimed on the return page instead).
    var handler = options.handler;
    if (typeof handler === 'function') {
      o.handler = function (resp) {
        try {
          // When our hook sits both inside and on top of another script's hook, report the payment once.
          if (resp && resp.razorpay_payment_id && !resp.__giClaimed) {
            try { resp.__giClaimed = true; } catch (e) {}
            send('claim', { p: { payment_id: resp.razorpay_payment_id, order_id: resp.razorpay_order_id, subscription_id: resp.razorpay_subscription_id } }, true);
          }
        } catch (e) {}
        return handler.apply(this, arguments);
      };
    }
    return o;
  }
  function instrument(inst) {
    try {
      var open = inst.open;
      if (typeof open === 'function' && !inst.__giOpen) {
        inst.__giOpen = true;
        inst.open = function () { goal('razorpay_checkout_open'); return open.apply(inst, arguments); };
      }
    } catch (e) {}
    return inst;
  }
  function tagged(args) {
    var a = Array.prototype.slice.call(args);
    try { if (a[0] && typeof a[0] === 'object') a[0] = withNotes(a[0]); } catch (e) {}
    return a;
  }
  // A Proxy, not a replacement function: checkout.js sets Razorpay.method, Razorpay._modules, JSONP callbacks…
  // on window.Razorpay right after defining it, and those must land on Razorpay's own constructor.
  function wrapRazorpay(Orig) {
    if (typeof Orig !== 'function' || Orig.__gi || typeof Proxy !== 'function') return Orig;
    return new Proxy(Orig, {
      construct: function (target, args, newTarget) {
        return instrument(Reflect.construct(target, tagged(args), newTarget));
      },
      apply: function (target, self, args) {
        return instrument(Reflect.apply(target, self, tagged(args)));
      },
      get: function (target, key, receiver) {
        return key === '__gi' ? true : Reflect.get(target, key, receiver);
      },
    });
  }
  // The hook on window.Razorpay works alongside any other script that hooks it too (sites often do, e.g. to log
  // payment attempts): an existing getter/setter is kept and ours goes on top, and if another script replaces
  // ours later, installRazorpayHook() puts it back on top of theirs. It runs now, on load, on every route change,
  // and right before any click or Enter, which is always before a checkout can open.
  var rzpValue, rzpPrev = null;
  var rzpProxies = typeof WeakMap === 'function' ? new WeakMap() : null;
  function rzpWrapped(v) {
    if (typeof v !== 'function' || v.__gi) return v;
    var p = rzpProxies && rzpProxies.get(v);
    if (!p) {
      p = wrapRazorpay(v);
      if (rzpProxies) rzpProxies.set(v, p);
    }
    return p;
  }
  function rzpGet() {
    return rzpWrapped(rzpPrev ? rzpPrev.get.call(w) : rzpValue);
  }
  function rzpSet(v) {
    if (!rzpPrev) rzpValue = v;
    else if (rzpPrev.set) rzpPrev.set.call(w, v);
  }
  function installRazorpayHook() {
    if (!instrumentRazorpay) return;
    var desc;
    try { desc = Object.getOwnPropertyDescriptor(w, 'Razorpay'); } catch (e) { return; }
    if (desc && desc.get === rzpGet) return;
    if (desc && desc.configurable === false) return;
    if (desc && (desc.get || desc.set)) {
      rzpPrev = { get: desc.get || function () { return undefined; }, set: desc.set };
    } else {
      rzpPrev = null;
      rzpValue = desc ? desc.value : undefined;
    }
    try {
      Object.defineProperty(w, 'Razorpay', { configurable: true, enumerable: true, get: rzpGet, set: rzpSet });
    } catch (e) {}
  }
  installRazorpayHook();
  if (instrumentRazorpay) {
    d.addEventListener('DOMContentLoaded', installRazorpayHook);
    w.addEventListener('load', installRazorpayHook);
    setTimeout(installRazorpayHook, 1000);
    setTimeout(installRazorpayHook, 5000);
  }

  // ---- Checkout links carry the visitor, so the payment can be linked to the visit: Dodo Payments and Lemon Squeezy
  // as metadata, Stripe Payment Links as client_reference_id, Gumroad as product-link parameters (Gumroad sends them
  // back in its ping). They're tagged as soon as they appear on the page, not just on click, because other scripts
  // may copy the href and navigate before our click handler runs. Sites that open checkout from JavaScript can call
  // gitracker.checkoutUrl(url) to get the tagged address.
  var CHECKOUT_HOSTS = ['dodopayments.com', 'buy.stripe.com', 'lemonsqueezy.com', 'gumroad.com'];
  function checkoutUrl(href) {
    try {
      var u = new URL(href, loc.href);
      var h = u.hostname, att = attribution(), p = u.searchParams;
      if (!att.gi_visitor_id) return String(href);
      var is = function (dom) { return h === dom || h.slice(-dom.length - 1) === '.' + dom; };
      if (is('dodopayments.com')) {
        p.set('metadata_gi_visitor_id', att.gi_visitor_id);
        p.set('metadata_gi_session_id', att.gi_session_id);
      } else if (h === 'buy.stripe.com') {
        p.set('client_reference_id', att.gi_visitor_id);
      } else if (is('lemonsqueezy.com') && u.pathname.indexOf('/checkout') === 0) {
        p.set('checkout[custom][gi_visitor_id]', att.gi_visitor_id);
        p.set('checkout[custom][gi_session_id]', att.gi_session_id);
      } else if (is('gumroad.com') && /\/l\//.test(u.pathname)) {
        p.set('gi_visitor_id', att.gi_visitor_id);
        p.set('gi_session_id', att.gi_session_id);
      } else return String(href);
      return u.toString();
    } catch (e) {
      return String(href);
    }
  }
  function tagCheckoutLink(a) {
    var next = checkoutUrl(a.href);
    if (a.href !== next) a.href = next;
  }
  function tagCheckoutLinks() {
    var links = d.querySelectorAll(CHECKOUT_HOSTS.map(function (h) { return 'a[href*="' + h + '"]'; }).join(','));
    for (var i = 0; i < links.length; i++) tagCheckoutLink(links[i]);
  }
  var tagQueued = false;
  function queueTag() {
    if (tagQueued) return;
    tagQueued = true;
    setTimeout(function () { tagQueued = false; tagCheckoutLinks(); }, 50);
  }
  if (w.MutationObserver) {
    new MutationObserver(queueTag).observe(d.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
  }
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', tagCheckoutLinks);
  else tagCheckoutLinks();
  // Refresh right before a click starts, in case the session id rotated while the page sat idle.
  function onPress(e) {
    installRazorpayHook();
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (a) tagCheckoutLink(a);
  }
  d.addEventListener('pointerdown', onPress, true);
  d.addEventListener('keydown', function (e) { if (e.key === 'Enter') onPress(e); }, true);

  var DOWNLOAD = /\.(pdf|zip|rar|7z|gz|tgz|tar|dmg|pkg|exe|msi|apk|aab|ipa|deb|rpm|csv|xlsx?|docx?|pptx?|odt|ods|txt|rtf|epub|mobi|mp3|wav|flac|mp4|mov|avi|mkv|webm|iso|img)$/i;
  function onClick(e) {
    var el = e.target && e.target.closest ? e.target : null;
    if (!el) return;
    var g = el.closest('[data-gi-goal]');
    if (g) {
      var props = {};
      for (var i = 0; i < g.attributes.length; i++) {
        var at = g.attributes[i];
        if (at.name.indexOf('data-gi-goal-') === 0) props[at.name.slice(13)] = at.value.slice(0, 255);
      }
      goal(g.getAttribute('data-gi-goal'), Object.keys(props).length ? props : undefined);
    }
    var a = el.closest('a[href]');
    if (a) {
      tagCheckoutLink(a);
      try {
        var u = new URL(a.href, loc.href);
        if (!/^https?:$/.test(u.protocol)) return;
        if (trackDownloads && (a.hasAttribute('download') || DOWNLOAD.test(u.pathname))) {
          goal('File download', { file: u.origin + u.pathname });
        } else if (trackOutbound && u.hostname !== loc.hostname && !(domain && u.hostname.slice(-domain.length) === domain)) {
          send('outbound', { n: u.origin + u.pathname }, true);
        }
      } catch (err) {}
    }
  }
  d.addEventListener('click', onClick, true);
  d.addEventListener('auxclick', onClick, true);

  // ---- Shopify: the visitor goes into the cart's attributes, which Shopify copies onto the order (note_attributes).
  if (!cookieless && w.Shopify && w.Shopify.shop && w.fetch) {
    try {
      var att0 = attribution();
      var key = 'gi_cart_' + att0.gi_session_id;
      if (!sessionStorage.getItem(key)) {
        fetch('/cart/update.js', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ attributes: att0 }), credentials: 'same-origin' })
          .then(function () { sessionStorage.setItem(key, '1'); })
          .catch(function () {});
      }
    } catch (e) {}
  }

  // ---- public API
  function api(cmd, a, b, c) {
    if (cmd === 'goal' || cmd === 'track' || cmd === 'event') goal(a, b);
    else if (cmd === 'identify' && a) send('identify', { p: { user_id: a.user_id || a.id, email: a.email, name: a.name, phone: a.phone } });
    else if (cmd === 'pageview') { lastPage = null; pageview(); }
    else if (cmd === '404') goal('404', { path: loc.pathname + hashPath() });
    // gitracker('revenue', 49900, 'INR', { id: 'order_123' }): amount in the smallest unit (paise, cents).
    else if (cmd === 'revenue' && typeof a === 'number') {
      var o = c || {};
      send('revenue', { n: String(b || ''), p: { amount: Math.round(a), id: o.id, email: o.email, name: o.name } }, true);
    }
  }
  // For server-side orders: send these to your backend and put them in the order's notes.
  api.attribution = attribution;
  api.razorpayNotes = attribution;
  api.checkoutUrl = checkoutUrl;
  api.visitorId = function () { return attribution().gi_visitor_id; };
  api.sessionId = function () { return attribution().gi_session_id; };
  w.gitracker = api;

  if (!manual) pageview();
  for (var q = 0; q < queued.length; q++) api.apply(null, queued[q]);
})();
