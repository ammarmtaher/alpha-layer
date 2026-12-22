/* Alpha Layer: app.js — bootstrap and hash router (DESIGN.md §2, §4, §6, §7).
 *
 * - Creates the store with the localStorage adapter; falls back to memory with a visible banner.
 * - Runs the 60 s sweep tick; reloads on the `storage` event so two tabs stay in sync.
 * - Routes the hash to AL.ui.kid.render / AL.ui.parent.render(root, route, ctx),
 *   with ctx = { store, navigate(hash), common: AL.ui.common }.
 *
 * Routes (§7) and the `route` object each render() receives:
 *   #/setup                        { area: 'setup',  screen: 'setup' }                   -> AL.ui.parent
 *   #/kids                         { area: 'kid',    screen: 'picker' }                  -> AL.ui.kid   (K1)
 *   #/kid/<id>                     { area: 'kid',    screen: 'today', kidId }            -> AL.ui.kid   (K2, K4 overlay)
 *   #/kid/<id>/timer/<sessionId>   { area: 'kid',    screen: 'timer', kidId, sessionId } -> AL.ui.kid   (K3)
 *   #/kid/<id>/shop                { area: 'kid',    screen: 'shop',  kidId }            -> AL.ui.kid   (K5)
 *   #/parent                       { area: 'parent', screen: 'parent', section: null }   -> AL.ui.parent (PIN, then P1)
 *   #/parent/<section>             { area: 'parent', screen: 'parent', section }         -> AL.ui.parent (P2..P6)
 *  Every route object also has `hash` (the normalised hash, e.g. '#/kid/kid_x').
 *  Ids and sections are URI-decoded. Unknown hashes go to #/kids.
 *  #/setup is forced while !store.isSetUp() (this includes loadProblem() being set).
 *
 * Render lifecycle:
 *  - Every render gets a fresh, empty `root` element (a child of #app). The previous root is removed
 *    from the document, so a stale subscriber or tick can check `root.isConnected` and stop.
 *  - If render() returns a function, app.js calls it before the next render (cleanup hook).
 *  - Any open confirmDialog is closed (resolves false) on every route change.
 *  - app.js does not re-render on store changes: UI files subscribe themselves (§7).
 */
(function (win) {
  'use strict';
  var doc = win.document;
  var AL = win.AL || {};
  var appEl = doc.getElementById('app');

  function fatal(text) {
    appEl.textContent = '';
    var p = doc.createElement('p');
    p.className = 'al-fatal';
    p.textContent = text;
    appEl.appendChild(p);
  }

  if (!AL.store || !AL.ui || !AL.ui.common) {
    fatal('Alpha Layer could not start: some of its files are missing. Re-copy the whole folder.');
    return;
  }
  var common = AL.ui.common;
  var el = common.el;

  // ------------------------------------------------------------ store bootstrap

  var memoryOnly = false;
  var store = null;
  var adapter = AL.store.localStorageAdapter(win);
  if (adapter) {
    try { store = AL.store.createStore({ storage: adapter }); } catch (e) { store = null; }
  }
  if (!store) {
    memoryOnly = true;
    store = AL.store.createStore({ storage: AL.store.memoryStorageAdapter() });
  }

  // ------------------------------------------------------------ layout

  appEl.textContent = '';
  if (memoryOnly) {
    appEl.appendChild(el('div', { class: 'al-banner al-banner-warn', role: 'alert' },
      '⚠️ Data won\'t be saved. Export regularly.'));
  }
  var screenHost = el('div', { class: 'al-screen-host' });
  appEl.appendChild(screenHost);

  // ------------------------------------------------------------ routing

  function normalise(hash) {
    var h = String(hash || '').trim();
    if (h.charAt(0) === '#') h = h.slice(1);
    if (h.charAt(0) !== '/') h = '/' + h;
    h = h.replace(/\/+$/, '');
    return '#' + (h || '/');
  }

  function dec(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }

  /** Parses a hash into a route object, or null when it matches no route. */
  function parse(hash) {
    var parts = normalise(hash).slice(2).split('/').filter(function (p) { return p !== ''; }).map(dec);
    var h = normalise(hash);
    if (parts.length === 1 && parts[0] === 'setup') return { hash: h, area: 'setup', screen: 'setup' };
    if (parts.length === 1 && parts[0] === 'kids') return { hash: h, area: 'kid', screen: 'picker' };
    if (parts[0] === 'kid' && parts.length >= 2) {
      var kidId = parts[1];
      if (parts.length === 2) return { hash: h, area: 'kid', screen: 'today', kidId: kidId };
      if (parts.length === 3 && parts[2] === 'shop') return { hash: h, area: 'kid', screen: 'shop', kidId: kidId };
      if (parts.length === 4 && parts[2] === 'timer') {
        return { hash: h, area: 'kid', screen: 'timer', kidId: kidId, sessionId: parts[3] };
      }
      return null;
    }
    if (parts[0] === 'parent' && parts.length <= 2) {
      return { hash: h, area: 'parent', screen: 'parent', section: parts.length === 2 ? parts[1] : null };
    }
    return null;
  }

  function currentHash() { return normalise(win.location.hash || '#/'); }

  /** Changes the hash without adding a history entry, then renders. */
  function redirect(hash) {
    var h = normalise(hash);
    try { win.history.replaceState(null, '', h); } catch (e) { win.location.replace(h); return; }
    render(parse(h));
  }

  function navigate(hash) {
    var h = normalise(hash);
    if (h === currentHash()) { route(); return; } // same hash: no hashchange event, so re-render
    win.location.hash = h;                         // hashchange -> route()
  }

  var ctx = { store: store, navigate: navigate, common: common };

  /**
   * Decides where the current hash goes. `fromOutside` is true on page load and after another tab
   * changed the data: then a set-up app leaves #/setup for #/kids (this tab's own setup flow is
   * left alone, because setup review steps run after setupInitial).
   */
  function route(fromOutside) {
    var h = currentHash();
    var r = parse(h);
    if (!store.isSetUp()) {
      if (!r || r.area !== 'setup') { redirect('#/setup'); return; }
    } else if (!r || h === '#/' || (fromOutside && r.area === 'setup')) {
      redirect('#/kids'); return;
    }
    render(r);
  }

  var cleanup = null;
  var currentRoot = null;

  function render(r) {
    common.closeDialogs();
    if (typeof cleanup === 'function') {
      try { cleanup(); } catch (e) { win.console.error(e); }
    }
    cleanup = null;
    if (currentRoot && currentRoot.parentNode) currentRoot.parentNode.removeChild(currentRoot);

    var root = el('div', { class: 'al-screen al-screen-' + r.area, dataset: { screen: r.screen } });
    currentRoot = root;
    screenHost.appendChild(root);
    win.scrollTo(0, 0);

    var mod = r.area === 'kid' ? AL.ui.kid : AL.ui.parent;
    if (!mod || typeof mod.render !== 'function') { placeholder(root, r); return; }
    try {
      var ret = mod.render(root, r, ctx);
      if (typeof ret === 'function') cleanup = ret;
    } catch (e) {
      win.console.error(e);
      root.textContent = '';
      root.appendChild(el('div', { class: 'al-placeholder' }, [
        el('div', { class: 'al-placeholder-emoji', 'aria-hidden': 'true' }, '😕'),
        el('h1', null, 'Something went wrong'),
        el('p', null, 'This screen could not be shown.'),
        el('button', { type: 'button', class: 'btn btn-primary', onclick: function () { navigate('#/kids'); } }, 'Back to start')
      ]));
    }
  }

  /** Shown when kid.js / parent.js isn't loaded yet. */
  function placeholder(root, r) {
    var what = r.area === 'kid' ? 'Kid screens' : (r.area === 'setup' ? 'Setup' : 'Parent screens');
    var buttons = [];
    if (r.area === 'kid' && store.isSetUp()) {
      buttons.push(el('button', { type: 'button', class: 'btn btn-secondary', onclick: function () { navigate('#/parent'); } }, 'Parent'));
    }
    if (r.area === 'parent' && store.isSetUp()) {
      buttons.push(el('button', { type: 'button', class: 'btn btn-secondary', onclick: function () { navigate('#/kids'); } }, 'Back to kids'));
    }
    root.appendChild(el('div', { class: 'al-placeholder' }, [
      el('div', { class: 'al-placeholder-emoji', 'aria-hidden': 'true' }, '🚧'),
      el('h1', null, what + ' coming soon'),
      el('p', null, 'This part of Alpha Layer isn\'t installed yet.'),
      buttons.length ? el('div', { class: 'al-row' }, buttons) : null
    ]));
  }

  win.addEventListener('hashchange', function () { route(false); });

  // ------------------------------------------------------------ sweep tick and multi-tab sync

  var SWEEP_MS = 60000;

  function safe(fn) {
    try { fn(); } catch (e) {
      if (e && e.code) { if (e.code === 'E_STORAGE') common.toast(common.errorText(e, 'parent')); }
      else win.console.error(e);
    }
  }

  win.setInterval(function () { safe(function () { store.sweep(); }); }, SWEEP_MS);

  /** After another tab (or a wake-up) changed the data: reload, and re-route only if setup state changed. */
  function syncFromOutside() {
    var wasSetUp = store.isSetUp();
    safe(function () { store.reload(); });
    if (store.isSetUp() !== wasSetUp) route(true);
  }

  win.addEventListener('storage', function (e) {
    if (memoryOnly) return;
    if (e.key === null || e.key === AL.store.STORAGE_KEY) syncFromOutside();
  });

  doc.addEventListener('visibilitychange', function () {
    if (doc.visibilityState !== 'visible') return;
    syncFromOutside();
    safe(function () { store.sweep(); });
  });

  // ------------------------------------------------------------ start

  route(true);
})(window);
