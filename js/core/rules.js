/* Alpha Layer core: rules.js — pure, read-only rules over a state object (§5).
 * Classic script. Browser: window.AL.rules. Node: module.exports. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var deps = isNode ? { util: require('./util.js') } : root.AL;
  var api = factory(deps);
  if (isNode) module.exports = api; else { root.AL = root.AL || {}; root.AL.rules = api; }
})(typeof self !== 'undefined' ? self : this, function (AL) {
  'use strict';
  var util = AL.util;
  var addDays = util.addDays;

  var EARN_TYPES = { block: true, full_day_bonus: true, streak_bonus: true };

  /** §4: a stored 'started' session whose timer has ended counts as 'timer_done'. */
  function effectiveStatus(session, nowMs) {
    if (session.status === 'started' && nowMs >= session.timerEndsAt) return 'timer_done';
    return session.status;
  }

  function versionsOf(state, kidId) {
    return (state.plans && state.plans[kidId]) || [];
  }

  function isDayOff(state, kidId, date) {
    var a = state.daysOff && state.daysOff[kidId];
    return !!a && a.indexOf(date) >= 0;
  }

  /** §3: [] on a day off; else the latest version with effectiveFrom <= date; [] if none. */
  function planFor(state, kidId, date) {
    if (isDayOff(state, kidId, date)) return [];
    var versions = versionsOf(state, kidId), found = null;
    for (var i = 0; i < versions.length; i++) {
      if (versions[i].effectiveFrom <= date && (!found || versions[i].effectiveFrom > found.effectiveFrom)) found = versions[i];
    }
    return found ? (found.days[util.weekdayKey(date)] || []) : [];
  }

  function isPlannedDay(state, kidId, date) { return planFor(state, kidId, date).length > 0; }

  function confirmedSet(state, kidId) {
    var set = {};
    state.sessions.forEach(function (s) {
      if (s.kidId === kidId && s.status === 'confirmed') set[s.blockId + '|' + s.date] = true;
    });
    return set;
  }

  function completeWith(state, kidId, date, set) {
    var plan = planFor(state, kidId, date);
    if (!plan.length) return false;
    return plan.every(function (b) { return set[b.id + '|' + date] === true; });
  }

  function isDayComplete(state, kidId, date) {
    return completeWith(state, kidId, date, confirmedSet(state, kidId));
  }

  /** §5 computeStreak: {current, best, runStart, todayStatus}. opts.asOfPending defaults to true. */
  function computeStreak(state, kidId, asOf, opts) {
    var asOfPending = !(opts && opts.asOfPending === false);
    var versions = versionsOf(state, kidId);
    var set = confirmedSet(state, kidId);
    function planned(d) { return isPlannedDay(state, kidId, d); }
    function complete(d) { return completeWith(state, kidId, d, set); }

    var todayStatus = !planned(asOf) ? 'unplanned' : (complete(asOf) ? 'complete' : 'pending');
    if (!versions.length) return { current: 0, best: 0, runStart: null, todayStatus: todayStatus };
    var first = versions[0].effectiveFrom;
    versions.forEach(function (v) { if (v.effectiveFrom < first) first = v.effectiveFrom; });

    var current = 0, runStart = null;
    var d = asOf;
    if (asOfPending && todayStatus === 'pending') d = addDays(asOf, -1);
    while (d >= first) {
      if (planned(d)) {
        if (complete(d)) { current++; runStart = d; } else break;
      }
      d = addDays(d, -1);
    }

    var best = 0, run = 0;
    for (d = first; d <= asOf; d = addDays(d, 1)) {
      if (!planned(d)) continue;
      if (complete(d)) { run++; if (run > best) best = run; }
      else if (!(d === asOf && asOfPending)) run = 0;
    }
    return { current: current, best: best, runStart: current > 0 ? runStart : null, todayStatus: todayStatus };
  }

  /** §5 bonusesDue: entries (no id/createdAt) that should exist for today but don't. */
  function bonusesDue(state, kidId, today) {
    var out = [];
    if (!isDayComplete(state, kidId, today)) return out;
    var have = {};
    state.ledger.forEach(function (e) { if (e.kidId === kidId) have[e.type + '|' + e.refId] = true; });
    var s = state.settings;
    var fdRef = 'fd:' + kidId + ':' + today;
    // A zero-point bonus is not appended: ledger points must be non-zero (§3).
    if (s.fullDayBonus > 0 && !have['full_day_bonus|' + fdRef]) {
      out.push({ kidId: kidId, date: today, type: 'full_day_bonus', points: s.fullDayBonus, refId: fdRef, note: '' });
    }
    var st = computeStreak(state, kidId, today);
    (s.streakMilestones || []).forEach(function (m) {
      if (st.current >= m.days && m.points > 0) {
        var ref = 'st:' + kidId + ':' + st.runStart + ':' + m.days;
        if (!have['streak_bonus|' + ref]) {
          out.push({ kidId: kidId, date: today, type: 'streak_bonus', points: m.points, refId: ref, note: '' });
        }
      }
    });
    return out;
  }

  function balance(state, kidId) {
    var sum = 0;
    state.ledger.forEach(function (e) { if (e.kidId === kidId) sum += e.points; });
    return sum;
  }

  function pendingTotal(state, kidId) {
    var sum = 0;
    state.redemptions.forEach(function (r) { if (r.kidId === kidId && r.status === 'requested') sum += r.price; });
    return sum;
  }

  function availableBalance(state, kidId) { return balance(state, kidId) - pendingTotal(state, kidId); }

  /** §5 todayView: {blocks: [{block, status, session, remainingMs}], allDone, plannedToday, pointsToday}. */
  function todayView(state, kidId, today, nowMs) {
    var plan = planFor(state, kidId, today);
    var mine = state.sessions.filter(function (s) { return s.kidId === kidId && s.date === today; });
    var blocks = plan.map(function (b) {
      var forBlock = mine.filter(function (s) { return s.blockId === b.id; });
      var pick = function (st) {
        for (var i = forBlock.length - 1; i >= 0; i--) if (effectiveStatus(forBlock[i], nowMs) === st) return forBlock[i];
        return null;
      };
      var s;
      if ((s = pick('confirmed'))) return { block: b, status: 'done', session: s, remainingMs: 0 };
      if ((s = pick('started'))) {
        // Clock moved backwards: remaining time is capped at the block length.
        var rem = Math.min(s.timerEndsAt - nowMs, s.minutes * 60000);
        return { block: b, status: 'running', session: s, remainingMs: Math.max(1, rem) };
      }
      if ((s = pick('timer_done'))) return { block: b, status: 'waiting', session: s, remainingMs: 0 };
      return { block: b, status: 'todo', session: null, remainingMs: 0 };
    });
    var pointsToday = 0;
    state.ledger.forEach(function (e) {
      if (e.kidId === kidId && e.date === today && e.points > 0 && EARN_TYPES[e.type]) pointsToday += e.points;
    });
    return {
      blocks: blocks,
      allDone: isDayComplete(state, kidId, today),
      plannedToday: blocks.length > 0,
      pointsToday: pointsToday
    };
  }

  /** §5 weeklySummary for the Mon–Sun week starting weekStart. */
  function weeklySummary(state, kidId, weekStart, today) {
    var weekEnd = addDays(weekStart, 6);
    var set = confirmedSet(state, kidId);
    var perDay = [];
    for (var i = 0; i < 7; i++) {
      var date = addDays(weekStart, i);
      var plan = planFor(state, kidId, date);
      var confirmed = plan.filter(function (b) { return set[b.id + '|' + date] === true; }).length;
      var minutes = 0;
      state.sessions.forEach(function (s) {
        if (s.kidId === kidId && s.date === date && s.status === 'confirmed') minutes += s.minutes;
      });
      var status;
      if (date > today) status = 'future';
      else if (!plan.length) status = 'off';
      else if (completeWith(state, kidId, date, set)) status = 'complete';
      else if (date === today) status = 'pending';
      else if (confirmed >= 1) status = 'partial';
      else status = 'missed';
      perDay.push({ date: date, status: status, planned: plan.length, confirmed: confirmed,
                    minutes: minutes, dayOff: isDayOff(state, kidId, date) });
    }
    var totalMinutes = 0, plannedBlocks = 0, confirmedBlocks = 0, daysPlanned = 0, daysComplete = 0;
    perDay.forEach(function (p) {
      totalMinutes += p.minutes;
      if (p.date <= today && p.status !== 'off') {
        daysPlanned++; plannedBlocks += p.planned; confirmedBlocks += p.confirmed;
      }
      if (p.status === 'complete') daysComplete++;
    });
    var asOf = today < weekEnd ? today : weekEnd;
    var streak = computeStreak(state, kidId, asOf, { asOfPending: weekEnd >= today });
    var earned = 0, spent = 0, refunded = 0, adj = 0;
    state.ledger.forEach(function (e) {
      if (e.kidId !== kidId || e.date < weekStart || e.date > weekEnd) return;
      if (EARN_TYPES[e.type]) earned += e.points;
      else if (e.type === 'redemption') spent -= e.points;
      else if (e.type === 'refund') refunded += e.points;
      else if (e.type === 'adjustment') adj += e.points;
    });
    var note = state.weeklyNotes && state.weeklyNotes[kidId + '|' + weekStart];
    return {
      weekStart: weekStart,
      weekEnd: weekEnd,
      perDay: perDay,
      minutes: totalMinutes,
      plannedBlocks: plannedBlocks,
      confirmedBlocks: confirmedBlocks,
      completionPct: plannedBlocks === 0 ? null : Math.round(100 * confirmedBlocks / plannedBlocks),
      daysPlanned: daysPlanned,
      daysComplete: daysComplete,
      currentStreak: streak.current,
      bestStreak: streak.best,
      pointsEarned: earned,
      pointsSpent: spent,
      pointsRefunded: refunded,
      adjustmentsNet: adj,
      balanceNow: balance(state, kidId),
      notes: note ? note.notes : '',
      checklist: note ? note.checklist : {}
    };
  }

  return {
    effectiveStatus: effectiveStatus,
    planFor: planFor,
    isPlannedDay: isPlannedDay,
    isDayComplete: isDayComplete,
    computeStreak: computeStreak,
    bonusesDue: bonusesDue,
    balance: balance,
    pendingTotal: pendingTotal,
    availableBalance: availableBalance,
    todayView: todayView,
    weeklySummary: weeklySummary
  };
});
