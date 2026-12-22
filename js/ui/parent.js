/* Alpha Layer UI: parent.js — AL.ui.parent.render(root, route, ctx) (DESIGN.md §6, §7).
 * Classic script, browser only. Uses only ctx.store and ctx.common (no localStorage, AL.util or AL.rules).
 *
 * Routes
 *   {screen:'setup'}                      P0 first run: Set up (PIN twice, kids, plan + links review,
 *                                         rewards review) or Restore from backup; corrupt-data screens;
 *                                         "Already set up" when reached again after setup.
 *   {screen:'parent', section:null}       PIN pad, then P1 Home (pending confirmations, requests, kids)
 *   {screen:'parent', section:'kids'}     P2 Kids & plans (kid edit/activate, weekly blocks, days off)
 *   {screen:'parent', section:'rewards'}  P3 Rewards (+ redemption history and Refund)
 *   {screen:'parent', section:'points'}   P4 Points (ledger, adjustment)
 *   {screen:'parent', section:'review'}   P5 Weekly review
 *   {screen:'parent', section:'settings'} P6 Settings (points rules, milestones, idle minutes, checklist,
 *                                         change PIN, Backup: export / import)
 *   Unknown sections show Home.
 *
 * Parent session (§6): the entered PIN lives only in the module variable `pin` below. It is cleared after
 * parentIdleMinutes with no pointer or key events, on Lock, when leaving the parent area (cleanup), after an
 * import, on E_AUTH / E_LOCKED from any call, and on reload (module state is not persisted). Every action
 * re-checks the idle limit before it uses the PIN, so a tap after the limit locks instead of acting.
 */
(function (win) {
  'use strict';
  var doc = win.document;
  win.AL = win.AL || {};
  win.AL.ui = win.AL.ui || {};

  // ------------------------------------------------------------ module state (memory only)

  var S = null;            // ctx.store
  var C = null;            // ctx.common
  var nav = null;          // ctx.navigate
  var view = null;         // {root, route}
  var pin = null;          // cached parent PIN (never stored anywhere else)
  var lastActivity = 0;    // store clock ms of the last pointer/key event while unlocked
  var idleMinutes = 5;
  var lockNote = '';       // message shown on the PIN pad after an automatic lock
  var busy = false;        // an action is running (double-tap guard)
  var coolUntil = 0;       // performance.now() until which a second tap in the same place is ignored (double-tap guard)
  var coolScope = null;    // where that action happened: screen + wizard step + kid + card index
  var notice = null;       // {text, kind} shown under the header
  var draft = {};          // unsaved form values for the current section
  var draftSection = undefined;
  var sel = { kidId: null, day: null, weekStart: null };
  var later = {};          // session ids the parent pressed "Later" on (shown at the end of the list)
  var wiz = null;          // setup wizard state
  var listening = false;

  var SECTIONS = [
    { id: null, label: 'Home', icon: '🏠' },
    { id: 'kids', label: 'Kids & plans', icon: '🗓️' },
    { id: 'rewards', label: 'Rewards', icon: '🎁' },
    { id: 'points', label: 'Points', icon: '⭐' },
    { id: 'review', label: 'Weekly review', icon: '📊' },
    { id: 'settings', label: 'Settings', icon: '⚙️' }
  ];
  var AVATARS = ['🦊', '🐼', '🐯', '🦁', '🐸', '🐵', '🐨', '🐰', '🦄', '🐙', '🦖', '🐬', '🦉', '🐝', '🚀', '⚽'];
  var WD = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
  var WD_LONG = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
  var DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var SUBJECTS = [['math', 'Math'], ['english', 'English'], ['other', 'Other']];
  var LINKS = {
    math: [['Khan Academy Math', 'https://www.khanacademy.org/math'], ['Math Academy', 'https://mathacademy.com']],
    english: [['Khan Academy Reading', 'https://www.khanacademy.org/ela'], ['Reading app (type its link)', '']]
  };
  var STATUS = {
    complete: ['✓', 'Complete'], partial: ['◐', 'Partial'], missed: ['✗', 'Missed'],
    pending: ['…', 'Today'], off: ['–', 'Off'], future: ['', '']
  };
  var REVIEW_STEPS = { plan: 1, rewards: 1, done: 1 };

  // ------------------------------------------------------------ small helpers

  function el(tag, attrs, children) { return C.el(tag, attrs, children); }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function now() { return S && typeof S.now === 'function' ? S.now() : Date.now(); }

  function btn(label, onclick, cls, extra) {
    return el('button', Object.assign({ type: 'button', class: ['btn', cls || 'btn-secondary'], onclick: onclick }, extra || {}), label);
  }

  function toInt(v) {
    var s = String(v === undefined || v === null ? '' : v).trim();
    return /^[-+]?\d+$/.test(s) ? parseInt(s, 10) : NaN;
  }

  function parseDate(ds) { var p = ds.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function fmtDate(ds) {
    var d = parseDate(ds);
    return DAY_NAMES[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()];
  }
  function fmtDateLong(ds) { return fmtDate(ds) + ' ' + parseDate(ds).getFullYear(); }
  function fmtIso(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return DAY_NAMES[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()];
  }
  function fmtTime(ms) {
    var d = new Date(ms);
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }
  function signed(n) { return (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n); }

  function kidsById(st) { var m = {}; st.kids.forEach(function (k) { m[k.id] = k; }); return m; }
  function kidName(k) { return k ? (k.avatar + ' ' + k.name) : 'Unknown kid'; }

  /** A text/number input bound to draft[group][key]. data-k lets a repaint restore focus. */
  function input(key, value, onval, attrs) {
    return el('input', Object.assign({
      type: 'text', value: value === undefined || value === null ? '' : String(value),
      dataset: { k: key },
      oninput: function (e) { onval(e.target.value); }
    }, attrs || {}));
  }

  function field(label, control, hint) {
    return el('label', { class: 'par-field' }, [
      el('span', { class: 'par-field-label' }, label),
      control,
      hint ? el('span', { class: 'par-field-hint' }, hint) : null
    ]);
  }

  function setNotice(text, kind) {
    notice = text ? { text: text, kind: kind || 'error' } : null;
    var n = view && view.root.querySelector('.par-notice');
    if (n) { n.textContent = notice ? notice.text : ''; n.className = 'par-notice' + (notice ? ' par-notice-' + notice.kind : ''); }
  }

  function showError(e) {
    if (!e || !e.code) {
      if (win.console) win.console.error(e);
      setNotice('Something went wrong. Please try again.');
      C.toast('Something went wrong');
      return;
    }
    var text = C.errorText(e, 'parent');
    setNotice(text);
    C.toast(text);
  }

  // ------------------------------------------------------------ parent session (PIN cache + idle)

  function idleMs() { return Math.max(1, idleMinutes) * 60000; }
  function expired() { return pin !== null && now() - lastActivity >= idleMs(); }

  /** The cached PIN, or null (locked). Locks first if the idle limit has passed. */
  function getPin() {
    if (pin === null) return null;
    if (expired()) { lock('idle'); return null; }
    return pin;
  }

  function clearPin() {
    pin = null;
    draft = {};
    later = {};
    notice = null;
    busy = false;
    if (wiz && REVIEW_STEPS[wiz.step]) wiz = null;
  }

  /** Locks the parent area and repaints (the PIN pad, or "Already set up" in setup). */
  function lock(reason) {
    var had = pin !== null;
    clearPin();
    if (reason === 'idle') lockNote = had ? 'Locked after ' + idleMinutes + ' min with no activity.' : '';
    else if (reason === 'import') lockNote = 'Data imported. Enter the PIN from the backup file.';
    else if (reason && reason.code) lockNote = C.errorText(reason, 'parent');
    else lockNote = '';
    C.closeDialogs();
    paint();
  }

  function unlock(p) {
    pin = p;
    lastActivity = now();
    lockNote = '';
    notice = null;
    refreshIdleMinutes();
  }

  function refreshIdleMinutes() {
    try {
      var m = S.getState().settings.parentIdleMinutes;
      if (typeof m === 'number' && m >= 1) idleMinutes = m;
    } catch (e) { /* keep the last value */ }
  }

  function onActivity(e) {
    if (pin === null) return;
    if (expired()) {
      // The tap that comes after the idle limit locks; it must not reach a button.
      if (e.type === 'pointerdown' || e.type === 'keydown') { e.preventDefault(); e.stopPropagation(); }
      lock('idle');
      return;
    }
    lastActivity = now();
  }

  function listen() {
    if (listening) return;
    listening = true;
    doc.addEventListener('pointerdown', onActivity, true);
    doc.addEventListener('keydown', onActivity, true);
    doc.addEventListener('visibilitychange', function () { if (doc.visibilityState === 'visible' && expired()) lock('idle'); });
  }

  /**
   * Runs a PIN-protected store call. Re-checks the idle limit, guards double taps, shows errors.
   * fn(pin) does the store call(s). Returns true on success.
   */
  /** True for a short moment after an action: the second tap of a double tap must not hit the item
   *  that moved into the place of the one just confirmed or approved. */
  /** The place a button belongs to: the same card (or setup step) on the same screen. A repaint keeps
   *  the place, so the card that slides into a confirmed card's spot is still guarded; another card,
   *  another wizard step, kid, section or screen is not. */
  function scopeOf(button) {
    if (!button || !view || typeof button.closest !== 'function') return null;
    var box = button.closest('.par-card, .par-setup');
    var all = Array.prototype.slice.call(view.root.querySelectorAll('.par-card, .par-setup'));
    return [view.route.hash, wiz ? wiz.step : '', sel.kidId || '', all.indexOf(box)].join('|');
  }
  function cooling(button) { return perfNow() < coolUntil && coolScope !== null && scopeOf(button) === coolScope; }
  function cool(scope) { coolScope = scope; coolUntil = perfNow() + 450; }
  function resetCool() { coolUntil = 0; coolScope = null; }
  function perfNow() { return (win.performance && win.performance.now) ? win.performance.now() : Date.now(); }

  function act(button, fn, okMsg) {
    if (busy || cooling(button)) return false;
    var scope = scopeOf(button);
    var p = getPin();
    if (p === null) return false;
    busy = true;
    if (button) button.disabled = true;
    setNotice('');
    try {
      fn(p);
      busy = false;
      cool(scope);
      if (okMsg) C.toast(okMsg);
      return true;
    } catch (e) {
      busy = false;
      if (e && (e.code === 'E_AUTH' || e.code === 'E_LOCKED')) { lock(e); return false; }
      showError(e);
      return false;
    } finally {
      busy = false;
      if (button && button.isConnected) button.disabled = false;
    }
  }

  /** Asks first (confirmDialog), then act(). Blocks other actions while the dialog is open. */
  function confirmThen(button, opts, fn, okMsg, noCool) {
    if (busy || (!noCool && cooling(button)) || getPin() === null) return;
    busy = true;
    if (button) button.disabled = true;
    C.confirmDialog(opts).then(function (yes) {
      busy = false;
      if (button && button.isConnected) button.disabled = false;
      if (yes) { resetCool(); act(button, fn, okMsg); }
    });
  }

  // ------------------------------------------------------------ painting

  function paint() {
    if (!view || !view.root.isConnected) return;
    var root = view.root;
    var ae = doc.activeElement;
    var focusKey = ae && root.contains(ae) && ae.dataset ? ae.dataset.k : null;
    var selStart = null, selEnd = null;
    try { selStart = ae.selectionStart; selEnd = ae.selectionEnd; } catch (e) { /* not a text field */ }
    var sy = win.scrollY;

    root.textContent = '';
    try {
      if (view.route.screen === 'setup') paintSetup(root);
      else paintParent(root);
    } catch (e) {
      if (win.console) win.console.error(e);
      root.textContent = '';
      root.appendChild(el('div', { class: 'par-center' }, [
        el('h1', null, 'Something went wrong'),
        el('p', { class: 'al-muted' }, e && e.code ? C.errorText(e, 'parent') : 'This screen could not be shown.'),
        btn('Back to kids', function () { nav('#/kids'); }, 'btn-primary')
      ]));
    }

    if (focusKey) {
      var all = root.querySelectorAll('[data-k]');
      for (var i = 0; i < all.length; i++) {
        if (all[i].dataset.k === focusKey) {
          all[i].focus();
          try { if (selStart !== null) all[i].setSelectionRange(selStart, selEnd); } catch (e2) { /* number inputs */ }
          break;
        }
      }
    }
    if (Math.abs(win.scrollY - sy) > 1) win.scrollTo(0, sy);
  }

  /** A cheap signature of what can change without a store write (timers ending, the date). */
  function liveSig() {
    try {
      var s = S.today();
      if (view && view.route.screen === 'parent' && pin !== null && !view.route.section) {
        s += '|' + S.pendingConfirmations().map(function (x) { return x.id; }).join(',');
        S.getState().kids.forEach(function (k) { var a = S.activeSession(k.id); s += '|' + (a ? a.id : ''); });
      }
      return s;
    } catch (e) { return ''; }
  }

  // ------------------------------------------------------------ setup (P0)

  function paintSetup(root) {
    var setUp = S.isSetUp();
    var problem = S.loadProblem();
    if (!setUp && problem === 'corrupt_kept') { paintCorruptKept(root); return; }
    if (setUp && !(wiz && REVIEW_STEPS[wiz.step] && pin !== null)) { wiz = null; paintAlreadySetUp(root); return; }
    if (!setUp && wiz && REVIEW_STEPS[wiz.step]) wiz = null; // data was wiped elsewhere
    if (!wiz) wiz = { step: 'start', msg: '' };

    var box = el('div', { class: 'par-setup' });
    root.appendChild(box);
    var steps = { start: setupStart, pin1: setupPin, pin2: setupPin, kids: setupKids, plan: setupPlan, rewards: setupRewards, done: setupDone };
    (steps[wiz.step] || setupStart)(box, problem);
  }

  function setupHeader(box, title, stepNo) {
    box.appendChild(el('div', { class: 'par-setup-head' }, [
      el('div', { class: 'par-setup-logo', 'aria-hidden': 'true' }, '🌟'),
      el('h1', null, title),
      stepNo ? el('p', { class: 'par-steps al-muted' }, 'Step ' + stepNo + ' of 5') : null
    ]));
    if (wiz.msg) box.appendChild(el('p', { class: 'par-notice par-notice-error', role: 'alert' }, wiz.msg));
  }

  function go(step, msg) { wiz.step = step; wiz.msg = msg || ''; paint(); }

  function paintCorruptKept(root) {
    root.appendChild(el('div', { class: 'par-setup' }, [
      el('div', { class: 'par-setup-head' }, [
        el('div', { class: 'par-setup-logo', 'aria-hidden': 'true' }, '⚠️'),
        el('h1', null, 'Saved data couldn\'t be read'),
        el('p', null, 'The saved data is damaged, and there is no room to keep a safe copy of it. ' +
          'Download the raw data and keep the file, then ask for help to recover it.')
      ]),
      el('div', { class: 'par-choices' }, [
        btn('⬇️ Download raw data', function () {
          var raw = S.corruptData();
          if (raw === null || raw === undefined) { C.toast('There is no raw data to download'); return; }
          C.downloadFile('alpha-layer-raw-' + S.today() + '.txt', String(raw));
        }, 'btn-primary btn-big')
      ])
    ]));
  }

  function paintAlreadySetUp(root) {
    root.appendChild(el('div', { class: 'par-setup' }, [
      el('div', { class: 'par-setup-head' }, [
        el('div', { class: 'par-setup-logo', 'aria-hidden': 'true' }, '✅'),
        el('h1', null, 'Already set up'),
        el('p', { class: 'al-muted' }, 'Alpha Layer is set up on this device. Change kids, plans and rewards in the parent area.')
      ]),
      el('div', { class: 'par-choices' }, [
        btn('🔒 Go to Parent', function () { nav('#/parent'); }, 'btn-primary btn-big'),
        btn('Back to kids', function () { nav('#/kids'); }, 'btn-secondary btn-big')
      ])
    ]));
  }

  function setupStart(box, problem) {
    setupHeader(box, 'Welcome to Alpha Layer');
    if (problem === 'corrupt') {
      box.appendChild(el('p', { class: 'par-notice par-notice-warn', role: 'alert' },
        'Saved data couldn\'t be read. Restore a backup file or start over.'));
    } else {
      box.appendChild(el('p', { class: 'par-lead' },
        'Kids start a learning block, a timer runs, and a parent confirms it with a PIN. Confirmed blocks earn points for rewards.'));
    }
    var restoreBtn = btn('📂 Restore from backup', function () {
      if (busy) return;
      C.pickFile().then(function (text) {
        if (text === null || text === undefined) return;
        busy = true;
        try {
          S.restoreBackup(text);
          busy = false;
          wiz = null;
          C.toast('Backup restored. Use the PIN from the backup.');
          nav('#/parent');
        } catch (e) {
          busy = false;
          wiz.msg = C.errorText(e, 'parent');
          paint();
        }
      }, function (e) { wiz.msg = 'The file could not be read' + (e && e.message ? ': ' + e.message : ''); paint(); });
    }, 'btn-secondary btn-big');
    box.appendChild(el('div', { class: 'par-choices' }, [
      btn('✨ Set up', function () { wiz.kids = null; go('pin1'); }, 'btn-primary btn-big'),
      restoreBtn
    ]));
    box.appendChild(el('p', { class: 'al-muted par-center-text' },
      'Restore loads a file saved with Export on this or another device. It brings its own PIN.'));
  }

  function setupPin(box) {
    var first = wiz.step === 'pin1';
    setupHeader(box, first ? 'Choose a parent PIN' : 'Enter the PIN again', first ? 1 : 2);
    box.appendChild(el('p', { class: 'par-lead' }, first
      ? 'Pick 4 digits the kids don\'t know. You need it to confirm blocks and open the parent area.'
      : 'Type the same 4 digits to make sure.'));
    box.appendChild(C.pinPad({
      title: first ? 'New PIN' : 'Repeat PIN',
      audience: 'parent',
      submitLabel: first ? 'Next' : 'Confirm',
      cancelLabel: 'Back',
      now: S.now,
      onCancel: function () { go(first ? 'start' : 'pin1'); },
      onSubmit: function (p) {
        if (first) { wiz.pin1 = p; go('pin2'); return; }
        if (p !== wiz.pin1) { wiz.pin1 = null; go('pin1', 'The PINs didn\'t match. Please choose it again.'); return; }
        wiz.newPin = p;
        wiz.pin1 = null;
        go('kids');
      }
    }));
  }

  function newKidDraft() { return { name: '', avatar: AVATARS[0], age: '8' }; }

  function avatarPicker(key, current, onpick) {
    return el('div', { class: 'par-avatars', role: 'radiogroup', 'aria-label': 'Avatar' }, AVATARS.map(function (a) {
      return el('button', {
        type: 'button', class: ['par-avatar', a === current ? 'is-on' : ''], role: 'radio',
        'aria-checked': a === current ? 'true' : 'false', 'aria-label': 'Avatar ' + a, dataset: { k: key + ':' + a },
        onclick: function () { onpick(a); }
      }, a);
    }));
  }

  function kidFields(prefix, k, onchange) {
    return [
      field('Name', input(prefix + ':name', k.name, function (v) { k.name = v; }, { maxlength: '30', autocomplete: 'off', placeholder: 'First name' })),
      field('Age', input(prefix + ':age', k.age, function (v) { k.age = v; }, { type: 'number', min: '3', max: '18', inputmode: 'numeric', class: 'par-num' })),
      el('div', { class: 'par-field' }, [
        el('span', { class: 'par-field-label' }, 'Avatar'),
        avatarPicker(prefix + ':av', k.avatar, function (a) { k.avatar = a; onchange(); })
      ])
    ];
  }

  function kidInputError(k) {
    var name = String(k.name || '').trim();
    if (!name) return 'Each kid needs a name.';
    if (name.length > 30) return 'Names can be up to 30 characters.';
    var age = toInt(k.age);
    if (!(age >= 3 && age <= 18)) return 'Age must be a whole number from 3 to 18.';
    return null;
  }

  function setupKids(box) {
    if (!wiz.kids) wiz.kids = [newKidDraft()];
    setupHeader(box, 'Who is learning?', 3);
    box.appendChild(el('p', { class: 'par-lead' }, 'Add each kid. You can add more or change them later.'));
    wiz.kids.forEach(function (k, i) {
      box.appendChild(el('div', { class: 'al-card par-card par-kid-form' }, [
        el('div', { class: 'par-card-head' }, [
          el('h2', null, (k.avatar || '') + ' Kid ' + (i + 1)),
          wiz.kids.length > 1 ? btn('Remove', function () { wiz.kids.splice(i, 1); paint(); }, 'btn-danger') : null
        ]),
        kidFields('wk' + i, k, paint)
      ]));
    });
    box.appendChild(el('div', { class: 'par-actions' }, [
      btn('➕ Add another kid', function () { wiz.kids.push(newKidDraft()); paint(); }, 'btn-secondary'),
      btn('Back', function () { wiz.newPin = null; go('pin1'); }, 'btn-secondary'),
      btn('Create', function (e) {
        if (busy) return;
        for (var i = 0; i < wiz.kids.length; i++) {
          var err = kidInputError(wiz.kids[i]);
          if (err) { wiz.msg = 'Kid ' + (i + 1) + ': ' + err; paint(); return; }
        }
        busy = true;
        e.currentTarget.disabled = true;
        var newPin = wiz.newPin;
        // Move to the review step before the call: the store notifies (and we repaint) inside setupInitial.
        wiz.step = 'plan'; wiz.msg = '';
        unlock(newPin);
        try {
          S.setupInitial({
            pin: newPin,
            kids: wiz.kids.map(function (k) { return { name: String(k.name).trim(), avatar: k.avatar, age: toInt(k.age) }; })
          });
          busy = false;
          wiz.newPin = null;
          paint();
        } catch (ex) {
          busy = false;
          pin = null;
          if (!wiz) wiz = { step: 'start' };
          wiz.step = 'kids';
          wiz.msg = C.errorText(ex, 'parent');
          paint();
        }
      }, 'btn-primary btn-big')
    ]));
  }

  function blockEditor(prefix, b, opts) {
    opts = opts || {};
    var links = LINKS[b.subject] || [];
    return el('div', { class: 'par-block' }, [
      el('div', { class: 'par-block-row' }, [
        opts.fixedSubject ? el('div', { class: 'par-subject-badge par-subj-' + b.subject }, subjectLabel(b.subject))
          : field('Subject', el('select', {
            dataset: { k: prefix + ':subject' },
            onchange: function (e) { b.subject = e.target.value; opts.onchange && opts.onchange(true); }
          }, SUBJECTS.map(function (s) { return el('option', { value: s[0], selected: s[0] === b.subject }, s[1]); }))),
        field('Label', input(prefix + ':label', b.label, function (v) { b.label = v; opts.onchange && opts.onchange(); }, { class: 'par-grow', placeholder: 'e.g. Math (Khan Academy)' })),
        field('Minutes', input(prefix + ':min', b.minutes, function (v) { b.minutes = v; opts.onchange && opts.onchange(); }, { type: 'number', min: '1', max: '180', inputmode: 'numeric', class: 'par-num' })),
        opts.onremove ? btn('✕', opts.onremove, 'btn-danger par-icon-btn', { 'aria-label': 'Remove block', title: 'Remove block' }) : null
      ]),
      field('Link (opens when the kid taps Start)', input(prefix + ':url', b.url, function (v) { b.url = v; opts.onchange && opts.onchange(); }, {
        type: 'url', class: 'par-url', placeholder: 'https://… (leave empty for “Ask a parent to add the link”)', autocomplete: 'off', spellcheck: 'false'
      })),
      links.length ? el('div', { class: 'par-chips' }, links.map(function (l) {
        return btn(l[0], function () {
          b.url = l[1];
          opts.onchange && opts.onchange(true);
          if (!l[1]) {
            var n = view.root.querySelector('[data-k="' + prefix + ':url"]');
            if (n) n.focus();
          }
        }, ['btn-secondary', 'par-chip', b.url === l[1] && l[1] ? 'is-on' : ''].join(' '));
      })) : null
    ]);
  }

  function subjectLabel(s) { var f = SUBJECTS.filter(function (x) { return x[0] === s; })[0]; return f ? f[1] : s; }

  function planBlocksError(list, dayName) {
    for (var i = 0; i < list.length; i++) {
      var b = list[i];
      var where = (dayName ? dayName + ', ' : '') + 'block ' + (i + 1) + ': ';
      if (!String(b.label || '').trim()) return where + 'add a label.';
      var m = toInt(b.minutes);
      if (!(m >= 1 && m <= 180)) return where + 'minutes must be 1–180.';
      var u = String(b.url || '').trim();
      if (u && !/^https?:\/\//i.test(u)) return where + 'the link must start with https:// or http://';
    }
    return null;
  }

  function cleanBlock(b) {
    var out = { subject: b.subject, label: String(b.label).trim(), minutes: toInt(b.minutes), url: String(b.url || '').trim() };
    if (b.id) out.id = b.id;
    return out;
  }

  function setupPlan(box) {
    if (getPin() === null) { wiz = null; paint(); return; }
    var st = S.getState();
    var first = st.kids[0];
    if (!wiz.plan) {
      var v = first ? S.planFor(first.id, S.today()) : null;
      wiz.plan = clone(v ? v.days.mon : []);
    }
    setupHeader(box, 'Learning plan and links', 4);
    box.appendChild(el('p', { class: 'par-lead' },
      'These blocks run Monday to Friday for every kid. Weekends are off. Set the links to the apps your kids use. ' +
      'You can change plans per kid and per day later in “Kids & plans”.'));
    wiz.plan.forEach(function (b, i) {
      box.appendChild(el('div', { class: 'al-card par-card' }, blockEditor('wp' + i, b, { fixedSubject: true, onchange: function (re) { if (re) { wiz.msg = ''; paint(); } } })));
    });
    box.appendChild(el('div', { class: 'par-actions' }, [
      btn('Keep defaults', function () { go('rewards'); }, 'btn-secondary'),
      btn('Save plan', function (e) {
        var err = planBlocksError(wiz.plan);
        if (err) { wiz.msg = err; paint(); return; }
        var blocks = wiz.plan.map(cleanBlock);
        var ok = act(e.currentTarget, function (p) {
          S.getState().kids.forEach(function (k) {
            S.setPlan(p, k.id, { mon: clone(blocks), tue: clone(blocks), wed: clone(blocks), thu: clone(blocks), fri: clone(blocks), sat: [], sun: [] });
          });
        }, 'Plan saved');
        if (ok) go('rewards');
      }, 'btn-primary btn-big')
    ]));
  }

  function setupRewards(box) {
    if (getPin() === null) { wiz = null; paint(); return; }
    if (!wiz.rewards) wiz.rewards = clone(S.getState().rewards);
    setupHeader(box, 'Rewards', 5);
    box.appendChild(el('p', { class: 'par-lead' }, 'Kids spend points on these. Change names and prices to suit your family.'));
    box.appendChild(el('div', { class: 'par-list' }, wiz.rewards.map(function (r, i) { return rewardFields('wr' + i, r); })));
    box.appendChild(el('div', { class: 'par-actions' }, [
      btn('Back', function () { go('plan'); }, 'btn-secondary'),
      btn('Save and finish', function (e) {
        var orig = {};
        S.getState().rewards.forEach(function (r) { orig[r.id] = r; });
        for (var i = 0; i < wiz.rewards.length; i++) {
          var err = rewardError(wiz.rewards[i]);
          if (err) { wiz.msg = err; paint(); return; }
        }
        var ok = act(e.currentTarget, function (p) {
          wiz.rewards.forEach(function (r) {
            var c = cleanReward(r), o = orig[r.id];
            if (!o || o.name !== c.name || o.emoji !== c.emoji || o.price !== c.price || o.active !== c.active) S.upsertReward(p, c);
          });
        });
        if (ok) go('done');
      }, 'btn-primary btn-big')
    ]));
  }

  function setupDone(box) {
    setupHeader(box, 'All set! 🎉');
    var kids = S.getState().kids;
    box.appendChild(el('p', { class: 'par-lead' }, 'Hand the tablet to ' +
      kids.map(function (k) { return k.name; }).join(' and ') + '. Open the parent area with your PIN to confirm blocks.'));
    box.appendChild(el('div', { class: 'par-choices' }, [
      btn('Go to kids', function () { wiz = null; nav('#/kids'); }, 'btn-primary btn-big'),
      btn('Parent home', function () { wiz = null; nav('#/parent'); }, 'btn-secondary btn-big')
    ]));
  }

  // ------------------------------------------------------------ parent area shell

  function paintParent(root) {
    if (!S.isSetUp()) { root.appendChild(el('p', { class: 'par-center' }, 'Not set up yet.')); nav('#/setup'); return; }
    if (getPin() === null) { paintLock(root); return; }
    refreshIdleMinutes();
    var section = view.route.section;
    var known = SECTIONS.some(function (s) { return s.id === section; });
    if (!known) section = null;
    if (draftSection !== section) { draft = {}; draftSection = section; }

    var header = el('header', { class: 'par-header' }, [
      el('div', { class: 'par-header-top' }, [
        el('h1', { class: 'par-title' }, '👪 Parent'),
        el('div', { class: 'par-header-actions' }, [
          btn('🔒 Lock', function () { lock(); }, 'btn-secondary par-lock'),
          btn('← Back to kids', function () { nav('#/kids'); }, 'btn-secondary par-back')
        ])
      ]),
      el('nav', { class: 'par-nav', 'aria-label': 'Parent sections' }, SECTIONS.map(function (s) {
        var on = s.id === section;
        return el('a', {
          class: ['par-tab', on ? 'is-on' : ''], href: '#/parent' + (s.id ? '/' + s.id : ''),
          'aria-current': on ? 'page' : null
        }, [el('span', { 'aria-hidden': 'true' }, s.icon), ' ' + s.label]);
      })),
      el('p', { class: 'par-notice' + (notice ? ' par-notice-' + notice.kind : ''), role: 'alert' }, notice ? notice.text : '')
    ]);
    var main = el('main', { class: 'par-main' });
    root.appendChild(el('div', { class: 'par-shell' }, [header, main]));
    var painters = { kids: paintKids, rewards: paintRewards, points: paintPoints, review: paintReview, settings: paintSettings };
    (painters[section] || paintHome)(main);
  }

  function paintLock(root) {
    root.appendChild(el('div', { class: 'par-lockscreen' }, [
      el('div', { class: 'par-setup-logo', 'aria-hidden': 'true' }, '🔒'),
      el('h1', null, 'Parent area'),
      lockNote ? el('p', { class: 'par-notice par-notice-info', role: 'status' }, lockNote) : null,
      C.pinPad({
        title: 'Enter parent PIN',
        audience: 'parent',
        submitLabel: 'Unlock',
        cancelLabel: 'Back to kids',
        now: S.now,
        onCancel: function () { nav('#/kids'); },
        onSubmit: function (p) {
          var ok = S.verifyPin(p);
          if (ok !== true) return false;
          unlock(p);
          paint();
        }
      })
    ]));
  }

  function card(title, children, extraCls) {
    return el('section', { class: ['al-card', 'par-card', extraCls] }, [title ? el('h2', { class: 'par-card-title' }, title) : null].concat(children));
  }

  function kidPicker(st, opts) {
    opts = opts || {};
    var kids = st.kids;
    if (!sel.kidId || (!kids.some(function (k) { return k.id === sel.kidId; }) && sel.kidId !== '__new')) {
      sel.kidId = kids.length ? (kids.filter(function (k) { return k.active; })[0] || kids[0]).id : null;
    }
    if (sel.kidId === '__new' && !opts.allowNew) sel.kidId = kids.length ? kids[0].id : null;
    var items = kids.map(function (k) {
      var on = k.id === sel.kidId;
      return el('button', {
        type: 'button', class: ['par-kidtab', on ? 'is-on' : '', k.active ? '' : 'is-inactive'], 'aria-pressed': on ? 'true' : 'false',
        onclick: function () { if (sel.kidId !== k.id) { sel.kidId = k.id; paint(); } }
      }, [el('span', { class: 'par-kidtab-av', 'aria-hidden': 'true' }, k.avatar), k.name, k.active ? null : el('span', { class: 'par-tag' }, 'hidden')]);
    });
    if (opts.allowNew) {
      items.push(el('button', {
        type: 'button', class: ['par-kidtab', sel.kidId === '__new' ? 'is-on' : ''],
        onclick: function () { sel.kidId = '__new'; paint(); }
      }, '➕ Add kid'));
    }
    return el('div', { class: 'par-kidtabs', role: 'group', 'aria-label': 'Choose a kid' }, items);
  }

  // ------------------------------------------------------------ P1 Home

  function paintHome(main) {
    var st = S.getState();
    var kids = kidsById(st);

    // Pending confirmations
    var pend = S.pendingConfirmations();
    pend.sort(function (a, b) { return (later[a.id] ? 1 : 0) - (later[b.id] ? 1 : 0); });
    var pendList = pend.length ? el('div', { class: 'par-list' }, pend.map(function (s) {
      var k = kids[s.kidId];
      return el('div', { class: ['par-item', later[s.id] ? 'is-later' : ''], dataset: { session: s.id } }, [
        el('div', { class: 'par-item-main' }, [
          el('div', { class: 'par-item-title' }, [el('span', { class: 'par-big-emoji', 'aria-hidden': 'true' }, k ? k.avatar : '🙂'), ' ', (k ? k.name : '?') + ' · ' + s.label]),
          el('div', { class: 'par-item-sub' }, [
            C.formatMinutes(s.minutes) + ' · timer ended ' + fmtTime(s.timerEndsAt),
            s.confirmRequestedAt ? ' · 🙋 Done pressed' : ' · ran out',
            later[s.id] ? ' · later' : ''
          ])
        ]),
        el('div', { class: 'par-item-actions' }, [
          btn('✓ Confirm', function (e) {
            act(e.currentTarget, function (p) { S.confirmSession(p, s.id); }, 'Confirmed: +' + st.settings.pointsPerBlock + ' for ' + (k ? k.name : 'kid'));
          }, 'btn-success par-confirm'),
          later[s.id] ? null : btn('Later', function (e) { if (busy || cooling(e.currentTarget)) return; var sc = scopeOf(e.currentTarget); later[s.id] = true; cool(sc); paint(); }, 'btn-secondary par-later'),
          btn('↺ Redo', function (e) {
            confirmThen(e.currentTarget, {
              message: 'Redo “' + s.label + '”? ' + (k ? k.name : 'The kid') + ' gets no points for it and can start it again today.',
              okLabel: 'Redo', cancelLabel: 'Keep it waiting', defaultCancel: true
            }, function (p) { S.rejectSession(p, s.id); }, 'Sent back to redo');
          }, 'btn-danger par-redo')
        ])
      ]);
    })) : el('p', { class: 'par-empty' }, 'Nothing waiting. 👍');
    main.appendChild(card('🙋 Waiting for you' + (pend.length ? ' (' + pend.length + ')' : ''), [pendList], 'par-pending'));

    // Redemption requests
    var reds = S.pendingRedemptions();
    var redList = reds.length ? el('div', { class: 'par-list' }, reds.map(function (r) {
      var k = kids[r.kidId];
      var bal = S.balance(r.kidId);
      return el('div', { class: 'par-item', dataset: { redemption: r.id } }, [
        el('div', { class: 'par-item-main' }, [
          el('div', { class: 'par-item-title' }, [el('span', { class: 'par-big-emoji', 'aria-hidden': 'true' }, k ? k.avatar : '🙂'), ' ', (k ? k.name : '?') + ' wants ' + r.rewardName]),
          el('div', { class: 'par-item-sub' }, r.price + ' points · balance ' + bal + (bal < r.price ? ' (not enough)' : '') + ' · asked ' + fmtIso(r.createdAt))
        ]),
        el('div', { class: 'par-item-actions' }, [
          btn('✓ Approve', function (e) {
            act(e.currentTarget, function (p) { S.approveRedemption(p, r.id); }, 'Approved: −' + r.price);
          }, 'btn-success par-approve'),
          btn('Deny', function (e) {
            act(e.currentTarget, function (p) { S.denyRedemption(p, r.id); }, 'Denied');
          }, 'btn-danger par-deny')
        ])
      ]);
    })) : el('p', { class: 'par-empty' }, 'No reward requests.');
    main.appendChild(card('🎁 Reward requests' + (reds.length ? ' (' + reds.length + ')' : ''), [redList], 'par-requests'));

    // Kids overview
    var kidCards = st.kids.filter(function (k) { return k.active; }).map(function (k) {
      var tv = S.todayView(k.id), sk = S.computeStreak(k.id), run = S.activeSession(k.id);
      var done = tv.blocks.filter(function (b) { return b.status === 'done'; }).length;
      return el('div', { class: 'par-kidsum' }, [
        el('div', { class: 'par-kidsum-av', 'aria-hidden': 'true' }, k.avatar),
        el('div', { class: 'par-kidsum-body' }, [
          el('div', { class: 'par-kidsum-name' }, k.name),
          el('div', { class: 'par-kidsum-stats' }, [
            el('span', null, '⭐ ' + S.balance(k.id) + ' pts'),
            el('span', null, '🔥 ' + sk.current + ' (best ' + sk.best + ')'),
            el('span', null, tv.plannedToday ? ('Today ' + done + '/' + tv.blocks.length + (tv.allDone ? ' ✓' : '')) : 'No learning today')
          ]),
          run ? el('div', { class: 'par-tag par-tag-run' }, '⏳ ' + run.label + ' running, ends ' + fmtTime(run.timerEndsAt)) : null
        ])
      ]);
    });
    main.appendChild(card('👧 Kids today', [kidCards.length ? el('div', { class: 'par-kidsums' }, kidCards) : el('p', { class: 'par-empty' }, 'No active kids.')]));
  }

  // ------------------------------------------------------------ P2 Kids & plans

  function paintKids(main) {
    var st = S.getState();
    main.appendChild(kidPicker(st, { allowNew: true }));
    if (sel.kidId === '__new' || !sel.kidId) { paintAddKid(main); return; }
    var kid = st.kids.filter(function (k) { return k.id === sel.kidId; })[0];
    var today = S.today();

    // Kid details
    draft.kid = draft.kid || {};
    var kd = draft.kid[kid.id] || (draft.kid[kid.id] = { name: kid.name, avatar: kid.avatar, age: String(kid.age) });
    main.appendChild(card(kid.avatar + ' ' + kid.name + (kid.active ? '' : ' (hidden from kids)'), [
      el('div', { class: 'par-form-grid' }, kidFields('kd:' + kid.id, kd, paint)),
      el('div', { class: 'par-actions' }, [
        btn('Save details', function (e) {
          var err = kidInputError(kd);
          if (err) { setNotice(err); return; }
          if (act(e.currentTarget, function (p) { S.updateKid(p, kid.id, { name: String(kd.name).trim(), avatar: kd.avatar, age: toInt(kd.age) }); }, 'Saved')) {
            delete draft.kid[kid.id]; paint();
          }
        }, 'btn-primary par-save-kid'),
        kid.active
          ? btn('Hide from kids', function (e) {
            confirmThen(e.currentTarget, { message: 'Hide ' + kid.name + ' from the kids screen? History and points are kept.', okLabel: 'Hide', defaultCancel: true },
              function (p) { S.setKidActive(p, kid.id, false); }, kid.name + ' is hidden');
          }, 'btn-danger')
          : btn('Show to kids again', function (e) { act(e.currentTarget, function (p) { S.setKidActive(p, kid.id, true); }, kid.name + ' is back'); }, 'btn-secondary')
      ])
    ]));

    paintPlanEditor(main, kid, today);
    paintDaysOff(main, kid, today);
  }

  function paintAddKid(main) {
    var nk = draft.newKid || (draft.newKid = newKidDraft());
    main.appendChild(card('➕ Add a kid', [
      el('div', { class: 'par-form-grid' }, kidFields('nk', nk, paint)),
      el('p', { class: 'al-muted' }, 'A new kid gets the default plan (math and reading, Mon–Fri) from today.'),
      el('div', { class: 'par-actions' }, [
        btn('Add kid', function (e) {
          var err = kidInputError(nk);
          if (err) { setNotice(err); return; }
          var created = null;
          if (act(e.currentTarget, function (p) { created = S.addKid(p, { name: String(nk.name).trim(), avatar: nk.avatar, age: toInt(nk.age) }); }, 'Added')) {
            delete draft.newKid; sel.kidId = created.id; paint();
          }
        }, 'btn-primary par-add-kid')
      ])
    ]));
  }

  function paintPlanEditor(main, kid, today) {
    draft.plan = draft.plan || {};
    var pd = draft.plan[kid.id];
    var version = S.planFor(kid.id, today);
    if (!pd) {
      var empty = {}; S.weekdays().forEach(function (d) { empty[d] = []; });
      pd = draft.plan[kid.id] = { days: clone(version ? version.days : empty), dirty: false };
    }
    if (!sel.day) sel.day = S.weekdayKey(today);
    var day = sel.day;
    var run = S.activeSession(kid.id);
    function changed(re) { if (!pd.dirty) { pd.dirty = true; re = true; } if (re) paint(); }

    var dayTabs = el('div', { class: 'par-daytabs', role: 'group', 'aria-label': 'Weekday' }, S.weekdays().map(function (d) {
      var on = d === day;
      return el('button', {
        type: 'button', class: ['par-daytab', on ? 'is-on' : ''], 'aria-pressed': on ? 'true' : 'false',
        onclick: function () { sel.day = d; paint(); }
      }, [el('span', { class: 'par-daytab-name' }, WD[d]), el('span', { class: 'par-daytab-count' }, pd.days[d].length ? pd.days[d].length + ' ▪' : 'off')]);
    }));

    var blocks = pd.days[day];
    var list = blocks.length ? blocks.map(function (b, i) {
      return el('div', { class: 'par-block-wrap' }, [
        run && b.id && b.id === run.blockId && d2k(today) === day ? el('div', { class: 'par-tag par-tag-run' }, '⏳ Timer running now — keep this block until it ends') : null,
        blockEditor('pl:' + kid.id + ':' + day + ':' + i, b, {
          onchange: changed,
          onremove: function () { blocks.splice(i, 1); changed(true); }
        })
      ]);
    }) : [el('p', { class: 'par-empty' }, WD_LONG[day] + ' is a day off (no blocks).')];

    main.appendChild(card('🗓️ Weekly plan', [
      el('p', { class: 'al-muted' }, 'Changes apply from today (' + fmtDate(today) + '). Past days keep the plan they had' +
        (version ? '; this version started ' + fmtDate(version.effectiveFrom) : '') + '.'),
      run ? el('p', { class: 'par-notice par-notice-info' }, '⏳ ' + kid.name + ' has a timer running (' + run.label + '). Its block can\'t be removed from today until the timer is stopped or ends.') : null,
      dayTabs,
      el('h3', { class: 'par-day-title' }, WD_LONG[day]),
      el('div', { class: 'par-blocks' }, list),
      el('div', { class: 'par-actions' }, [
        btn('➕ Add block', function () {
          blocks.push({ subject: 'math', label: '', minutes: '25', url: '' });
          changed(true);
        }, 'btn-secondary'),
        btn('Copy ' + WD[day] + ' to Mon–Fri', function () {
          ['mon', 'tue', 'wed', 'thu', 'fri'].forEach(function (d) { if (d !== day) pd.days[d] = clone(blocks); });
          changed(true);
          C.toast('Copied ' + WD_LONG[day] + ' to Mon–Fri. Press Save plan to keep it.');
        }, 'btn-secondary par-copy')
      ]),
      el('div', { class: 'par-savebar' + (pd.dirty ? ' is-dirty' : '') }, [
        el('span', { class: 'par-savebar-text' }, pd.dirty ? 'Unsaved changes' : 'No changes'),
        btn('Discard', function () { delete draft.plan[kid.id]; paint(); }, 'btn-secondary', { disabled: !pd.dirty }),
        btn('Save plan', function (e) {
          var err = null;
          S.weekdays().some(function (d) { err = planBlocksError(pd.days[d], WD_LONG[d]); return !!err; });
          if (err) { setNotice(err); return; }
          var days = {};
          S.weekdays().forEach(function (d) { days[d] = pd.days[d].map(cleanBlock); });
          if (act(e.currentTarget, function (p) { S.setPlan(p, kid.id, days); }, 'Plan saved')) { delete draft.plan[kid.id]; paint(); }
        }, 'btn-primary par-save-plan', { disabled: !pd.dirty })
      ])
    ], 'par-plan'));
  }

  function d2k(date) { return S.weekdayKey(date); }

  function paintDaysOff(main, kid, today) {
    var all = S.daysOffFor(kid.id);
    var upcoming = all.filter(function (d) { return S.compareDates(d, today) >= 0; });
    var past = all.length - upcoming.length;
    var isOffToday = upcoming.indexOf(today) >= 0;
    if (draft.dayOff === undefined) draft.dayOff = S.addDays(today, 1);

    main.appendChild(card('🤒 Days off and sick days', [
      el('p', { class: 'al-muted' }, 'A day off has no blocks and doesn\'t break the streak. You can set today or later.'),
      upcoming.length ? el('div', { class: 'par-list' }, upcoming.map(function (d) {
        return el('div', { class: 'par-item' }, [
          el('div', { class: 'par-item-main' }, [el('div', { class: 'par-item-title' }, fmtDateLong(d) + (d === today ? ' (today)' : ''))]),
          el('div', { class: 'par-item-actions' }, [
            btn('Remove', function (e) { act(e.currentTarget, function (p) { S.setDayOff(p, kid.id, d, false); }, 'Day off removed'); }, 'btn-secondary')
          ])
        ]);
      })) : el('p', { class: 'par-empty' }, 'No days off coming up.'),
      past ? el('p', { class: 'al-muted' }, past + ' earlier day' + (past === 1 ? '' : 's') + ' off in the history.') : null,
      el('div', { class: 'par-actions par-actions-left' }, [
        isOffToday ? null : btn('Today is a day off', function (e) {
          confirmThen(e.currentTarget, { message: 'Make today (' + fmtDate(today) + ') a day off for ' + kid.name + '?', okLabel: 'Day off', defaultCancel: true },
            function (p) { S.setDayOff(p, kid.id, today, true); }, 'Today is a day off');
        }, 'btn-secondary par-dayoff-today'),
        field('Date', el('input', {
          type: 'date', value: draft.dayOff, min: today, dataset: { k: 'dayoff' },
          oninput: function (e) { draft.dayOff = e.target.value; }, onchange: function (e) { draft.dayOff = e.target.value; }
        })),
        btn('Add day off', function (e) {
          var d = draft.dayOff;
          if (!S.isValidDate(d)) { setNotice('Choose a date.'); return; }
          if (S.compareDates(d, today) < 0) { setNotice('A day off can only be today or later.'); return; }
          act(e.currentTarget, function (p) { S.setDayOff(p, kid.id, d, true); }, 'Day off added: ' + fmtDate(d));
        }, 'btn-primary par-dayoff-add')
      ])
    ], 'par-daysoff'));
  }

  // ------------------------------------------------------------ P3 Rewards

  function rewardFields(prefix, r) {
    return el('div', { class: 'par-reward-row' }, [
      field('Emoji', input(prefix + ':emoji', r.emoji, function (v) { r.emoji = v; r._dirty = true; }, { class: 'par-emoji-input', maxlength: '8' })),
      field('Name', input(prefix + ':name', r.name, function (v) { r.name = v; r._dirty = true; }, { class: 'par-grow' })),
      field('Price', input(prefix + ':price', r.price, function (v) { r.price = v; r._dirty = true; }, { type: 'number', min: '1', inputmode: 'numeric', class: 'par-num' })),
      el('label', { class: 'par-check' }, [
        el('input', { type: 'checkbox', checked: !!r.active, dataset: { k: prefix + ':active' }, onchange: function (e) { r.active = e.target.checked; r._dirty = true; } }),
        'Active'
      ])
    ]);
  }

  function rewardError(r) {
    if (!String(r.name || '').trim()) return 'Each reward needs a name.';
    var p = toInt(r.price);
    if (!(p >= 1)) return 'Prices must be whole numbers of at least 1.';
    return null;
  }

  function cleanReward(r) {
    var out = { name: String(r.name).trim(), emoji: String(r.emoji || '').trim(), price: toInt(r.price), active: !!r.active };
    if (r.id) out.id = r.id;
    return out;
  }

  function paintRewards(main) {
    var st = S.getState();
    var kids = kidsById(st);
    draft.rw = draft.rw || {};

    var rows = st.rewards.map(function (r) {
      var d = draft.rw[r.id] || (draft.rw[r.id] = { id: r.id, name: r.name, emoji: r.emoji, price: String(r.price), active: r.active });
      return el('div', { class: ['par-item', 'par-reward', r.active ? '' : 'is-inactive'], dataset: { reward: r.id } }, [
        el('div', { class: 'par-reward-edit' }, [
          el('div', { class: 'par-reward-row' }, [
            field('Emoji', input('rw:' + r.id + ':emoji', d.emoji, function (v) { d.emoji = v; }, { class: 'par-emoji-input', maxlength: '8' })),
            field('Name', input('rw:' + r.id + ':name', d.name, function (v) { d.name = v; }, { class: 'par-grow' })),
            field('Price', input('rw:' + r.id + ':price', d.price, function (v) { d.price = v; }, { type: 'number', min: '1', inputmode: 'numeric', class: 'par-num' }))
          ])
        ]),
        el('div', { class: 'par-item-actions' }, [
          btn('Save', function (e) {
            var err = rewardError(d);
            if (err) { setNotice(err); return; }
            var c = cleanReward(d); c.active = r.active;
            if (act(e.currentTarget, function (p) { S.upsertReward(p, c); }, 'Saved')) { delete draft.rw[r.id]; paint(); }
          }, 'btn-primary par-save-reward'),
          btn(r.active ? '✓ Active' : 'Inactive', function (e) {
            act(e.currentTarget, function (p) { S.setRewardActive(p, r.id, !r.active); }, r.active ? r.name + ' hidden from the shop' : r.name + ' is in the shop');
          }, r.active ? 'btn-success par-toggle-reward' : 'btn-secondary par-toggle-reward', { 'aria-pressed': r.active ? 'true' : 'false', title: 'Tap to ' + (r.active ? 'hide from' : 'show in') + ' the shop' })
        ])
      ]);
    });
    main.appendChild(card('🎁 Rewards', [
      el('p', { class: 'al-muted' }, 'Inactive rewards are hidden from the kids\' shop. Pending requests keep the price they were asked at.'),
      el('div', { class: 'par-list' }, rows)
    ], 'par-rewards'));

    var nr = draft.newReward || (draft.newReward = { name: '', emoji: '🎈', price: '20', active: true });
    main.appendChild(card('➕ New reward', [
      rewardFields('nr', nr),
      el('div', { class: 'par-actions' }, [
        btn('Add reward', function (e) {
          var err = rewardError(nr);
          if (err) { setNotice(err); return; }
          if (act(e.currentTarget, function (p) { S.upsertReward(p, cleanReward(nr)); }, 'Reward added')) { delete draft.newReward; paint(); }
        }, 'btn-primary par-add-reward')
      ])
    ]));

    // Redemption history (newest first) with Refund on approved ones.
    var hist = st.redemptions.slice().reverse();
    var STATUS_TEXT = { requested: '⏳ Waiting', approved: '✓ Approved', denied: '✗ Denied', refunded: '↩ Refunded' };
    main.appendChild(card('📜 Request history', [hist.length ? el('div', { class: 'par-list' }, hist.map(function (r) {
      var k = kids[r.kidId];
      return el('div', { class: 'par-item par-item-compact', dataset: { redemption: r.id } }, [
        el('div', { class: 'par-item-main' }, [
          el('div', { class: 'par-item-title' }, kidName(k) + ' · ' + r.rewardName),
          el('div', { class: 'par-item-sub' }, r.price + ' pts · ' + fmtIso(r.createdAt) + ' · ' + (STATUS_TEXT[r.status] || r.status))
        ]),
        r.status === 'approved' ? el('div', { class: 'par-item-actions' }, [
          btn('↩ Refund', function (e) {
            confirmThen(e.currentTarget, { message: 'Give ' + r.price + ' points back to ' + (k ? k.name : 'the kid') + ' for “' + r.rewardName + '”?', okLabel: 'Refund', defaultCancel: true },
              function (p) { S.refundRedemption(p, r.id); }, 'Refunded +' + r.price);
          }, 'btn-secondary par-refund')
        ]) : null
      ]);
    })) : el('p', { class: 'par-empty' }, 'No requests yet.')]));
  }

  // ------------------------------------------------------------ P4 Points

  function ledgerText(e, st) {
    if (e.type === 'block') {
      var s = st.sessions.filter(function (x) { return x.id === e.refId; })[0];
      return '✓ Block' + (s ? ': ' + s.label : '');
    }
    if (e.type === 'full_day_bonus') return '🌟 Full-day bonus';
    if (e.type === 'streak_bonus') { var m = String(e.refId).split(':').pop(); return '🔥 Streak bonus (' + m + ' days)'; }
    if (e.type === 'redemption') return '🎁 Reward: ' + e.note;
    if (e.type === 'refund') return '↩ Refund: ' + e.note;
    if (e.type === 'adjustment') return '✏️ ' + e.note;
    return e.type;
  }

  function paintPoints(main) {
    var st = S.getState();
    main.appendChild(kidPicker(st));
    if (!sel.kidId) { main.appendChild(el('p', { class: 'par-empty' }, 'No kids yet.')); return; }
    var kid = st.kids.filter(function (k) { return k.id === sel.kidId; })[0];
    var bal = S.balance(kid.id), avail = S.availableBalance(kid.id);
    var adj = draft.adj || (draft.adj = { points: '', reason: '' });

    function submit(sign, button) {
      var n = toInt(adj.points);
      if (!(n > 0)) { setNotice('Enter a whole number of points above 0.'); return; }
      if (!String(adj.reason).trim()) { setNotice('A reason is required.'); return; }
      if (act(button, function (p) { S.adjustPoints(p, kid.id, sign * n, String(adj.reason).trim()); }, (sign > 0 ? '+' : '−') + n + ' for ' + kid.name)) {
        delete draft.adj; paint();
      }
    }

    main.appendChild(card(kid.avatar + ' ' + kid.name, [
      el('div', { class: 'par-stats' }, [
        stat('Balance', bal + ' pts'),
        avail !== bal ? stat('Available', avail + ' pts', 'after pending requests') : null
      ]),
      el('h3', null, 'Adjust points'),
      el('div', { class: 'par-form-grid' }, [
        field('Points', input('adj:points', adj.points, function (v) { adj.points = v; }, { type: 'number', min: '1', inputmode: 'numeric', class: 'par-num' })),
        field('Reason (required)', input('adj:reason', adj.reason, function (v) { adj.reason = v; }, { class: 'par-grow', maxlength: '120', placeholder: 'e.g. Helped with extra reading' }))
      ]),
      el('div', { class: 'par-actions par-actions-left' }, [
        btn('➕ Add points', function (e) { submit(1, e.currentTarget); }, 'btn-success par-adj-add'),
        btn('➖ Take away', function (e) { submit(-1, e.currentTarget); }, 'btn-danger par-adj-sub')
      ])
    ]));

    var led = S.ledgerFor(kid.id);
    main.appendChild(card('📒 History', [led.length ? el('table', { class: 'par-ledger' }, [
      el('thead', null, el('tr', null, [el('th', null, 'Date'), el('th', null, 'What'), el('th', { class: 'par-num-cell' }, 'Points')])),
      el('tbody', null, led.map(function (e) {
        return el('tr', null, [
          el('td', null, fmtDate(e.date)),
          el('td', null, ledgerText(e, st)),
          el('td', { class: ['par-num-cell', e.points > 0 ? 'par-pos' : 'par-neg'] }, signed(e.points))
        ]);
      }))
    ]) : el('p', { class: 'par-empty' }, 'No points yet.')]));
  }

  function stat(label, value, sub) {
    return el('div', { class: 'par-stat' }, [
      el('div', { class: 'par-stat-value' }, String(value)),
      el('div', { class: 'par-stat-label' }, label),
      sub ? el('div', { class: 'par-stat-sub' }, sub) : null
    ]);
  }

  // ------------------------------------------------------------ P5 Weekly review

  function paintReview(main) {
    var st = S.getState();
    main.appendChild(kidPicker(st));
    if (!sel.kidId) { main.appendChild(el('p', { class: 'par-empty' }, 'No kids yet.')); return; }
    var kid = st.kids.filter(function (k) { return k.id === sel.kidId; })[0];
    var today = S.today();
    var thisWeek = S.weekStartOf(today);
    if (!sel.weekStart || S.compareDates(sel.weekStart, thisWeek) > 0) sel.weekStart = thisWeek;
    var ws = sel.weekStart;
    var sum = S.weeklySummary(kid.id, ws);

    main.appendChild(el('div', { class: 'par-weeknav' }, [
      btn('◀', function () { sel.weekStart = S.addDays(ws, -7); paint(); }, 'btn-secondary par-week-prev', { 'aria-label': 'Previous week' }),
      el('div', { class: 'par-weeknav-label' }, [
        el('strong', null, fmtDate(sum.weekStart) + ' – ' + fmtDate(sum.weekEnd)),
        el('span', { class: 'al-muted' }, ws === thisWeek ? 'This week' : '')
      ]),
      btn('▶', function () { sel.weekStart = S.addDays(ws, 7); paint(); }, 'btn-secondary par-week-next', { 'aria-label': 'Next week', disabled: ws === thisWeek }),
      ws !== thisWeek ? btn('This week', function () { sel.weekStart = thisWeek; paint(); }, 'btn-secondary') : null
    ]));

    main.appendChild(card(kid.avatar + ' ' + kid.name + ' · week summary', [
      el('div', { class: 'par-stats' }, [
        stat('Minutes', C.formatMinutes(sum.minutes)),
        stat('Completion', sum.completionPct === null ? '–' : sum.completionPct + '%', sum.confirmedBlocks + ' of ' + sum.plannedBlocks + ' blocks'),
        stat('Full days', sum.daysComplete + ' / ' + sum.daysPlanned),
        stat('Streak', '🔥 ' + sum.currentStreak, 'best ' + sum.bestStreak),
        stat('Points earned', sum.pointsEarned ? '+' + sum.pointsEarned : '0', 'blocks and bonuses'),
        stat('Points spent', sum.pointsSpent ? '−' + sum.pointsSpent : '0', 'on rewards'),
        sum.pointsRefunded ? stat('Refunded', '+' + sum.pointsRefunded, 'rewards given back') : null,
        sum.adjustmentsNet ? stat('Adjusted by parent', signed(sum.adjustmentsNet), 'manual changes') : null,
        stat('Balance now', sum.balanceNow)
      ]),
      el('div', { class: 'par-strip', role: 'list', 'aria-label': 'Days of the week' }, sum.perDay.map(function (d) {
        var s = STATUS[d.status] || ['', d.status];
        var text = d.status === 'off' && d.dayOff ? 'Day off' : s[1];
        return el('div', { class: ['par-strip-day', 'par-st-' + d.status], role: 'listitem', title: fmtDate(d.date) + (text ? ': ' + text : '') }, [
          el('div', { class: 'par-strip-name' }, WD[S.weekdayKey(d.date)]),
          el('div', { class: 'par-strip-date' }, String(parseDate(d.date).getDate())),
          el('div', { class: 'par-strip-icon', 'aria-hidden': 'true' }, s[0]),
          el('div', { class: 'par-strip-text' }, text),
          d.planned && d.status !== 'future' ? el('div', { class: 'par-strip-sub' }, d.confirmed + '/' + d.planned) : null,
          d.minutes ? el('div', { class: 'par-strip-sub' }, C.formatMinutes(d.minutes)) : null
        ]);
      }))
    ], 'par-summary'));

    var key = kid.id + '|' + ws;
    draft.notes = draft.notes || {};
    var nd = draft.notes[key] || (draft.notes[key] = { notes: sum.notes || '', checklist: clone(sum.checklist || {}), dirty: false });
    var items = st.settings.reviewChecklist;
    main.appendChild(card('🪑 Sit-down checklist', [
      items.length ? el('div', { class: 'par-checklist' }, items.map(function (c) {
        return el('label', { class: 'par-check par-check-row' }, [
          el('input', { type: 'checkbox', checked: !!nd.checklist[c.id], dataset: { k: 'chk:' + c.id }, onchange: function (e) { nd.checklist[c.id] = e.target.checked; markDirty(); } }),
          c.text
        ]);
      })) : el('p', { class: 'par-empty' }, 'No checklist items. Add some in Settings.'),
      field('Notes', el('textarea', {
        value: nd.notes, dataset: { k: 'notes' }, rows: '4', class: 'par-notes', placeholder: 'What went well? What to change next week?',
        oninput: function (e) { nd.notes = e.target.value; markDirty(); }
      })),
      el('div', { class: 'par-savebar' + (nd.dirty ? ' is-dirty' : '') }, [
        el('span', { class: 'par-savebar-text' }, nd.dirty ? 'Unsaved changes' : (st.weeklyNotes[key] ? 'Saved ' + fmtIso(st.weeklyNotes[key].updatedAt) : 'Not saved yet')),
        btn('Save notes', function (e) {
          var cl = {};
          items.forEach(function (c) { if (nd.checklist[c.id] !== undefined) cl[c.id] = !!nd.checklist[c.id]; });
          Object.keys(nd.checklist).forEach(function (id) { if (cl[id] === undefined) cl[id] = !!nd.checklist[id]; });
          if (act(e.currentTarget, function (p) { S.saveWeeklyNotes(p, kid.id, ws, { notes: nd.notes, checklist: cl }); }, 'Notes saved')) {
            delete draft.notes[key]; paint();
          }
        }, 'btn-primary par-save-notes')
      ])
    ], 'par-review'));

    function markDirty() {
      if (!nd.dirty) {
        nd.dirty = true;
        var bar = main.querySelector('.par-review .par-savebar');
        if (bar) { bar.classList.add('is-dirty'); bar.querySelector('.par-savebar-text').textContent = 'Unsaved changes'; }
      }
    }
  }

  // ------------------------------------------------------------ P6 Settings + Backup

  function paintSettings(main) {
    var st = S.getState();
    var set = st.settings;

    // Points rules and milestones
    var pr = draft.pts || (draft.pts = {
      pointsPerBlock: String(set.pointsPerBlock), fullDayBonus: String(set.fullDayBonus),
      ms: set.streakMilestones.map(function (m) { return { days: String(m.days), points: String(m.points) }; })
    });
    main.appendChild(card('⭐ Points rules', [
      el('div', { class: 'par-form-grid' }, [
        field('Points per confirmed block', input('pts:block', pr.pointsPerBlock, function (v) { pr.pointsPerBlock = v; }, { type: 'number', min: '0', inputmode: 'numeric', class: 'par-num' })),
        field('Full-day bonus', input('pts:day', pr.fullDayBonus, function (v) { pr.fullDayBonus = v; }, { type: 'number', min: '0', inputmode: 'numeric', class: 'par-num' }))
      ]),
      el('h3', null, 'Streak milestones'),
      el('p', { class: 'al-muted' }, 'Paid once per streak when the streak reaches the number of days.'),
      el('div', { class: 'par-list' }, pr.ms.map(function (m, i) {
        return el('div', { class: 'par-ms-row' }, [
          field('Days', input('ms:' + i + ':d', m.days, function (v) { m.days = v; }, { type: 'number', min: '1', inputmode: 'numeric', class: 'par-num' })),
          field('Bonus points', input('ms:' + i + ':p', m.points, function (v) { m.points = v; }, { type: 'number', min: '0', inputmode: 'numeric', class: 'par-num' })),
          btn('✕', function () { pr.ms.splice(i, 1); paint(); }, 'btn-danger par-icon-btn', { 'aria-label': 'Remove milestone' })
        ]);
      })),
      el('div', { class: 'par-actions par-actions-left' }, [
        btn('➕ Add milestone', function () { pr.ms.push({ days: '', points: '' }); paint(); }, 'btn-secondary'),
        btn('Save points rules', function (e) {
          var ppb = toInt(pr.pointsPerBlock), fdb = toInt(pr.fullDayBonus);
          if (!(ppb >= 0) || !(fdb >= 0)) { setNotice('Points must be whole numbers, 0 or more.'); return; }
          var ms = [], seen = {};
          for (var i = 0; i < pr.ms.length; i++) {
            var d = toInt(pr.ms[i].days), p = toInt(pr.ms[i].points);
            if (!(d >= 1) || !(p >= 0)) { setNotice('Milestone ' + (i + 1) + ': days must be 1 or more and points 0 or more.'); return; }
            if (seen[d]) { setNotice('Two milestones have ' + d + ' days. Each needs a different number.'); return; }
            seen[d] = true;
            ms.push({ days: d, points: p });
          }
          if (act(e.currentTarget, function (pin_) { S.updateSettings(pin_, { pointsPerBlock: ppb, fullDayBonus: fdb, streakMilestones: ms }); }, 'Points rules saved. They apply to new points only.')) {
            delete draft.pts; paint();
          }
        }, 'btn-primary par-save-points')
      ])
    ]));

    // Parent lock
    var idl = draft.idle || (draft.idle = { v: String(set.parentIdleMinutes) });
    main.appendChild(card('🔒 Parent lock', [
      field('Lock after this many minutes with no taps (1–60)', input('idle', idl.v, function (v) { idl.v = v; }, { type: 'number', min: '1', max: '60', inputmode: 'numeric', class: 'par-num' })),
      el('div', { class: 'par-actions par-actions-left' }, [
        btn('Save', function (e) {
          var m = toInt(idl.v);
          if (!(m >= 1 && m <= 60)) { setNotice('Choose 1 to 60 minutes.'); return; }
          if (act(e.currentTarget, function (p) { S.updateSettings(p, { parentIdleMinutes: m }); }, 'Saved')) { delete draft.idle; refreshIdleMinutes(); paint(); }
        }, 'btn-primary par-save-idle')
      ])
    ]));

    // Change PIN
    var pf = draft.pinf || (draft.pinf = { a: '', b: '' });
    var pinAttrs = { type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: '4', autocomplete: 'off', class: 'par-num' };
    main.appendChild(card('🔑 Change PIN', [
      el('div', { class: 'par-form-grid' }, [
        field('New PIN (4 digits)', input('pin:a', pf.a, function (v) { pf.a = v; }, pinAttrs)),
        field('New PIN again', input('pin:b', pf.b, function (v) { pf.b = v; }, pinAttrs))
      ]),
      el('div', { class: 'par-actions par-actions-left' }, [
        btn('Change PIN', function (e) {
          if (!/^\d{4}$/.test(pf.a)) { setNotice('The new PIN must be exactly 4 digits.'); return; }
          if (pf.a !== pf.b) { setNotice('The two new PINs don\'t match.'); return; }
          var np = pf.a;
          if (act(e.currentTarget, function (p) { S.setPin(p, np); pin = np; }, 'PIN changed')) { delete draft.pinf; paint(); }
        }, 'btn-primary par-save-pin')
      ])
    ]));

    // Review checklist items
    var ck = draft.chk || (draft.chk = { items: clone(set.reviewChecklist) });
    main.appendChild(card('🪑 Weekly review checklist', [
      el('div', { class: 'par-list' }, ck.items.map(function (c, i) {
        return el('div', { class: 'par-ms-row' }, [
          field('Item ' + (i + 1), input('ck:' + i, c.text, function (v) { c.text = v; }, { class: 'par-grow' })),
          btn('✕', function () { ck.items.splice(i, 1); paint(); }, 'btn-danger par-icon-btn', { 'aria-label': 'Remove item' })
        ]);
      })),
      el('div', { class: 'par-actions par-actions-left' }, [
        btn('➕ Add item', function () { ck.items.push({ text: '' }); paint(); }, 'btn-secondary'),
        btn('Save checklist', function (e) {
          var list = ck.items.map(function (c) { var o = { text: String(c.text || '').trim() }; if (c.id) o.id = c.id; return o; });
          if (list.some(function (c) { return !c.text; })) { setNotice('Fill in or remove empty checklist items.'); return; }
          if (act(e.currentTarget, function (p) { S.updateSettings(p, { reviewChecklist: list }); }, 'Checklist saved')) { delete draft.chk; paint(); }
        }, 'btn-primary par-save-checklist')
      ])
    ]));

    // Backup
    main.appendChild(card('💾 Backup', [
      el('p', { class: 'al-muted' }, 'Export saves all data to a file. Keep it somewhere safe. Import replaces everything on this device with a file.'),
      el('div', { class: 'par-actions par-actions-left' }, [
        btn('⬇️ Export backup', function (e) {
          var text = null;
          if (act(e.currentTarget, function (p) { text = S.exportJSON(p); })) {
            C.downloadFile('alpha-layer-' + S.today() + '.json', text);
            C.toast('Backup downloaded');
          }
        }, 'btn-primary par-export'),
        btn('📂 Import backup…', function (e) {
          if (busy || cooling(e.currentTarget) || getPin() === null) return;
          var button = e.currentTarget;
          C.pickFile().then(function (text) {
            if (text === null || text === undefined) return;
            confirmThen(button, {
              message: 'Replace ALL data on this device with this file? Kids, plans, points and history will be replaced. ' +
                'The PIN becomes the one in the file.',
              okLabel: 'Replace all data', cancelLabel: 'Cancel', defaultCancel: true
            }, function (p) {
              S.importJSON(p, text);
              lock('import');
            }, 'Backup imported', true);
          }, function (err) { setNotice('The file could not be read' + (err && err.message ? ': ' + err.message : '')); });
        }, 'btn-danger par-import')
      ])
    ], 'par-backup'));
  }

  // ------------------------------------------------------------ render

  function inParentArea(hash) { return /^#?\/?(parent|setup)(\/|$)/.test(String(hash || '')); }

  function render(root, route, ctx) {
    S = ctx.store; C = ctx.common; nav = ctx.navigate;
    listen();
    view = { root: root, route: route };
    resetCool(); // a new screen or section never inherits the guard
    root.classList.add('par-root');

    var unsub = S.subscribe(function () {
      if (!view || view.root !== root) return;
      if (!S.isSetUp() && route.screen === 'parent') { clearPin(); }
      paint();
    });
    var sig = liveSig();
    var tick = win.setInterval(function () {
      if (!root.isConnected) return;
      if (pin !== null && expired()) { lock('idle'); return; }
      var s = liveSig();
      if (s !== sig) { sig = s; paint(); }
    }, 1000);

    paint();

    return function cleanup() {
      unsub();
      win.clearInterval(tick);
      if (view && view.root === root) view = null;
      var h = win.location.hash;
      if (!inParentArea(h) || !S.isSetUp()) { clearPin(); wiz = null; lockNote = ''; }
      if (route.screen === 'setup' && !/^#?\/?setup(\/|$)/.test(h)) wiz = null;
    };
  }

  win.AL.ui.parent = { render: render };
})(window);
