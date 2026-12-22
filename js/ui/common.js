/* Alpha Layer UI: common.js — AL.ui.common, shared helpers for kid.js, parent.js and app.js (DESIGN.md §2, §7).
 * Classic script, browser only. Reads no globals at load time except `window`.
 *
 * API
 *   el(tag, attrs, children)            -> Element
 *   pinPad(opts)                        -> Element (with .reset(), .setMessage(text))
 *   toast(msg)                          -> void
 *   confirmDialog({message, okLabel, cancelLabel, defaultCancel}) -> Promise<boolean>
 *   closeDialogs()                      -> void (every open confirmDialog resolves false)
 *   errorText(code, audience)           -> string ('kid' = the §7 table; 'parent' = message + code)
 *   formatMinutes(minutes)              -> string, e.g. "25 min", "1 h 5 min"
 *   downloadFile(name, text)            -> void (saves a text file, no network)
 *   pickFile()                          -> Promise<string|null> (file text; null if the picker is cancelled)
 */
(function (root) {
  'use strict';
  root.AL = root.AL || {};
  root.AL.ui = root.AL.ui || {};
  var doc = root.document;

  // ---------------------------------------------------------------- el

  /**
   * el(tag, attrs, children)
   *  attrs: plain object (or null).
   *   - class / className: string (or array of strings, falsy entries skipped)
   *   - style: string or object ({fontSize: '20px'} or {'--x': '1'})
   *   - dataset: object -> data-* attributes
   *   - on<event>: function -> addEventListener('<event>') (e.g. onclick, oninput)
   *   - text: string -> textContent (children are still appended after it)
   *   - value, checked, disabled, selected, hidden, multiple, readOnly, required: set as properties
   *   - true -> empty attribute, false / null / undefined -> skipped, anything else -> setAttribute
   *  children: string | number | Node | array (nested) ; null, undefined, false and true are skipped.
   *  Strings always become text nodes (never HTML), so user data is safe to pass in.
   */
  var PROPS = { value: 1, checked: 1, disabled: 1, selected: 1, hidden: 1, multiple: 1, readOnly: 1, required: 1 };

  function el(tag, attrs, children) {
    var node = doc.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (k === 'class' || k === 'className') {
          var c = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
          if (c) node.className = c;
        } else if (k === 'style') {
          if (typeof v === 'string') node.style.cssText = v;
          else if (v) Object.keys(v).forEach(function (p) {
            if (p.indexOf('--') === 0 || p.indexOf('-') > 0) node.style.setProperty(p, v[p]);
            else node.style[p] = v[p];
          });
        } else if (k === 'dataset') {
          if (v) Object.keys(v).forEach(function (d) { node.dataset[d] = v[d]; });
        } else if (k === 'text') {
          if (v !== null && v !== undefined) node.textContent = String(v);
        } else if (/^on/i.test(k)) {
          // Only functions become listeners. Any other on* value is ignored, so a string can
          // never turn into an inline handler.
          if (typeof v === 'function' && k.length > 2) node.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (PROPS[k]) {
          node[k] = v;
        } else if (v === true) {
          node.setAttribute(k, '');
        } else if (v !== false && v !== null && v !== undefined) {
          node.setAttribute(k, String(v));
        }
      });
    }
    append(node, children);
    return node;
  }

  function append(node, c) {
    if (c === null || c === undefined || c === false || c === true) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(node, x); }); return; }
    if (typeof c === 'object' && typeof c.nodeType === 'number') { node.appendChild(c); return; }
    node.appendChild(doc.createTextNode(String(c)));
  }

  // ---------------------------------------------------------------- errorText

  var KID_TEXT = {
    E_TOO_LATE: '🌙 Too late today, try tomorrow',
    E_ACTIVE_SESSION: '⏳ Finish your other block first',
    E_ALREADY_DONE: '✓ Already done today',
    E_FUNDS: '💪 Keep earning!',
    E_PENDING: '⏳ Already asked',
    E_NOT_PLANNED: '🎉 No learning today',
    E_LOCKED: '✋ Wait 30 s',
    E_AUTH: '❌ Wrong PIN',
    E_EXPIRED: '⌛ Time ran out yesterday'
  };
  var KID_OTHER = '😕 Something went wrong, ask a parent';

  // Used for the parent audience when no error message is available.
  var PARENT_TEXT = {
    E_AUTH: 'Wrong PIN',
    E_LOCKED: 'Too many wrong PINs. Wait 30 s.',
    E_NOT_SETUP: 'Not set up yet',
    E_ALREADY_SETUP: 'Already set up',
    E_NOT_FOUND: 'Not found',
    E_STATE: 'This was already changed',
    E_TIMER_RUNNING: 'The timer is still running',
    E_ALREADY_DONE: 'Already done today',
    E_ACTIVE_SESSION: 'A timer is running. Stop it first.',
    E_NOT_PLANNED: 'Not in today\'s plan',
    E_TOO_LATE: 'Too late to start today',
    E_EXPIRED: 'This was from an earlier day',
    E_FUNDS: 'Not enough points',
    E_PENDING: 'Already requested',
    E_INVALID: 'Invalid input',
    E_IMPORT: 'The file could not be imported',
    E_STORAGE: 'Could not save. Export a backup, then free some space.'
  };

  /**
   * errorText(code, audience)
   *  code: an error code string ('E_AUTH'), or an AlphaError / Error object (its .code and .message are used).
   *  audience 'kid' (default): the §7 kid table; unknown codes give "😕 Something went wrong, ask a parent".
   *  audience 'parent': "<message> (<code>)". E_ACTIVE_SESSION always gives "A timer is running. Stop it first."
   */
  function errorText(code, audience) {
    var err = (code && typeof code === 'object') ? code : null;
    var c = err ? err.code : code;
    if (audience === 'parent') {
      if (c === 'E_ACTIVE_SESSION') return PARENT_TEXT.E_ACTIVE_SESSION;
      var msg = (err && err.message && err.message !== c) ? err.message : (PARENT_TEXT[c] || 'Something went wrong');
      return c ? msg + ' (' + c + ')' : msg;
    }
    return Object.prototype.hasOwnProperty.call(KID_TEXT, c) ? KID_TEXT[c] : KID_OTHER;
  }

  // ---------------------------------------------------------------- formatMinutes

  /** formatMinutes(25) -> "25 min"; 60 -> "1 h"; 65 -> "1 h 5 min"; 0 -> "0 min". Rounds to whole minutes. */
  function formatMinutes(minutes) {
    var m = Math.max(0, Math.round(Number(minutes) || 0));
    if (m < 60) return m + ' min';
    var h = Math.floor(m / 60), r = m % 60;
    return h + ' h' + (r ? ' ' + r + ' min' : '');
  }

  // ---------------------------------------------------------------- layers (toast + dialogs)

  function layer(id, cls, attrs) {
    var n = doc.getElementById(id);
    if (!n) {
      n = el('div', Object.assign({ id: id, class: cls }, attrs || {}));
      doc.body.appendChild(n);
    }
    return n;
  }

  // ---------------------------------------------------------------- toast

  var TOAST_MS = 3500;
  var TOAST_MAX = 3;

  /** toast(msg): a short message at the bottom of the screen that disappears by itself. Tap to dismiss. */
  function toast(msg) {
    var region = layer('al-toasts', 'al-toast-region', { role: 'status', 'aria-live': 'polite' });
    var t = el('div', { class: 'al-toast' }, String(msg));
    function remove() { if (t.parentNode) t.parentNode.removeChild(t); }
    t.addEventListener('click', remove);
    region.appendChild(t);
    while (region.children.length > TOAST_MAX) region.removeChild(region.firstChild);
    root.setTimeout(remove, TOAST_MS);
  }

  // ---------------------------------------------------------------- confirmDialog / closeDialogs

  var openDialogs = []; // {node, resolve, prevFocus}

  /**
   * confirmDialog({message, okLabel, cancelLabel, defaultCancel}) -> Promise<boolean>
   *  Resolves true for OK, false for Cancel, Escape, or closeDialogs().
   *  defaultCancel: true makes Cancel the large, focused default (e.g. K3 "Keep going").
   *  Tapping the backdrop does nothing, so a stray tap can't choose either answer.
   */
  function confirmDialog(opts) {
    opts = opts || {};
    var okLabel = opts.okLabel || 'OK';
    var cancelLabel = opts.cancelLabel || 'Cancel';
    var defaultCancel = !!opts.defaultCancel;

    return new Promise(function (resolve) {
      var entry = { node: null, resolve: null, prevFocus: doc.activeElement };
      var msgId = 'al-dlg-msg-' + (openDialogs.length + 1) + '-' + Date.now();

      function finish(value) {
        var i = openDialogs.indexOf(entry);
        if (i < 0) return; // already closed
        openDialogs.splice(i, 1);
        doc.removeEventListener('keydown', onKey, true);
        if (entry.node.parentNode) entry.node.parentNode.removeChild(entry.node);
        if (entry.prevFocus && typeof entry.prevFocus.focus === 'function' && entry.prevFocus.isConnected) {
          try { entry.prevFocus.focus(); } catch (e) { /* ignore */ }
        }
        resolve(value);
      }
      entry.resolve = finish;

      var okBtn = el('button', {
        type: 'button',
        class: ['btn', defaultCancel ? 'btn-secondary' : 'btn-primary', 'al-dialog-ok'],
        onclick: function () { finish(true); }
      }, okLabel);
      var cancelBtn = el('button', {
        type: 'button',
        class: ['btn', defaultCancel ? 'btn-primary btn-big' : 'btn-secondary', 'al-dialog-cancel'],
        onclick: function () { finish(false); }
      }, cancelLabel);

      function onKey(e) {
        if (openDialogs[openDialogs.length - 1] !== entry) return;
        if (e.key === 'Escape') { e.preventDefault(); finish(false); }
        else if (e.key === 'Tab') { // keep focus inside the dialog
          var f = [cancelBtn, okBtn];
          var i = f.indexOf(doc.activeElement);
          e.preventDefault();
          f[(i + (e.shiftKey ? f.length - 1 : 1)) % f.length].focus();
        }
      }

      // Default first: the default button is the first, larger one.
      var buttons = defaultCancel ? [cancelBtn, okBtn] : [okBtn, cancelBtn];
      var box = el('div', { class: 'al-dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': msgId }, [
        el('p', { class: 'al-dialog-message', id: msgId }, opts.message || ''),
        el('div', { class: ['al-dialog-actions', defaultCancel ? 'al-dialog-actions-default-cancel' : ''] }, buttons)
      ]);
      entry.node = el('div', { class: 'al-dialog-backdrop' }, box);
      openDialogs.push(entry);
      doc.body.appendChild(entry.node);
      doc.addEventListener('keydown', onKey, true);
      (defaultCancel ? cancelBtn : okBtn).focus();
    });
  }

  /** closeDialogs(): closes every open confirmDialog; each one's Promise resolves false. */
  function closeDialogs() {
    openDialogs.slice().reverse().forEach(function (d) { d.resolve(false); });
  }

  // ---------------------------------------------------------------- pinPad

  /**
   * pinPad(opts) -> Element
   *  opts:
   *   onSubmit(pin): required. Called with the 4-digit string. May return a value or a Promise.
   *       - returns / resolves false   -> shows the E_AUTH text and clears the digits (e.g. store.verifyPin)
   *       - throws / rejects AlphaError -> shows errorText(err, audience); E_LOCKED starts a live countdown
   *                                        to err.retryAt with every key disabled
   *       - anything else               -> success: digits are cleared, the pad does nothing more
   *   title:        heading text (default 'Parent PIN')
   *   audience:     'kid' (default) or 'parent', for errorText
   *   submitLabel:  default 'OK'
   *   onCancel():   when given, a Cancel button is shown
   *   cancelLabel:  default 'Cancel'
   *   now():        clock for the lockout countdown (pass ctx.store.now); default Date.now
   *  The submit button is disabled until 4 digits are entered, while onSubmit runs, and during a lockout.
   *  Digits, Backspace and Enter on a physical keyboard also work while the pad is on screen.
   *  The returned element has .reset() (clears digits and message) and .setMessage(text).
   */
  var PIN_LEN = 4;

  // Physical keyboard for PIN pads. One document keydown listener is attached only while at least
  // one pad is in the document, and removed when none is. A MutationObserver notices pads being
  // shown (inserted) or removed, so a pad created early and shown later still gets keys. With
  // several pads on screen, only the most recently shown or touched/focused one gets the keys.
  var padInfo = new WeakMap();   // pad element -> {onKey, seq}
  var livePads = [];             // pads currently in the document
  var padSeq = 0;
  var padObserver = null;

  function padsIn(node) {
    var out = [];
    if (!node || node.nodeType !== 1) return out;
    if (padInfo.has(node)) out.push(node);
    if (node.querySelectorAll) {
      Array.prototype.forEach.call(node.querySelectorAll('.pinpad'), function (p) { if (padInfo.has(p)) out.push(p); });
    }
    return out;
  }

  function onPadKey(e) {
    if (openDialogs.length) return; // a confirm dialog is on top
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var best = null, bestSeq = -1;
    livePads = livePads.filter(function (p) { return p.isConnected; });
    livePads.forEach(function (p) {
      if (!p.getClientRects().length) return; // hidden (display: none)
      var info = padInfo.get(p);
      if (info.seq > bestSeq) { best = p; bestSeq = info.seq; }
    });
    if (livePads.length === 0) doc.removeEventListener('keydown', onPadKey);
    if (best) padInfo.get(best).onKey(e);
  }

  function syncPadListener() {
    livePads = livePads.filter(function (p) { return p.isConnected; });
    doc.removeEventListener('keydown', onPadKey);
    if (livePads.length) doc.addEventListener('keydown', onPadKey);
  }

  function onPadMutations(records) {
    var changed = false;
    records.forEach(function (r) {
      Array.prototype.forEach.call(r.addedNodes, function (n) {
        padsIn(n).forEach(function (p) {
          if (!p.isConnected) return;
          padInfo.get(p).seq = ++padSeq;           // most recently shown wins
          if (livePads.indexOf(p) < 0) livePads.push(p);
          changed = true;
        });
      });
      if (r.removedNodes.length) changed = true;
    });
    if (changed) syncPadListener();
  }

  function registerPad(pad, onKey) {
    padInfo.set(pad, { onKey: onKey, seq: 0 });
    function bump() { padInfo.get(pad).seq = ++padSeq; } // touched or focused: this pad gets the keys
    pad.addEventListener('pointerdown', bump);
    pad.addEventListener('focusin', bump);
    if (!padObserver && typeof MutationObserver === 'function') {
      padObserver = new MutationObserver(onPadMutations);
      padObserver.observe(doc.documentElement, { childList: true, subtree: true });
    }
  }

  function pinPad(opts) {
    opts = opts || {};
    if (typeof opts.onSubmit !== 'function') throw new Error('pinPad: opts.onSubmit is required');
    var audience = opts.audience === 'parent' ? 'parent' : 'kid';
    var now = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    var digits = '';
    var busy = false;
    var lockedUntil = 0;
    var lockTimer = null;

    var dots = el('div', { class: 'pinpad-dots', 'aria-hidden': 'true' });
    var live = el('div', { class: 'pinpad-sr', role: 'status', 'aria-live': 'polite' });
    var msg = el('div', { class: 'pinpad-msg', role: 'alert', 'aria-live': 'assertive' });
    var keyButtons = [];

    function key(label, value, cls, aria) {
      var b = el('button', {
        type: 'button', class: ['pinpad-key', cls], 'aria-label': aria || label,
        onclick: function () { press(value); }
      }, label);
      keyButtons.push(b);
      return b;
    }

    var submitBtn = el('button', {
      type: 'button', class: 'btn btn-primary pinpad-submit',
      onclick: function () { submit(); }
    }, opts.submitLabel || 'OK');

    var keys = el('div', { class: 'pinpad-keys' }, [
      key('1', '1'), key('2', '2'), key('3', '3'),
      key('4', '4'), key('5', '5'), key('6', '6'),
      key('7', '7'), key('8', '8'), key('9', '9'),
      key('Clear', 'clear', 'pinpad-key-fn', 'Clear'), key('0', '0'), key('⌫', 'back', 'pinpad-key-fn', 'Delete')
    ]);

    var actions = [submitBtn];
    if (typeof opts.onCancel === 'function') {
      actions.unshift(el('button', {
        type: 'button', class: 'btn btn-secondary pinpad-cancel',
        onclick: function () { opts.onCancel(); }
      }, opts.cancelLabel || 'Cancel'));
    }

    var pad = el('div', { class: 'pinpad', role: 'group', 'aria-label': opts.title || 'Parent PIN' }, [
      el('div', { class: 'pinpad-title' }, opts.title || 'Parent PIN'),
      dots, live, msg, keys,
      el('div', { class: 'pinpad-actions' }, actions)
    ]);

    function locked() { return lockedUntil && now() < lockedUntil; }

    function update() {
      dots.textContent = '';
      for (var i = 0; i < PIN_LEN; i++) {
        dots.appendChild(el('span', { class: ['pinpad-dot', i < digits.length ? 'is-filled' : ''] }));
      }
      live.textContent = digits.length + ' of ' + PIN_LEN + ' digits';
      var lock = !!locked();
      keyButtons.forEach(function (b) { b.disabled = busy || lock; });
      submitBtn.disabled = busy || lock || digits.length !== PIN_LEN;
      pad.classList.toggle('is-busy', busy);
      pad.classList.toggle('is-locked', lock);
    }

    function setMessage(text) { msg.textContent = text || ''; }

    function press(v) {
      if (busy || locked()) return;
      if (v === 'back') digits = digits.slice(0, -1);
      else if (v === 'clear') digits = '';
      else if (digits.length < PIN_LEN) { digits += v; setMessage(''); }
      update();
    }

    function startLock(retryAt) {
      lockedUntil = (typeof retryAt === 'number' && retryAt > now()) ? retryAt : now() + 30000;
      digits = '';
      if (lockTimer) root.clearInterval(lockTimer);
      function tick() {
        if (!pad.isConnected && lockTimer) { root.clearInterval(lockTimer); lockTimer = null; return; }
        var left = Math.ceil((lockedUntil - now()) / 1000);
        if (left <= 0) {
          root.clearInterval(lockTimer); lockTimer = null; lockedUntil = 0;
          setMessage('');
        } else {
          setMessage('✋ Wait ' + left + ' s');
        }
        update();
      }
      tick();
      lockTimer = root.setInterval(tick, 250);
    }

    function fail(err) {
      busy = false;
      digits = '';
      if (err && err.code === 'E_LOCKED') { startLock(err.retryAt); return; }
      if (!err || !err.code) {
        if (root.console) root.console.error(err);
        setMessage(audience === 'parent' ? 'Something went wrong' : KID_OTHER);
      } else {
        setMessage(errorText(err, audience));
      }
      update();
    }

    function submit() {
      if (busy || locked() || digits.length !== PIN_LEN) return;
      var pin = digits;
      busy = true;
      setMessage('');
      update();
      // Let the disabled state paint before the (synchronous) PIN hash runs.
      root.setTimeout(function () {
        var result;
        try { result = opts.onSubmit(pin); } catch (e) { fail(e); return; }
        Promise.resolve(result).then(function (r) {
          if (r === false) { fail({ code: 'E_AUTH', message: 'Wrong PIN' }); return; }
          busy = false; digits = ''; update();
        }, fail);
      }, 0);
    }

    function onKey(e) {
      var t = e.target;
      if (t && t !== pad && !pad.contains(t) && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      if (/^[0-9]$/.test(e.key)) { e.preventDefault(); press(e.key); }
      else if (e.key === 'Backspace') { e.preventDefault(); press('back'); }
      else if (e.key === 'Enter') { e.preventDefault(); submit(); }
    }
    registerPad(pad, onKey);

    pad.reset = function () { digits = ''; setMessage(''); update(); };
    pad.setMessage = setMessage;
    update();
    return pad;
  }

  // ---------------------------------------------------------------- files

  /** downloadFile(name, text): saves text as a file via a blob: URL (no network). */
  function downloadFile(name, text) {
    var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = el('a', { href: url, download: name, style: 'display:none' });
    doc.body.appendChild(a);
    a.click();
    root.setTimeout(function () {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1000);
  }

  /**
   * pickFile() -> Promise<string|null>
   *  Opens the file picker (.json). Resolves with the file's text, or null if the picker is cancelled
   *  (in browsers that report cancel). Rejects if the file can't be read.
   *  Call it from a tap handler so the browser allows the picker to open.
   */
  function pickFile() {
    return new Promise(function (resolve, reject) {
      var input = el('input', { type: 'file', accept: '.json,application/json,text/plain', style: 'display:none' });
      function done() { if (input.parentNode) input.parentNode.removeChild(input); }
      input.addEventListener('change', function () {
        var f = input.files && input.files[0];
        done();
        if (!f) { resolve(null); return; }
        var r = new FileReader();
        r.onload = function () { resolve(String(r.result)); };
        r.onerror = function () { reject(r.error || new Error('Could not read the file')); };
        r.readAsText(f);
      });
      input.addEventListener('cancel', function () { done(); resolve(null); });
      doc.body.appendChild(input);
      input.click();
    });
  }

  root.AL.ui.common = {
    el: el,
    pinPad: pinPad,
    toast: toast,
    confirmDialog: confirmDialog,
    closeDialogs: closeDialogs,
    errorText: errorText,
    formatMinutes: formatMinutes,
    downloadFile: downloadFile,
    pickFile: pickFile
  };
})(typeof self !== 'undefined' ? self : this);
