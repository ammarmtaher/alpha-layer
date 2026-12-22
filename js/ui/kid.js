/* Alpha Layer UI: kid.js — AL.ui.kid.render(root, route, ctx): the kid screens (DESIGN.md §4, §6, §7).
 * Classic script, browser only. Reads globals only at render time.
 *
 * Screens (route.screen):
 *   'picker'  K1 Who's learning?   avatar tiles (active kids, ⭐ balance) + small "👪 Parent" button
 *   'today'   K2 Today             block cards (todo / running / waiting / done), ⭐ balance, 🔥 streak,
 *                                  shop button, full-day celebration, "No learning today 🎉".
 *                                  K4 Parent check is an overlay on this screen (Confirm / Later / Redo).
 *   'timer'   K3 Timer             countdown, "Come back at HH:MM", Open app again, Stop (confirm), Done
 *   'shop'    K5 Shop              rewards, "🙋 Ask a parent", "My requests"
 *
 * Uses only ctx.store and ctx.common (no direct storage, core util or rules access). Every screen subscribes to the
 * store itself and returns a cleanup function (unsubscribe, clear the tick, restore document.title).
 */
(function (win) {
  'use strict';
  win.AL = win.AL || {};
  win.AL.ui = win.AL.ui || {};

  var SUBJECT_EMOJI = { math: '🔢', english: '📖', other: '✏️' };
  var TICK_MS = 1000;
  var MAX_REQUESTS_SHOWN = 8;

  // Set by K3 when Done is pressed, so K2 opens the K4 overlay for that session after navigating.
  var openK4After = null; // {kidId, sessionId}

  // Optional end beep: WebAudio only, unlocked inside the Start tap (and Open app again).
  var audio = { ctx: null };

  function unlockAudio() {
    try {
      var AC = win.AudioContext || win.webkitAudioContext;
      if (!AC) return;
      if (!audio.ctx) audio.ctx = new AC();
      if (audio.ctx.state === 'suspended' && audio.ctx.resume) {
        var p = audio.ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(function () { /* ignore */ });
      }
    } catch (e) { audio.ctx = null; }
  }

  function beep() {
    var ac = audio.ctx;
    if (!ac || ac.state !== 'running') return;
    try {
      var t = ac.currentTime + 0.05;
      [0, 0.25, 0.5].forEach(function (offset, i) {
        var osc = ac.createOscillator();
        var gain = ac.createGain();
        osc.type = 'sine';
        osc.frequency.value = i === 2 ? 1046.5 : 784;
        gain.gain.setValueAtTime(0.0001, t + offset);
        gain.gain.exponentialRampToValueAtTime(0.25, t + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + offset + 0.2);
        osc.connect(gain);
        gain.connect(ac.destination);
        osc.start(t + offset);
        osc.stop(t + offset + 0.22);
      });
    } catch (e) { /* sound is optional */ }
  }

  // ------------------------------------------------------------ small helpers

  function enc(s) { return encodeURIComponent(s); }
  function todayHash(kidId) { return '#/kid/' + enc(kidId); }
  function timerHash(kidId, sessionId) { return '#/kid/' + enc(kidId) + '/timer/' + enc(sessionId); }
  function shopHash(kidId) { return '#/kid/' + enc(kidId) + '/shop'; }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /** 1500000 -> "25:00"; rounds up so it shows 0:00 only when the time is really up. */
  function mmss(ms) {
    var total = Math.max(0, Math.ceil(ms / 1000));
    var h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    return h > 0 ? h + ':' + pad2(m) + ':' + pad2(s) : m + ':' + pad2(s);
  }

  function clockText(ms) {
    var d = new Date(ms);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function subjectEmoji(subject) { return SUBJECT_EMOJI[subject] || SUBJECT_EMOJI.other; }

  function findKid(store, kidId) {
    var kids = store.getState().kids || [];
    for (var i = 0; i < kids.length; i++) if (kids[i].id === kidId && kids[i].active) return kids[i];
    return null;
  }

  function logError(e) { if (win.console) win.console.error(e); }

  /** Shared screen scaffolding: subscription + tick + cleanup. */
  function lifecycle(rootEl, ctx, onChange, onTick) {
    var unsub = ctx.store.subscribe(function () {
      if (!rootEl.isConnected) return;
      try { onChange(); } catch (e) { logError(e); }
    });
    var timer = onTick ? win.setInterval(function () {
      if (!rootEl.isConnected) return;
      try { onTick(); } catch (e) { logError(e); }
    }, TICK_MS) : null;
    return function () {
      try { unsub(); } catch (e) { /* ignore */ }
      if (timer) win.clearInterval(timer);
    };
  }

  /** The top bar of K2, K3 and K5: back button, avatar and name, ⭐ points, 🔥 streak. */
  function kidBar(ctx, kid, opts) {
    var el = ctx.common.el;
    var chips = [];
    if (opts.points !== undefined) {
      chips.push(el('div', { class: 'kid-chip kid-chip-points', 'aria-label': opts.points + ' points' }, [
        el('span', { class: 'kid-chip-emoji', 'aria-hidden': 'true' }, '⭐'), String(opts.points),
        opts.pointsNote ? el('span', { class: 'kid-chip-note' }, opts.pointsNote) : null
      ]));
    }
    if (opts.streak) {
      chips.push(el('div', {
        class: ['kid-chip', 'kid-chip-streak', opts.streak.current > 0 ? 'is-hot' : 'is-cold'],
        'aria-label': opts.streak.current + ' day streak'
      }, [el('span', { class: 'kid-chip-emoji', 'aria-hidden': 'true' }, '🔥'), String(opts.streak.current)]));
    }
    return el('header', { class: 'kid-bar' }, [
      el('button', {
        type: 'button', class: 'btn btn-secondary kid-back', 'aria-label': opts.backLabel || 'Back',
        onclick: function () { ctx.navigate(opts.backHash); }
      }, '👈'),
      el('div', { class: 'kid-bar-who' }, [
        el('span', { class: 'kid-bar-avatar', 'aria-hidden': 'true' }, kid.avatar),
        el('span', { class: 'kid-bar-name' }, opts.title || kid.name)
      ]),
      el('div', { class: 'kid-bar-chips' }, chips)
    ]);
  }

  // ------------------------------------------------------------ K1 Who's learning?

  function renderPicker(rootEl, route, ctx) {
    var store = ctx.store, el = ctx.common.el;
    var content = el('div', { class: 'kid-picker' });
    rootEl.appendChild(content);

    function draw() {
      var kids = (store.getState().kids || []).filter(function (k) { return k.active; });
      content.textContent = '';
      content.appendChild(el('h1', { class: 'kid-title' }, 'Who\'s learning? 👋'));
      if (!kids.length) {
        content.appendChild(el('div', { class: 'kid-empty' }, [
          el('div', { class: 'kid-empty-emoji', 'aria-hidden': 'true' }, '👪'),
          el('p', null, 'Ask a parent to add you!')
        ]));
      } else {
        content.appendChild(el('div', { class: 'kid-tiles' }, kids.map(function (k) {
          var bal = store.balance(k.id);
          return el('button', {
            type: 'button', class: 'kid-tile', dataset: { kidId: k.id },
            'aria-label': k.name + ', ' + bal + ' points',
            onclick: function () { ctx.navigate(todayHash(k.id)); }
          }, [
            el('span', { class: 'kid-tile-avatar', 'aria-hidden': 'true' }, k.avatar),
            el('span', { class: 'kid-tile-name' }, k.name),
            el('span', { class: 'kid-tile-points' }, '⭐ ' + bal)
          ]);
        })));
      }
      content.appendChild(el('div', { class: 'kid-parent-row' }, el('button', {
        type: 'button', class: 'btn btn-secondary kid-parent-btn',
        onclick: function () { ctx.navigate('#/parent'); }
      }, '👪 Parent')));
    }

    draw();
    return lifecycle(rootEl, ctx, draw, null);
  }

  // ------------------------------------------------------------ K2 Today (+ K4 overlay)

  function renderToday(rootEl, route, ctx) {
    var store = ctx.store, common = ctx.common, el = common.el;
    var kidId = route.kidId;
    var content = el('div', { class: 'kid-today' });
    rootEl.appendChild(content);

    var sig = null;
    var countdowns = [];   // [{node, sessionId}]
    var startBusy = false; // a double tap never starts two sessions
    var gone = false;
    var k4 = null;         // open overlay: {sessionId, node}

    function signature(view, bal, streak) {
      return view.blocks.map(function (b) {
        return b.block.id + ':' + b.status + ':' + (b.session ? b.session.id : '');
      }).join('|') + '#' + view.allDone + '#' + bal + '#' + streak.current;
    }

    function leave(hash) { if (!gone) { gone = true; ctx.navigate(hash); } }

    function onStart(item) {
      if (startBusy || gone) return;
      startBusy = true;
      unlockAudio(); // the AudioContext must be created/resumed inside this tap
      var s;
      try {
        s = store.startSession(kidId, item.block.id);
      } catch (e) {
        startBusy = false;
        common.toast(common.errorText(e, 'kid'));
        draw();
        return;
      }
      // Same tap handler, so the browser allows the new tab.
      if (item.block.url) {
        try { win.open(item.block.url, '_blank', 'noopener'); } catch (e) { /* popup blocked: timer still runs */ }
      }
      leave(timerHash(kidId, s.id));
    }

    function card(item) {
      var b = item.block;
      var head = [
        el('span', { class: 'kid-card-emoji', 'aria-hidden': 'true' }, subjectEmoji(b.subject)),
        el('span', { class: 'kid-card-text' }, [
          el('span', { class: 'kid-card-label' }, b.label),
          el('span', { class: 'kid-card-mins' }, '⏱ ' + common.formatMinutes(b.minutes))
        ])
      ];
      var cls = ['kid-card', 'kid-card-' + item.status];
      if (item.status === 'todo') {
        return el('div', { class: cls, dataset: { blockId: b.id, status: 'todo' } }, [
          el('div', { class: 'kid-card-head' }, head),
          b.url ? null : el('div', { class: 'kid-card-note' }, '🔗 Ask a parent to add the link'),
          el('button', {
            type: 'button', class: 'btn btn-primary btn-big btn-block kid-start',
            onclick: function () { onStart(item); }
          }, '▶ Start')
        ]);
      }
      if (item.status === 'running') {
        var cd = el('span', { class: 'kid-card-countdown' }, mmss(item.remainingMs));
        countdowns.push({ node: cd, sessionId: item.session.id });
        return el('button', {
          type: 'button', class: cls, dataset: { blockId: b.id, status: 'running' },
          onclick: function () { leave(timerHash(kidId, item.session.id)); }
        }, [
          el('div', { class: 'kid-card-head' }, head),
          el('div', { class: 'kid-card-status' }, ['⏳ ', cd])
        ]);
      }
      if (item.status === 'waiting') {
        return el('button', {
          type: 'button', class: cls, dataset: { blockId: b.id, status: 'waiting' },
          onclick: function () { openK4(item.session.id); }
        }, [
          el('div', { class: 'kid-card-head' }, head),
          el('div', { class: 'kid-card-status' }, '🙋 Waiting for parent')
        ]);
      }
      return el('div', { class: cls, dataset: { blockId: b.id, status: 'done' } }, [
        el('div', { class: 'kid-card-head' }, head),
        el('div', { class: 'kid-card-status' }, '✓ Done')
      ]);
    }

    function draw() {
      if (gone) return;
      var kid = findKid(store, kidId);
      if (!kid) { leave('#/kids'); return; }
      var view = store.todayView(kidId);
      var bal = store.balance(kidId);
      var streak = store.computeStreak(kidId);
      sig = signature(view, bal, streak);
      countdowns = [];
      content.textContent = '';
      content.appendChild(kidBar(ctx, kid, {
        backHash: '#/kids', backLabel: 'Who\'s learning?', points: bal, streak: streak
      }));

      if (!view.plannedToday) {
        content.appendChild(el('div', { class: 'kid-empty kid-noplan' }, [
          el('div', { class: 'kid-empty-emoji kid-bounce', 'aria-hidden': 'true' }, '🎉'),
          el('p', { class: 'kid-empty-text' }, 'No learning today 🎉')
        ]));
      } else {
        if (view.allDone) {
          content.appendChild(el('div', { class: 'kid-celebrate', role: 'status' }, [
            el('div', { class: 'kid-celebrate-emoji kid-bounce', 'aria-hidden': 'true' }, '🏆'),
            el('div', { class: 'kid-celebrate-text' }, 'All done today! 🎉'),
            view.pointsToday > 0 ? el('div', { class: 'kid-celebrate-points' }, '+' + view.pointsToday + ' ⭐ today') : null
          ]));
        }
        content.appendChild(el('div', { class: 'kid-cards' }, view.blocks.map(card)));
      }

      content.appendChild(el('div', { class: 'kid-actions' }, el('button', {
        type: 'button', class: 'btn btn-secondary btn-big kid-shop-btn',
        onclick: function () { leave(shopHash(kidId)); }
      }, '🛍️ Shop')));

      syncK4(view);
    }

    function tick() {
      if (gone) return;
      var view = store.todayView(kidId);
      var kidOk = !!findKid(store, kidId);
      if (!kidOk || signature(view, store.balance(kidId), store.computeStreak(kidId)) !== sig) { draw(); return; }
      countdowns.forEach(function (c) {
        for (var i = 0; i < view.blocks.length; i++) {
          var it = view.blocks[i];
          if (it.session && it.session.id === c.sessionId) c.node.textContent = mmss(it.remainingMs);
        }
      });
    }

    // ---------------- K4 Parent check overlay

    function waitingItem(view, sessionId) {
      for (var i = 0; i < view.blocks.length; i++) {
        var it = view.blocks[i];
        if (it.status === 'waiting' && it.session && it.session.id === sessionId) return it;
      }
      return null;
    }

    function closeK4() {
      if (!k4) return;
      if (k4.node.parentNode) k4.node.parentNode.removeChild(k4.node);
      win.document.removeEventListener('keydown', k4.onKey, true);
      k4 = null;
    }

    /** Called on every draw: an overlay whose session is no longer waiting closes by itself. */
    function syncK4(view) {
      if (k4 && !waitingItem(view, k4.sessionId)) closeK4();
    }

    function openK4(sessionId) {
      if (gone) return;
      var item = waitingItem(store.todayView(kidId), sessionId);
      if (!item) { draw(); return; }
      closeK4();
      var box = el('div', { class: 'kid-k4-box' });
      var node = el('div', {
        class: 'kid-k4', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Parent check'
      }, box);
      function onKey(e) {
        if (e.key === 'Escape' && k4 && k4.node === node && !node.querySelector('.pinpad')) { e.preventDefault(); closeK4(); }
      }
      k4 = { sessionId: sessionId, node: node, onKey: onKey };
      win.document.addEventListener('keydown', onKey, true);

      var head = el('div', { class: 'kid-k4-head' }, [
        el('div', { class: 'kid-k4-emoji', 'aria-hidden': 'true' }, '🙋'),
        el('div', { class: 'kid-k4-label' }, [subjectEmoji(item.block.subject) + ' ', item.session.label || item.block.label])
      ]);

      function showChoices() {
        box.textContent = '';
        box.appendChild(head);
        box.appendChild(el('p', { class: 'kid-k4-ask' }, 'Parent check 👪'));
        box.appendChild(el('div', { class: 'kid-k4-choices' }, [
          el('button', {
            type: 'button', class: 'btn btn-success btn-big kid-k4-confirm',
            onclick: function () { showPin('confirm'); }
          }, '✅ Confirm'),
          el('button', {
            type: 'button', class: 'btn btn-secondary btn-big kid-k4-later',
            onclick: function () { closeK4(); }
          }, '⏰ Later'),
          el('button', {
            type: 'button', class: 'btn btn-danger kid-k4-redo',
            onclick: function () { showPin('redo'); }
          }, '🔁 Redo')
        ]));
        var first = box.querySelector('.kid-k4-confirm');
        if (first) first.focus();
      }

      function showPin(kind) {
        box.textContent = '';
        box.appendChild(head);
        var before = store.balance(kidId);
        box.appendChild(common.pinPad({
          title: kind === 'confirm' ? '👪 PIN to confirm' : '👪 PIN to redo',
          audience: 'kid',
          submitLabel: kind === 'confirm' ? '✅ Confirm' : '🔁 Redo',
          cancelLabel: '↩ Back',
          now: store.now,
          onCancel: showChoices,
          onSubmit: function (pin) {
            if (kind === 'confirm') {
              store.confirmSession(pin, sessionId);
              closeK4();
              var gained = store.balance(kidId) - before;
              common.toast(gained > 0 ? '🎉 +' + gained + ' ⭐ Great job!' : '🎉 Great job!');
            } else {
              store.rejectSession(pin, sessionId);
              closeK4();
              common.toast('🔁 Try it again! 💪');
            }
            draw();
          }
        }));
      }

      showChoices();
      rootEl.appendChild(node);
      var first = box.querySelector('.kid-k4-confirm');
      if (first) first.focus();
    }

    draw();
    var handoff = openK4After;
    openK4After = null; // consumed here, whichever kid it was for
    if (handoff && handoff.kidId === kidId && !gone) openK4(handoff.sessionId);
    var stop = lifecycle(rootEl, ctx, draw, tick);
    return function () { gone = true; openK4After = null; closeK4(); stop(); };
  }

  // ------------------------------------------------------------ K3 Timer

  function renderTimer(rootEl, route, ctx) {
    var store = ctx.store, common = ctx.common, el = common.el;
    var kidId = route.kidId, sessionId = route.sessionId;
    var doc = win.document;
    var originalTitle = doc.title;
    var content = el('div', { class: 'kid-timer' });
    rootEl.appendChild(content);

    var mode = null;       // 'running' | 'up'
    var gone = false;
    var stopOpen = false;
    var doneBusy = false;
    var refs = {};         // running-state nodes updated by the tick

    function leave(hash) { if (!gone) { gone = true; ctx.navigate(hash || todayHash(kidId)); } }

    function lookup() {
      var view = store.todayView(kidId);
      for (var i = 0; i < view.blocks.length; i++) {
        var it = view.blocks[i];
        if (it.session && it.session.id === sessionId) return it;
      }
      return null;
    }

    function onStop() {
      if (stopOpen || gone || mode !== 'running') return;
      stopOpen = true;
      common.confirmDialog({
        message: '🛑 Stop? No points for this one',
        okLabel: '🛑 Stop',
        cancelLabel: '💪 Keep going',
        defaultCancel: true
      }).then(function (yes) {
        stopOpen = false;
        if (!yes || gone || !rootEl.isConnected) return;
        // A confirmation that arrives after the timer reached 0 is ignored.
        var item = lookup();
        if (!item || item.status !== 'running') { evaluate(); return; }
        try {
          store.abandonSession(sessionId);
        } catch (e) {
          if (e && e.code !== 'E_STATE') common.toast(common.errorText(e, 'kid'));
          evaluate();
          return;
        }
        leave();
      });
    }

    function onDone() {
      if (doneBusy || gone || mode !== 'up') return;
      doneBusy = true;
      try {
        store.requestConfirm(sessionId);
      } catch (e) {
        doneBusy = false;
        common.toast(common.errorText(e, 'kid'));
        evaluate();
        return;
      }
      openK4After = { kidId: kidId, sessionId: sessionId };
      leave();
    }

    function header(kid) {
      return kidBar(ctx, kid, { backHash: todayHash(kidId), backLabel: 'Back to today' });
    }

    function title(item) {
      var b = item.block;
      return el('div', { class: 'kid-timer-what' }, [
        el('span', { class: 'kid-timer-emoji', 'aria-hidden': 'true' }, subjectEmoji(item.session.subject || b.subject)),
        el('span', { class: 'kid-timer-label' }, item.session.label || b.label)
      ]);
    }

    function buildRunning(kid, item) {
      var url = item.block.url;
      refs.count = el('div', { class: 'kid-timer-count', role: 'timer', 'aria-live': 'off' }, mmss(item.remainingMs));
      refs.back = el('div', { class: 'kid-timer-back' }, '');
      refs.bar = el('div', { class: 'kid-progress-fill' });
      content.appendChild(header(kid));
      content.appendChild(el('div', { class: 'kid-timer-main' }, [
        title(item),
        refs.count,
        el('div', { class: 'kid-progress', 'aria-hidden': 'true' }, refs.bar),
        refs.back
      ]));
      content.appendChild(el('div', { class: 'kid-timer-actions' }, [
        url ? el('button', {
          type: 'button', class: 'btn btn-primary btn-big kid-open',
          onclick: function () {
            unlockAudio();
            try { win.open(url, '_blank', 'noopener'); } catch (e) { /* ignore */ }
          }
        }, '🚀 Open app again') : el('div', { class: 'kid-card-note' }, '🔗 Ask a parent to add the link'),
        el('button', { type: 'button', class: 'btn btn-success btn-big kid-done', disabled: true }, '✅ Done'),
        el('button', { type: 'button', class: 'btn btn-danger kid-stop', onclick: onStop }, '🛑 Stop')
      ]));
      updateRunning(item);
    }

    function updateRunning(item) {
      var rem = item.remainingMs;
      refs.count.textContent = mmss(rem);
      refs.back.textContent = 'Come back at ' + clockText(store.now() + rem);
      var total = Math.max(1, (item.session.minutes || 1) * 60000);
      refs.bar.style.width = Math.max(0, Math.min(100, 100 * (1 - rem / total))) + '%';
      doc.title = '⏳ ' + mmss(rem);
    }

    function buildUp(kid, item) {
      refs = {};
      content.appendChild(header(kid));
      content.appendChild(el('div', { class: 'kid-timer-main kid-timer-up' }, [
        title(item),
        el('div', { class: 'kid-timer-upmsg kid-bounce', role: 'status' }, '✅ Time\'s up!')
      ]));
      content.appendChild(el('div', { class: 'kid-timer-actions' }, [
        el('button', { type: 'button', class: 'btn btn-success btn-big kid-done', onclick: onDone }, '✅ Done')
      ]));
      doc.title = '✅ Time\'s up!';
    }

    function evaluate() {
      if (gone) return;
      var kid = findKid(store, kidId);
      if (!kid) { leave('#/kids'); return; }
      var item = lookup();
      if (!item || (item.status !== 'running' && item.status !== 'waiting')) { leave(); return; }
      var next = item.status === 'running' ? 'running' : 'up';
      if (next === mode) {
        if (mode === 'running') updateRunning(item);
        return;
      }
      var wasRunning = mode === 'running';
      mode = next;
      content.textContent = '';
      if (mode === 'running') { buildRunning(kid, item); return; }
      if (stopOpen) common.closeDialogs(); // the Stop dialog closes with no error
      buildUp(kid, item);
      if (wasRunning) beep();
    }

    evaluate();
    var stop = lifecycle(rootEl, ctx, evaluate, evaluate);
    return function () {
      gone = true;
      stop();
      doc.title = originalTitle;
    };
  }

  // ------------------------------------------------------------ K5 Shop

  var REQ_STATUS = {
    requested: { text: '⏳ Asked', cls: 'is-asked' },
    approved: { text: '✓ Yes!', cls: 'is-yes' },
    denied: { text: 'Not this time', cls: 'is-no' },
    refunded: { text: '↩ Points back', cls: 'is-back' }
  };

  function renderShop(rootEl, route, ctx) {
    var store = ctx.store, common = ctx.common, el = common.el;
    var kidId = route.kidId;
    var content = el('div', { class: 'kid-shop' });
    rootEl.appendChild(content);
    var gone = false;
    var askBusy = false; // a double tap never sends two requests

    function onAsk(reward) {
      if (askBusy || gone) return;
      askBusy = true;
      try {
        store.requestRedemption(kidId, reward.id);
        common.toast('🙋 Asked! A parent will check.');
      } catch (e) {
        common.toast(common.errorText(e, 'kid'));
      }
      askBusy = false;
      draw();
    }

    function draw() {
      if (gone) return;
      var kid = findKid(store, kidId);
      if (!kid) { gone = true; ctx.navigate('#/kids'); return; }
      var st = store.getState();
      var avail = store.availableBalance(kidId);
      var asked = store.balance(kidId) - avail; // points held by pending requests
      var rewards = st.rewards.filter(function (r) { return r.active; });
      var mine = st.redemptions.filter(function (r) { return r.kidId === kidId; });
      var pending = {};
      mine.forEach(function (r) { if (r.status === 'requested') pending[r.rewardId] = true; });
      var emojiById = {};
      st.rewards.forEach(function (r) { emojiById[r.id] = r.emoji; });

      content.textContent = '';
      content.appendChild(kidBar(ctx, kid, {
        backHash: todayHash(kidId), backLabel: 'Back to today', title: '🛍️ Shop', points: avail,
        pointsNote: asked > 0 ? '(+' + asked + ' asked)' : null
      }));

      if (!rewards.length) {
        content.appendChild(el('div', { class: 'kid-empty' }, [
          el('div', { class: 'kid-empty-emoji', 'aria-hidden': 'true' }, '🎁'),
          el('p', null, 'No rewards yet. Ask a parent!')
        ]));
      } else {
        content.appendChild(el('div', { class: 'kid-rewards' }, rewards.map(function (r) {
          var asked = !!pending[r.id];
          var cant = !asked && r.price > avail;
          return el('div', {
            class: ['kid-reward', asked ? 'is-asked' : '', cant ? 'is-cant' : ''],
            dataset: { rewardId: r.id }
          }, [
            el('div', { class: 'kid-reward-emoji', 'aria-hidden': 'true' }, r.emoji),
            el('div', { class: 'kid-reward-name' }, r.name),
            el('div', { class: 'kid-reward-price' }, '⭐ ' + r.price),
            cant ? el('div', { class: 'kid-reward-need' }, '💪 ' + (r.price - avail) + ' more ⭐') : null,
            el('button', {
              type: 'button',
              class: ['btn', asked ? 'btn-secondary' : 'btn-primary', 'btn-block', 'kid-ask'],
              disabled: asked,
              onclick: function () { onAsk(r); }
            }, asked ? 'Asked ✓' : '🙋 Ask a parent')
          ]);
        })));
      }

      if (mine.length) {
        var recent = mine.slice().sort(function (a, b) {
          return a.createdAt < b.createdAt ? 1 : (a.createdAt > b.createdAt ? -1 : 0);
        }).slice(0, MAX_REQUESTS_SHOWN);
        content.appendChild(el('section', { class: 'kid-requests' }, [
          el('h2', { class: 'kid-subtitle' }, 'My requests'),
          el('ul', { class: 'kid-request-list' }, recent.map(function (r) {
            var s = REQ_STATUS[r.status] || { text: r.status, cls: '' };
            return el('li', { class: ['kid-request', s.cls], dataset: { redemptionId: r.id, status: r.status } }, [
              el('span', { class: 'kid-request-emoji', 'aria-hidden': 'true' }, emojiById[r.rewardId] || '🎁'),
              el('span', { class: 'kid-request-name' }, r.rewardName),
              el('span', { class: 'kid-request-status' }, s.text)
            ]);
          }))
        ]));
      }
    }

    draw();
    var stop = lifecycle(rootEl, ctx, draw, null);
    return function () { gone = true; stop(); };
  }

  // ------------------------------------------------------------ entry point

  function render(rootEl, route, ctx) {
    rootEl.classList.add('kid-screen');
    // The K3 -> K4 hand-off only survives the navigation straight to that kid's Today screen.
    if (!route || route.screen !== 'today') openK4After = null;
    switch (route && route.screen) {
      case 'today': return renderToday(rootEl, route, ctx);
      case 'timer': return renderTimer(rootEl, route, ctx);
      case 'shop': return renderShop(rootEl, route, ctx);
      default: return renderPicker(rootEl, route, ctx);
    }
  }

  win.AL.ui.kid = { render: render };
})(window);
