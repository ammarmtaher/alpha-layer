/* Alpha Layer core: schema.js — schema version, defaults, validateState, migrate.
 * Classic script. Browser: window.AL.schema. Node: module.exports. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var deps = isNode ? { util: require('./util.js') } : root.AL;
  var api = factory(deps);
  if (isNode) module.exports = api; else { root.AL = root.AL || {}; root.AL.schema = api; }
})(typeof self !== 'undefined' ? self : this, function (AL) {
  'use strict';
  var util = AL.util;

  var CURRENT_SCHEMA_VERSION = 1;
  // A hand-edited file with a huge value would freeze the tab on every PIN check.
  var MAX_PIN_ITERATIONS = 100000;
  var WEEKDAYS = util.WEEKDAYS;
  var SUBJECTS = ['math', 'english', 'other'];
  var SESSION_STATUSES = ['started', 'timer_done', 'confirmed', 'rejected'];
  var REJECT_REASONS = ['quit', 'parent', 'expired'];
  var LEDGER_TYPES = ['block', 'full_day_bonus', 'streak_bonus', 'redemption', 'refund', 'adjustment'];
  var REDEMPTION_STATUSES = ['requested', 'approved', 'denied', 'refunded'];
  var URL_RE = /^https?:\/\//;
  var HEX16 = /^[0-9a-f]{16}$/;
  var HEX64 = /^[0-9a-f]{64}$/;
  var ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

  // ---------- defaults (§8) ----------

  function defaultSettings() {
    return {
      pin: null,
      pointsPerBlock: 10,
      fullDayBonus: 5,
      streakMilestones: [{ days: 3, points: 5 }, { days: 7, points: 15 }],
      parentIdleMinutes: 5,
      reviewChecklist: [
        { id: 'c1', text: 'Look at minutes and completion together' },
        { id: 'c2', text: 'Celebrate one win' },
        { id: 'c3', text: 'Pick one thing to improve' },
        { id: 'c4', text: 'Check the plan and links for next week' },
        { id: 'c5', text: 'Choose a reward goal' }
      ]
    };
  }

  function defaultBlocks() {
    return [
      { id: 'blk_math', subject: 'math', label: 'Math (Khan Academy)', minutes: 25, url: 'https://www.khanacademy.org/math' },
      { id: 'blk_english', subject: 'english', label: 'Reading', minutes: 25, url: 'https://www.khanacademy.org/ela' }
    ];
  }

  function defaultPlanDays() {
    return { mon: defaultBlocks(), tue: defaultBlocks(), wed: defaultBlocks(), thu: defaultBlocks(),
             fri: defaultBlocks(), sat: [], sun: [] };
  }

  /** Default rewards without ids; the store generates the ids. */
  function defaultRewards() {
    return [
      { name: '15 min screen time', emoji: '📱', price: 30, active: true },
      { name: 'Choose dinner or dessert', emoji: '🍕', price: 50, active: true },
      { name: 'Outing', emoji: '🎡', price: 150, active: true },
      { name: 'Small toy', emoji: '🧸', price: 300, active: true }
    ];
  }

  /** Never persisted: settings.pin is null and createdAt is null. */
  function emptyState() {
    return {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      createdAt: null,
      settings: defaultSettings(),
      kids: [], plans: {}, daysOff: {}, sessions: [], ledger: [],
      rewards: [], redemptions: [], weeklyNotes: {}
    };
  }

  // ---------- primitive checks ----------

  function SchemaError(msg) { this.message = msg; this.isSchemaError = true; }
  function fail(msg) { throw new SchemaError(msg); }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isInt(v) { return typeof v === 'number' && Number.isInteger(v); }
  function isNonEmptyStr(v) { return typeof v === 'string' && v.trim().length > 0; }
  function isISO(v) { return typeof v === 'string' && ISO_RE.test(v) && !isNaN(Date.parse(v)); }
  function isMs(v) { return typeof v === 'number' && isFinite(v); }
  function has(obj, k) { return Object.prototype.hasOwnProperty.call(obj, k); }
  function need(cond, msg) { if (!cond) fail(msg); }

  // ---------- reusable field checks (also used by the store for input validation) ----------

  function checkBlock(b, path) {
    need(isObj(b), path + ' must be an object');
    need(isNonEmptyStr(b.id), path + '.id must be a non-empty string');
    need(SUBJECTS.indexOf(b.subject) >= 0, path + '.subject must be math, english or other');
    need(isNonEmptyStr(b.label), path + '.label must be a non-empty string');
    need(isInt(b.minutes) && b.minutes >= 1 && b.minutes <= 180, path + '.minutes must be an integer from 1 to 180');
    need(b.url === '' || (typeof b.url === 'string' && URL_RE.test(b.url)), path + '.url must be empty or start with http:// or https://');
  }

  function checkDays(days, path) {
    need(isObj(days), path + ' must be an object');
    var keys = Object.keys(days);
    need(keys.length === 7 && WEEKDAYS.every(function (k) { return has(days, k); }),
      path + ' must have exactly the keys mon … sun');
    WEEKDAYS.forEach(function (k) {
      need(Array.isArray(days[k]), path + '.' + k + ' must be an array');
      var seen = {};
      days[k].forEach(function (b, i) {
        checkBlock(b, path + '.' + k + '[' + i + ']');
        need(!has(seen, b.id), path + '.' + k + ': duplicate block id ' + b.id);
        seen[b.id] = true;
      });
    });
  }

  function checkKidFields(k, path) {
    need(isObj(k), path + ' must be an object');
    need(typeof k.name === 'string' && k.name.trim().length >= 1 && k.name.length <= 30, path + '.name must be 1–30 characters');
    need(isNonEmptyStr(k.avatar), path + '.avatar must be a non-empty string');
    need(isInt(k.age) && k.age >= 3 && k.age <= 18, path + '.age must be an integer from 3 to 18');
  }

  function checkMilestones(ms, path) {
    need(Array.isArray(ms), path + ' must be an array');
    var prev = 0;
    ms.forEach(function (m, i) {
      need(isObj(m) && isInt(m.days) && m.days >= 1 && isInt(m.points) && m.points >= 0,
        path + '[' + i + '] must be {days: integer >= 1, points: integer >= 0}');
      need(m.days > prev, path + ' must have unique days sorted ascending');
      prev = m.days;
    });
  }

  function checkChecklist(list, path) {
    need(Array.isArray(list), path + ' must be an array');
    var seen = {};
    list.forEach(function (c, i) {
      need(isObj(c) && isNonEmptyStr(c.id) && isNonEmptyStr(c.text), path + '[' + i + '] must be {id, text} with non-empty strings');
      need(!has(seen, c.id), path + ': duplicate id ' + c.id);
      seen[c.id] = true;
    });
  }

  function checkSettings(s) {
    need(isObj(s), 'settings must be an object');
    var p = s.pin;
    need(isObj(p) && typeof p.salt === 'string' && HEX16.test(p.salt) && typeof p.hash === 'string' && HEX64.test(p.hash) &&
      isInt(p.iterations) && p.iterations >= 1 && p.iterations <= MAX_PIN_ITERATIONS,
      'settings.pin must be {salt: 16 hex, hash: 64 hex, iterations 1–' + MAX_PIN_ITERATIONS + '}');
    need(isInt(s.pointsPerBlock) && s.pointsPerBlock >= 0, 'settings.pointsPerBlock must be an integer >= 0');
    need(isInt(s.fullDayBonus) && s.fullDayBonus >= 0, 'settings.fullDayBonus must be an integer >= 0');
    checkMilestones(s.streakMilestones, 'settings.streakMilestones');
    need(isInt(s.parentIdleMinutes) && s.parentIdleMinutes >= 1 && s.parentIdleMinutes <= 60, 'settings.parentIdleMinutes must be an integer 1–60');
    checkChecklist(s.reviewChecklist, 'settings.reviewChecklist');
  }

  function uniqueIds(arr, name) {
    var seen = {};
    arr.forEach(function (x) {
      need(!has(seen, x.id), name + ': duplicate id ' + x.id);
      seen[x.id] = x;
    });
    return seen;
  }

  // ---------- validateState ----------

  function check(st) {
    need(isObj(st), 'state must be an object');
    need(st.schemaVersion === CURRENT_SCHEMA_VERSION, 'schemaVersion must be ' + CURRENT_SCHEMA_VERSION);
    need(isISO(st.createdAt), 'createdAt must be an ISO string');
    checkSettings(st.settings);
    ['kids', 'sessions', 'ledger', 'rewards', 'redemptions'].forEach(function (k) {
      need(Array.isArray(st[k]), k + ' must be an array');
    });
    ['plans', 'daysOff', 'weeklyNotes'].forEach(function (k) {
      need(isObj(st[k]), k + ' must be an object');
    });

    // kids
    st.kids.forEach(function (k, i) {
      var p = 'kids[' + i + ']';
      checkKidFields(k, p);
      need(isNonEmptyStr(k.id), p + '.id must be a non-empty string');
      need(typeof k.active === 'boolean', p + '.active must be a boolean');
      need(isISO(k.createdAt), p + '.createdAt must be an ISO string');
    });
    var kids = uniqueIds(st.kids, 'kids');

    // plans
    var blockIdsByKid = {};
    Object.keys(st.plans).forEach(function (kidId) {
      need(has(kids, kidId), 'plans: unknown kid ' + kidId);
    });
    st.kids.forEach(function (k) {
      var versions = st.plans[k.id];
      var p = 'plans.' + k.id;
      need(Array.isArray(versions) && versions.length > 0, p + ' must be a non-empty array');
      var ids = {};
      var prev = null;
      versions.forEach(function (v, i) {
        need(isObj(v) && util.isDateStr(v.effectiveFrom), p + '[' + i + '].effectiveFrom must be a date');
        need(prev === null || v.effectiveFrom > prev, p + ' must be sorted by unique effectiveFrom');
        prev = v.effectiveFrom;
        checkDays(v.days, p + '[' + i + '].days');
        WEEKDAYS.forEach(function (d) { v.days[d].forEach(function (b) { ids[b.id] = true; }); });
      });
      blockIdsByKid[k.id] = ids;
    });

    // daysOff
    Object.keys(st.daysOff).forEach(function (kidId) {
      need(has(kids, kidId), 'daysOff: unknown kid ' + kidId);
      var arr = st.daysOff[kidId];
      need(Array.isArray(arr), 'daysOff.' + kidId + ' must be an array');
      var seen = {};
      arr.forEach(function (d) {
        need(util.isDateStr(d), 'daysOff.' + kidId + ' must hold dates');
        need(!has(seen, d), 'daysOff.' + kidId + ': duplicate date ' + d);
        seen[d] = true;
      });
    });

    // sessions
    st.sessions.forEach(function (s, i) {
      var p = 'sessions[' + i + ']';
      need(isObj(s), p + ' must be an object');
      need(isNonEmptyStr(s.id), p + '.id must be a non-empty string');
      need(has(kids, s.kidId), p + '.kidId must be a known kid');
      need(typeof s.blockId === 'string' && has(blockIdsByKid[s.kidId], s.blockId), p + '.blockId must exist in a plan version of its kid');
      need(util.isDateStr(s.date), p + '.date must be a date');
      need(SESSION_STATUSES.indexOf(s.status) >= 0, p + '.status is invalid');
      need(isMs(s.startedAt) && isMs(s.timerEndsAt), p + '.startedAt/timerEndsAt must be epoch ms');
      ['finishedAt', 'confirmRequestedAt', 'confirmedAt', 'rejectedAt'].forEach(function (f) {
        need(s[f] === null || isMs(s[f]), p + '.' + f + ' must be epoch ms or null');
      });
      need(s.rejectReason === null || REJECT_REASONS.indexOf(s.rejectReason) >= 0, p + '.rejectReason is invalid');
      need((s.status === 'rejected') === (s.rejectReason !== null), p + '.rejectReason must be set exactly when rejected');
      need(isInt(s.minutes) && s.minutes >= 1 && s.minutes <= 180, p + '.minutes must be an integer from 1 to 180');
      need(isNonEmptyStr(s.label), p + '.label must be a non-empty string');
      need(SUBJECTS.indexOf(s.subject) >= 0, p + '.subject is invalid');
    });
    var sessions = uniqueIds(st.sessions, 'sessions');

    // rewards
    st.rewards.forEach(function (r, i) {
      var p = 'rewards[' + i + ']';
      need(isObj(r) && isNonEmptyStr(r.id), p + '.id must be a non-empty string');
      need(isNonEmptyStr(r.name), p + '.name must be a non-empty string');
      need(typeof r.emoji === 'string', p + '.emoji must be a string');
      need(isInt(r.price) && r.price >= 1, p + '.price must be an integer >= 1');
      need(typeof r.active === 'boolean', p + '.active must be a boolean');
    });
    var rewards = uniqueIds(st.rewards, 'rewards');

    // redemptions
    st.redemptions.forEach(function (r, i) {
      var p = 'redemptions[' + i + ']';
      need(isObj(r) && isNonEmptyStr(r.id), p + '.id must be a non-empty string');
      need(has(kids, r.kidId), p + '.kidId must be a known kid');
      need(has(rewards, r.rewardId), p + '.rewardId must be a known reward');
      need(isNonEmptyStr(r.rewardName), p + '.rewardName must be a non-empty string');
      need(isInt(r.price) && r.price >= 1, p + '.price must be an integer >= 1');
      need(REDEMPTION_STATUSES.indexOf(r.status) >= 0, p + '.status is invalid');
      need(isISO(r.createdAt), p + '.createdAt must be an ISO string');
      need(r.decidedAt === null || isISO(r.decidedAt), p + '.decidedAt must be ISO or null');
      need(r.refundedAt === null || isISO(r.refundedAt), p + '.refundedAt must be ISO or null');
    });
    var redemptions = uniqueIds(st.redemptions, 'redemptions');

    // ledger
    var pairs = {}, balances = {};
    st.ledger.forEach(function (e, i) {
      var p = 'ledger[' + i + ']';
      need(isObj(e) && isNonEmptyStr(e.id), p + '.id must be a non-empty string');
      need(has(kids, e.kidId), p + '.kidId must be a known kid');
      need(util.isDateStr(e.date), p + '.date must be a date');
      need(LEDGER_TYPES.indexOf(e.type) >= 0, p + '.type is invalid');
      need(isInt(e.points) && e.points !== 0, p + '.points must be a non-zero integer');
      need(typeof e.note === 'string', p + '.note must be a string');
      need(isISO(e.createdAt), p + '.createdAt must be an ISO string');
      // Sign per type: earnings and refunds are positive, redemptions negative, adjustments either (non-zero).
      if (e.type === 'redemption') need(e.points < 0, p + '.points must be negative for redemption');
      else if (e.type !== 'adjustment') need(e.points > 0, p + '.points must be positive for ' + e.type);
      switch (e.type) {
        case 'block':
          need(typeof e.refId === 'string' && has(sessions, e.refId), p + '.refId must be a session id');
          need(sessions[e.refId].kidId === e.kidId && sessions[e.refId].date === e.date, p + ' must match its session kid and date');
          break;
        case 'full_day_bonus':
          need(e.refId === 'fd:' + e.kidId + ':' + e.date, p + '.refId must be fd:<kidId>:<date>');
          break;
        case 'streak_bonus':
          var pre = 'st:' + e.kidId + ':';
          need(typeof e.refId === 'string' && e.refId.indexOf(pre) === 0 &&
            /^\d{4}-\d{2}-\d{2}:\d+$/.test(e.refId.slice(pre.length)), p + '.refId must be st:<kidId>:<runStart>:<days>');
          break;
        case 'redemption':
        case 'refund':
          need(typeof e.refId === 'string' && has(redemptions, e.refId) && redemptions[e.refId].kidId === e.kidId,
            p + '.refId must be a redemption id of that kid');
          need(Math.abs(e.points) === redemptions[e.refId].price, p + '.points must equal the redemption price');
          break;
        case 'adjustment':
          need(e.refId === null, p + '.refId must be null for adjustment');
          need(e.note.trim().length > 0, p + '.note is required for adjustment');
          break;
      }
      if (e.type !== 'adjustment') {
        var key = e.type + '|' + e.refId;
        need(!has(pairs, key), p + ': duplicate (type, refId) ' + key);
        pairs[key] = true;
      }
      balances[e.kidId] = (balances[e.kidId] || 0) + e.points;
    });
    uniqueIds(st.ledger, 'ledger');
    Object.keys(balances).forEach(function (k) { need(balances[k] >= 0, 'balance of ' + k + ' is negative'); });

    // weeklyNotes
    Object.keys(st.weeklyNotes).forEach(function (key) {
      var parts = key.split('|');
      need(parts.length === 2 && has(kids, parts[0]) && util.isDateStr(parts[1]) && util.weekdayKey(parts[1]) === 'mon',
        'weeklyNotes key ' + key + ' must be <kidId>|<Monday>');
      var v = st.weeklyNotes[key];
      need(isObj(v) && typeof v.notes === 'string' && isObj(v.checklist) && isISO(v.updatedAt),
        'weeklyNotes.' + key + ' must be {notes, checklist, updatedAt}');
      Object.keys(v.checklist).forEach(function (c) {
        need(typeof v.checklist[c] === 'boolean', 'weeklyNotes.' + key + '.checklist values must be booleans');
      });
    });
  }

  /** Returns {ok: true, error: null} or {ok: false, error: '<reason>'}. Never throws for bad data. */
  function validateState(obj) {
    try { check(obj); return { ok: true, error: null }; } catch (e) {
      if (e && e.isSchemaError) return { ok: false, error: e.message };
      return { ok: false, error: 'invalid state (' + (e && e.message) + ')' };
    }
  }

  /** Brings an older state up to CURRENT_SCHEMA_VERSION. Throws Error on a version it can't handle. */
  function migrate(obj) {
    if (!isObj(obj)) throw new Error('state must be an object');
    var v = obj.schemaVersion;
    if (!isInt(v) || v < 1 || v > CURRENT_SCHEMA_VERSION) throw new Error('unsupported schemaVersion ' + JSON.stringify(v));
    var out = util.deepClone(obj);
    // v1 is the first version: no steps yet. Future steps go here: if (out.schemaVersion === 1) { ...; out.schemaVersion = 2; }
    return out;
  }

  /** Non-throwing wrapper around a field check, used by the store for input validation. */
  function tryCheck(fn, value, path) {
    try { fn(value, path); return null; } catch (e) { if (e && e.isSchemaError) return e.message; throw e; }
  }

  return {
    CURRENT_SCHEMA_VERSION: CURRENT_SCHEMA_VERSION,
    MAX_PIN_ITERATIONS: MAX_PIN_ITERATIONS,
    WEEKDAYS: WEEKDAYS,
    SUBJECTS: SUBJECTS,
    emptyState: emptyState,
    defaultSettings: defaultSettings,
    defaultPlanDays: defaultPlanDays,
    defaultRewards: defaultRewards,
    validateState: validateState,
    migrate: migrate,
    // input checks for the store; each returns null or an error message
    blockError: function (b, path) { return tryCheck(checkBlock, b, path || 'block'); },
    daysError: function (d, path) { return tryCheck(checkDays, d, path || 'days'); },
    kidFieldsError: function (k, path) { return tryCheck(checkKidFields, k, path || 'kid'); },
    milestonesError: function (m) { return tryCheck(checkMilestones, m, 'streakMilestones'); },
    checklistError: function (c) { return tryCheck(checkChecklist, c, 'reviewChecklist'); }
  };
});
