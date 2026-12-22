/* Alpha Layer core: store.js — createStore({storage, clock, rng}): persistence, PIN, every mutation, error codes.
 * Classic script. Browser: window.AL.store. Node: module.exports.
 * The store never touches localStorage directly: it only uses the injected `storage` adapter
 * ({getItem, setItem, removeItem}). localStorageAdapter() below is the only code that names localStorage.
 *
 * ============================== API REFERENCE (for UI devs) ==============================
 * Exports (AL.store):
 *   createStore({storage, clock, rng})  -> store. clock() = epoch ms, rng() = [0,1), storage = {getItem,setItem,removeItem}
 *   AlphaError                          class: {name:'AlphaError', code, message}; E_LOCKED also has retryAt (epoch ms)
 *   ERROR_CODES                         array of every code below
 *   STORAGE_KEY 'alphaLayer.v1', BACKUP_KEY 'alphaLayer.v1.backup', CORRUPT_PREFIX 'alphaLayer.v1.corrupt-'
 *   localStorageAdapter(win?)           adapter over window.localStorage, or null if unavailable (then use memory)
 *   memoryStorageAdapter()              in-memory adapter (data lost on reload)
 *
 * Error codes: E_AUTH E_LOCKED E_NOT_SETUP E_ALREADY_SETUP E_NOT_FOUND E_STATE E_TIMER_RUNNING E_ALREADY_DONE
 *   E_ACTIVE_SESSION E_NOT_PLANNED E_TOO_LATE E_EXPIRED E_FUNDS E_PENDING E_INVALID E_IMPORT E_STORAGE
 * Every mutation throws AlphaError on failure and then leaves memory and storage untouched.
 * 🔒 = parent function: first argument is the PIN, checked first (E_AUTH / E_LOCKED). Every mutation except
 * setupInitial/restoreBackup throws E_NOT_SETUP before setup. Return values are clones.
 *
 * PIN, setup and restore
 *   isSetUp()                          -> boolean: a valid stored state exists
 *   loadProblem()                      -> null | 'corrupt' (unreadable data copied to a corrupt-<ms> key and removed:
 *                                         offer setup or restore) | 'corrupt_kept' (copy failed, main key kept:
 *                                         offer only "Download raw data"; setup/restore throw E_STORAGE)
 *   corruptData()                      -> the unreadable raw string found in storage, or null
 *   setupInitial({pin, kids:[{name, avatar, age}]}) -> kids. First run only (E_ALREADY_SETUP). pin /^\d{4}$/
 *   restoreBackup(text)                Only before setup, no PIN (E_ALREADY_SETUP, E_IMPORT). File brings its PIN
 *   verifyPin(pin)                     -> boolean. 5 wrong in a row -> E_LOCKED (with retryAt) for 30 s
 *   🔒 setPin(pin, newPin)             New 4-digit PIN with a new salt (E_INVALID)
 *
 * Reads and housekeeping (no PIN)
 *   getState()                         -> deep clone of the state (emptyState() before setup)
 *   subscribe(fn)                      -> unsubscribe(). fn() after each successful write or changed reload
 *   reload()                           Re-read storage (call on the window 'storage' event)
 *   sweep()                            Ended timers -> timer_done; open sessions not dated today -> rejected{expired};
 *                                         award due bonuses. Idempotent; no write when nothing changed or before setup
 *   today() -> 'YYYY-MM-DD'            now() -> epoch ms
 *   balance(kidId) -> int              availableBalance(kidId) -> balance minus pending requests
 *   computeStreak(kidId)               -> {current, best, runStart, todayStatus: 'complete'|'pending'|'unplanned'}
 *   todayView(kidId)                   -> {blocks:[{block, status:'todo'|'running'|'waiting'|'done', session, remainingMs}],
 *                                          allDone, plannedToday, pointsToday}
 *   weeklySummary(kidId, weekStart?)   -> §5 summary; any date is moved back to its Monday (default: this week)
 *   ledgerFor(kidId)                   -> ledger entries, newest first
 *   activeSession(kidId)               -> the running session today, or null
 *   pendingConfirmations()             -> today's timer_done sessions, all kids, by timerEndsAt
 *   pendingRedemptions()               -> 'requested' redemptions, oldest first
 *
 * Date and plan helpers (read-only; dates are local 'YYYY-MM-DD'; omitted date = today; bad date -> E_INVALID)
 *   isValidDate(str) -> boolean        addDays(date, n) -> date        weekStartOf(date?) -> Monday on or before
 *   weekdayKey(date?) -> 'mon'…'sun'   compareDates(a, b) -> -1|0|1    weekdays() -> ['mon', …, 'sun']
 *   planFor(kidId, date?)              -> {effectiveFrom, days:{mon…sun}} version in effect that date, or null
 *                                         (ignores days off: use it to show/edit the weekly plan)
 *   blocksFor(kidId, date?)            -> blocks planned that date ([] on a day off, weekend or before the first plan)
 *   isPlannedDay(kidId, date?) -> bool isDayOff(kidId, date?) -> bool  daysOffFor(kidId) -> sorted dates
 *
 * Sessions
 *   startSession(kidId, blockId)       -> session. E_NOT_PLANNED, E_ACTIVE_SESSION, E_ALREADY_DONE, E_TOO_LATE
 *   finishTimer(sessionId)             -> session. started -> timer_done once ended (E_TIMER_RUNNING); idempotent
 *   requestConfirm(sessionId)          -> session. Kid pressed Done: finishTimer + confirmRequestedAt
 *   abandonSession(sessionId)          -> session. Kid Stop: running only (E_STATE) -> rejected{quit}, 0 points
 *   🔒 confirmSession(pin, sessionId)  -> session. timer_done today only (E_TIMER_RUNNING, E_STATE, E_EXPIRED);
 *                                         +pointsPerBlock, then bonuses
 *   🔒 rejectSession(pin, sessionId)   -> session. Redo: timer_done only -> rejected{parent}. While running:
 *                                         E_TIMER_RUNNING "Stop it first…" (stop it on the kid's timer screen)
 *   awardBonuses(kidId)                Append due full-day/streak bonuses (idempotent)
 *
 * Rewards and points
 *   requestRedemption(kidId, rewardId) -> redemption. E_NOT_FOUND (missing/inactive), E_PENDING, E_FUNDS
 *   🔒 approveRedemption(pin, id)      -> redemption. requested only (E_STATE), balance >= price (E_FUNDS)
 *   🔒 denyRedemption(pin, id)         -> redemption. requested only (E_STATE)
 *   🔒 refundRedemption(pin, id)       -> redemption. approved only (E_STATE); +price
 *   🔒 adjustPoints(pin, kidId, points, reason) -> ledger entry. Non-zero int, reason required (E_INVALID); E_FUNDS
 *
 * Kids, plans and settings
 *   🔒 addKid(pin, {name, avatar, age})         -> kid (default plan from today)
 *   🔒 updateKid(pin, kidId, {name?, avatar?, age?}) -> kid
 *   🔒 setKidActive(pin, kidId, bool)           -> kid
 *   🔒 setPlan(pin, kidId, days)                -> days with ids assigned. New version from today; E_INVALID;
 *                                                  E_ACTIVE_SESSION if a running block would leave today's plan
 *   🔒 setDayOff(pin, kidId, date, bool)        -> sorted days off. date >= today (E_INVALID);
 *                                                  E_ACTIVE_SESSION for (today, true) while a timer runs
 *   🔒 upsertReward(pin, {id?, name, emoji, price, active}) -> reward
 *   🔒 setRewardActive(pin, rewardId, bool)     -> reward
 *   🔒 updateSettings(pin, patch)               -> settings without pin. Keys: pointsPerBlock, fullDayBonus,
 *                                                  parentIdleMinutes, streakMilestones, reviewChecklist
 *   🔒 saveWeeklyNotes(pin, kidId, weekStart, {notes, checklist}) -> entry. weekStart must be a Monday
 *
 * Export and import
 *   🔒 exportJSON(pin)                 -> JSON text (pretty-printed state)
 *   🔒 importJSON(pin, text)           Validate (E_IMPORT), back up current data (E_STORAGE), replace. New PIN = file's
 * ========================================================================================== */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var deps = isNode ? {
    util: require('./util.js'), hash: require('./hash.js'),
    schema: require('./schema.js'), rules: require('./rules.js')
  } : root.AL;
  var api = factory(deps);
  if (isNode) module.exports = api; else { root.AL = root.AL || {}; root.AL.store = api; }
})(typeof self !== 'undefined' ? self : this, function (AL) {
  'use strict';
  var util = AL.util, hash = AL.hash, schema = AL.schema, rules = AL.rules;

  var STORAGE_KEY = 'alphaLayer.v1';
  var BACKUP_KEY = 'alphaLayer.v1.backup';
  var CORRUPT_PREFIX = 'alphaLayer.v1.corrupt-';
  var PIN_RE = /^\d{4}$/;
  var PIN_ITERATIONS = 1000;
  var MAX_FAILURES = 5;
  var LOCK_MS = 30000;
  var WEEKDAYS = util.WEEKDAYS;

  var ERROR_CODES = ['E_AUTH', 'E_LOCKED', 'E_NOT_SETUP', 'E_ALREADY_SETUP', 'E_NOT_FOUND', 'E_STATE',
    'E_TIMER_RUNNING', 'E_ALREADY_DONE', 'E_ACTIVE_SESSION', 'E_NOT_PLANNED', 'E_TOO_LATE', 'E_EXPIRED',
    'E_FUNDS', 'E_PENDING', 'E_INVALID', 'E_IMPORT', 'E_STORAGE'];

  class AlphaError extends Error {
    constructor(code, message, extra) {
      super(message || code);
      this.name = 'AlphaError';
      this.code = code;
      if (extra) Object.keys(extra).forEach(function (k) { this[k] = extra[k]; }, this);
    }
  }

  function fail(code, message, extra) { throw new AlphaError(code, message, extra); }

  var STOP_FIRST = 'A timer is running. Stop it first on the kid\'s timer screen, or wait for it to finish.';

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isInt(v) { return typeof v === 'number' && Number.isInteger(v); }

  /** Storage adapter over window.localStorage, or null when it is unavailable (app.js then uses memory). */
  function localStorageAdapter(win) {
    try {
      var ls = (win || (typeof window !== 'undefined' ? window : null)).localStorage;
      var probe = '__alphaLayer_probe__';
      ls.setItem(probe, probe); ls.removeItem(probe);
      return {
        getItem: function (k) { return ls.getItem(k); },
        setItem: function (k, v) { ls.setItem(k, v); },
        removeItem: function (k) { ls.removeItem(k); }
      };
    } catch (e) { return null; }
  }

  /** In-memory storage adapter (data is lost on reload). */
  function memoryStorageAdapter() {
    var data = {};
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function (k, v) { data[k] = String(v); },
      removeItem: function (k) { delete data[k]; }
    };
  }

  function createStore(opts) {
    opts = opts || {};
    var storage = opts.storage;
    var clock = opts.clock || function () { return Date.now(); };
    var rng = opts.rng || Math.random;
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' ||
        typeof storage.removeItem !== 'function') {
      throw new Error('createStore: a storage adapter {getItem, setItem, removeItem} is required');
    }

    var state = null;          // validated state, or null when not set up
    var lastRaw;               // raw string last read from / written to STORAGE_KEY (undefined = never read)
    var problem = null;        // null | 'corrupt' | 'corrupt_kept'
    var corruptRaw = null;
    var subscribers = [];
    var failures = 0, lockedUntil = 0;

    // ---------- persistence ----------

    function readRaw() {
      try { return storage.getItem(STORAGE_KEY); } catch (e) { fail('E_STORAGE', 'Could not read saved data'); }
    }

    function parseStored(raw) {
      var obj;
      try { obj = JSON.parse(raw); } catch (e) { return null; }
      try { obj = schema.migrate(obj); } catch (e) { return null; }
      return schema.validateState(obj).ok ? obj : null;
    }

    function handleCorrupt(raw) {
      corruptRaw = raw;
      try { storage.setItem(CORRUPT_PREFIX + clock(), raw); } catch (e) { problem = 'corrupt_kept'; return; }
      try { storage.removeItem(STORAGE_KEY); } catch (e) { problem = 'corrupt_kept'; return; }
      lastRaw = null;
      problem = 'corrupt';
    }

    /** Re-reads storage. Returns true when the in-memory state changed. */
    function reloadInternal() {
      var raw = readRaw();
      if (raw === lastRaw) return false;
      lastRaw = raw;
      if (raw === null) { var had = state !== null; state = null; return had; }
      var parsed = parseStored(raw);
      if (parsed) { state = parsed; problem = null; corruptRaw = null; return true; }
      state = null;
      handleCorrupt(raw);
      return true;
    }

    function notify() {
      subscribers.slice().forEach(function (fn) {
        try { fn(); } catch (e) { if (typeof console !== 'undefined') console.error(e); }
      });
    }

    // ---------- PIN ----------

    function checkPin(pin) {
      var now = clock();
      if (lockedUntil) {
        if (now < lockedUntil) {
          fail('E_LOCKED', 'Too many wrong PINs. Try again in ' + Math.ceil((lockedUntil - now) / 1000) + ' s.',
            { retryAt: lockedUntil });
        }
        lockedUntil = 0; failures = 0;
      }
      if (!state || !state.settings.pin) return false;
      var p = state.settings.pin;
      var ok = (typeof pin === 'string' || typeof pin === 'number') &&
        hash.hashPin(String(pin), p.salt, p.iterations) === p.hash;
      if (ok) { failures = 0; return true; }
      failures++;
      if (failures >= MAX_FAILURES) lockedUntil = now + LOCK_MS;
      return false;
    }

    function requirePin(pin) { if (!checkPin(pin)) fail('E_AUTH', 'Wrong PIN'); }

    function makeSalt() {
      var s = '';
      for (var i = 0; i < 16; i++) s += Math.floor(rng() * 16).toString(16);
      return s;
    }

    function makePinRecord(pin) {
      var salt = makeSalt();
      return { salt: salt, hash: hash.hashPin(pin, salt, PIN_ITERATIONS), iterations: PIN_ITERATIONS };
    }

    // ---------- ids ----------

    function idTaken(st, id) {
      if (!st) return false;
      return ['kids', 'sessions', 'ledger', 'rewards', 'redemptions'].some(function (k) {
        return st[k].some(function (x) { return x.id === id; });
      });
    }

    function newId(prefix, st, taken) {
      for (var i = 0; i < 100; i++) {
        var id = util.makeId(prefix, rng, clock);
        if (!idTaken(st, id) && !(taken && taken[id])) return id;
      }
      throw new AlphaError('E_STATE', 'Could not create a unique id');
    }

    // ---------- mutation core (§5 steps) ----------

    function sweepInto(d, ctx) {
      d.sessions.forEach(function (s) {
        if (s.status === 'started' && ctx.now >= s.timerEndsAt) {
          s.status = 'timer_done';
          s.finishedAt = s.timerEndsAt;
        }
        if ((s.status === 'started' || s.status === 'timer_done') && s.date !== ctx.today) {
          s.status = 'rejected';
          s.rejectReason = 'expired';
          s.rejectedAt = ctx.now;
        }
      });
      d.kids.forEach(function (k) { if (k.active) awardInto(d, k.id, ctx); });
    }

    function appendLedger(d, e, ctx) {
      if (e.type !== 'adjustment' && d.ledger.some(function (x) { return x.type === e.type && x.refId === e.refId; })) {
        fail('E_STATE', 'Ledger entry ' + e.type + ' ' + e.refId + ' already exists');
      }
      var entry = { id: newId('led', d), kidId: e.kidId, date: e.date, type: e.type, points: e.points,
                    refId: e.refId, note: e.note || '', createdAt: ctx.iso };
      d.ledger.push(entry);
      return entry;
    }

    function awardInto(d, kidId, ctx) {
      rules.bonusesDue(d, kidId, ctx.today).forEach(function (e) { appendLedger(d, e, ctx); });
    }

    /**
     * Runs one mutation. o.pin (when present) is verified first; o.setup marks setupInitial/restoreBackup.
     * fn(draft, ctx) changes the draft, or sets ctx.replace to a whole new state.
     */
    function mutate(o, fn) {
      if (reloadInternal()) notify();                                // step 1
      if (o.setup) {
        if (state) fail('E_ALREADY_SETUP', 'Already set up');
        if (problem === 'corrupt_kept') fail('E_STORAGE', 'Saved data could not be read or copied. Download the raw data first.');
      } else {
        if (!state) fail('E_NOT_SETUP', 'Not set up yet');
        if (Object.prototype.hasOwnProperty.call(o, 'pin')) requirePin(o.pin);
      }
      var now = clock();
      var ctx = { now: now, today: util.toDateStr(now), iso: util.toISO(now), replace: null };
      var draft = state ? util.deepClone(state) : null;              // step 2
      if (draft) sweepInto(draft, ctx);                              // step 3
      var result = fn(draft, ctx);                                   // step 4
      var next = ctx.replace || draft;
      var v = schema.validateState(next);                            // step 5
      if (!v.ok) fail('E_INVALID', v.error);
      var raw = JSON.stringify(next);
      if (raw !== lastRaw) {
        try { storage.setItem(STORAGE_KEY, raw); }                    // step 6
        catch (e) { fail('E_STORAGE', 'Could not save (storage full or unavailable)'); }
        state = next; lastRaw = raw; problem = null; corruptRaw = null;
        notify();                                                    // step 7
      }
      return util.deepClone(result);
    }

    // ---------- lookups ----------

    function findKid(d, kidId) {
      var k = d.kids.find(function (x) { return x.id === kidId; });
      if (!k) fail('E_NOT_FOUND', 'Kid not found');
      return k;
    }
    function findSession(d, id) {
      var s = d.sessions.find(function (x) { return x.id === id; });
      if (!s) fail('E_NOT_FOUND', 'Session not found');
      return s;
    }
    function findReward(d, id) {
      var r = d.rewards.find(function (x) { return x.id === id; });
      if (!r) fail('E_NOT_FOUND', 'Reward not found');
      return r;
    }
    function findRedemption(d, id) {
      var r = d.redemptions.find(function (x) { return x.id === id; });
      if (!r) fail('E_NOT_FOUND', 'Request not found');
      return r;
    }
    function runningSession(d, kidId, ctx) {
      return d.sessions.find(function (s) {
        return s.kidId === kidId && s.date === ctx.today && rules.effectiveStatus(s, ctx.now) === 'started';
      }) || null;
    }

    function cur() { return state || schema.emptyState(); }

    // ---------- import parsing ----------

    function parseImport(text) {
      var obj;
      if (typeof text !== 'string') fail('E_IMPORT', 'The file is not text');
      try { obj = JSON.parse(text); } catch (e) { fail('E_IMPORT', 'The file is not valid JSON'); }
      if (!isObj(obj)) fail('E_IMPORT', 'The file is not an Alpha Layer backup');
      if (!isInt(obj.schemaVersion) || obj.schemaVersion > schema.CURRENT_SCHEMA_VERSION || obj.schemaVersion < 1) {
        fail('E_IMPORT', 'Unsupported schemaVersion ' + JSON.stringify(obj.schemaVersion));
      }
      try { obj = schema.migrate(obj); } catch (e) { fail('E_IMPORT', e.message); }
      var v = schema.validateState(obj);
      if (!v.ok) fail('E_IMPORT', 'Invalid backup: ' + v.error);
      return obj;
    }

    // ---------- input normalisation ----------

    function cleanKid(input) {
      if (!isObj(input)) fail('E_INVALID', 'Kid details are missing');
      var k = { name: typeof input.name === 'string' ? input.name.trim() : input.name, avatar: input.avatar, age: input.age };
      var err = schema.kidFieldsError(k);
      if (err) fail('E_INVALID', err);
      return k;
    }

    function newKidRecord(d, input, ctx, taken) {
      var k = cleanKid(input);
      var kid = { id: newId('kid', d, taken), name: k.name, avatar: k.avatar, age: k.age, active: true, createdAt: ctx.iso };
      return kid;
    }

    function cleanMilestones(ms) {
      if (!Array.isArray(ms)) fail('E_INVALID', 'streakMilestones must be an array');
      var out = ms.map(function (m) { return isObj(m) ? { days: m.days, points: m.points } : m; });
      out.sort(function (a, b) { return (a && a.days) - (b && b.days); });
      var err = schema.milestonesError(out);
      if (err) fail('E_INVALID', err);
      return out;
    }

    function cleanChecklist(d, list) {
      if (!Array.isArray(list)) fail('E_INVALID', 'reviewChecklist must be an array');
      var taken = {};
      list.forEach(function (c) { if (isObj(c) && typeof c.id === 'string' && c.id) taken[c.id] = true; });
      var out = list.map(function (c) {
        if (!isObj(c)) return c;
        var id = c.id;
        if (id === undefined || id === null || id === '') { id = newId('chk', d, taken); taken[id] = true; }
        return { id: id, text: typeof c.text === 'string' ? c.text.trim() : c.text };
      });
      var err = schema.checklistError(out);
      if (err) fail('E_INVALID', err);
      return out;
    }

    /** §5 setPlan id rules. Returns clean days with every block id assigned. */
    function buildPlanDays(d, kidId, days) {
      if (!isObj(days)) fail('E_INVALID', 'days must be an object');
      var keys = Object.keys(days);
      if (keys.length !== 7 || !WEEKDAYS.every(function (k) { return Array.isArray(days[k]); })) {
        fail('E_INVALID', 'days must have exactly the keys mon … sun, each an array');
      }
      // ids already used anywhere for this kid or in the input: fresh ids must not collide.
      var taken = {};
      (d.plans[kidId] || []).forEach(function (v) {
        WEEKDAYS.forEach(function (k) { v.days[k].forEach(function (b) { taken[b.id] = true; }); });
      });
      WEEKDAYS.forEach(function (k) {
        days[k].forEach(function (b) { if (isObj(b) && typeof b.id === 'string' && b.id) taken[b.id] = true; });
      });
      var groups = {};
      var out = {};
      WEEKDAYS.forEach(function (k) {
        var usedToday = {};
        out[k] = days[k].map(function (b, i) {
          if (!isObj(b)) fail('E_INVALID', 'days.' + k + '[' + i + '] must be an object');
          var block = { id: b.id, subject: b.subject, label: typeof b.label === 'string' ? b.label.trim() : b.label,
                        minutes: b.minutes, url: typeof b.url === 'string' ? b.url.trim() : (b.url === undefined || b.url === null ? '' : b.url) };
          if (block.id === undefined || block.id === null || block.id === '') {
            var gk = JSON.stringify([block.subject, block.label, block.minutes, block.url]);
            var g = groups[gk] || (groups[gk] = { id: null });
            if (!usedToday[gk]) {
              if (!g.id) { g.id = newId('blk', d, taken); taken[g.id] = true; }
              block.id = g.id;
              usedToday[gk] = true;
            } else {
              block.id = newId('blk', d, taken); taken[block.id] = true;
            }
          }
          var err = schema.blockError(block, 'days.' + k + '[' + i + ']');
          if (err) fail('E_INVALID', err);
          return block;
        });
        var seen = {};
        out[k].forEach(function (b) {
          if (seen[b.id]) fail('E_INVALID', 'Duplicate block id ' + b.id + ' on ' + k);
          seen[b.id] = true;
        });
      });
      return out;
    }

    // ---------- the store API ----------

    var store = {};

    // PIN, setup and restore

    store.isSetUp = function () { return state !== null; };
    store.loadProblem = function () { return problem; };
    /** The unreadable raw value found at bootstrap (for "Download raw data"), or null. */
    store.corruptData = function () { return corruptRaw; };

    store.setupInitial = function (args) {
      return mutate({ setup: true }, function (_none, ctx) {
        if (!isObj(args)) fail('E_INVALID', 'Setup details are missing');
        if (typeof args.pin !== 'string' || !PIN_RE.test(args.pin)) fail('E_INVALID', 'The PIN must be 4 digits');
        if (!Array.isArray(args.kids)) fail('E_INVALID', 'kids must be an array');
        var st = schema.emptyState();
        st.createdAt = ctx.iso;
        st.settings.pin = makePinRecord(args.pin);
        var taken = {};
        args.kids.forEach(function (input) {
          var kid = newKidRecord(st, input, ctx, taken);
          taken[kid.id] = true;
          st.kids.push(kid);
          st.plans[kid.id] = [{ effectiveFrom: ctx.today, days: schema.defaultPlanDays() }];
          st.daysOff[kid.id] = [];
        });
        schema.defaultRewards().forEach(function (r) {
          r.id = newId('rwd', st);
          st.rewards.push({ id: r.id, name: r.name, emoji: r.emoji, price: r.price, active: r.active });
        });
        failures = 0; lockedUntil = 0;
        ctx.replace = st;
        return st.kids;
      });
    };

    store.restoreBackup = function (text) {
      return mutate({ setup: true }, function (_none, ctx) {
        ctx.replace = parseImport(text);
        failures = 0; lockedUntil = 0;
      });
    };

    store.verifyPin = function (pin) {
      if (reloadInternal()) notify();
      return checkPin(pin);
    };

    store.setPin = function (pin, newPin) {
      return mutate({ pin: pin }, function (d) {
        if (typeof newPin !== 'string' || !PIN_RE.test(newPin)) fail('E_INVALID', 'The new PIN must be 4 digits');
        d.settings.pin = makePinRecord(newPin);
      });
    };

    // Reads and housekeeping

    store.getState = function () { return util.deepClone(cur()); };

    store.subscribe = function (fn) {
      subscribers.push(fn);
      return function () {
        var i = subscribers.indexOf(fn);
        if (i >= 0) subscribers.splice(i, 1);
      };
    };

    store.reload = function () { if (reloadInternal()) notify(); };

    store.sweep = function () {
      if (reloadInternal()) notify();
      if (!state) return;           // never writes before setup
      mutate({}, function () {});   // the sweep runs as step 3; nothing is written when nothing changed
    };

    store.today = function () { return util.toDateStr(clock()); };
    store.now = function () { return clock(); };

    // Read-only date and plan helpers for the UI (§7: UI files must not use AL.util or AL.rules).

    function dateArg(date, name) {
      if (date === undefined || date === null) return store.today();
      if (!util.isDateStr(date)) fail('E_INVALID', (name || 'date') + ' must be a YYYY-MM-DD date');
      return date;
    }

    store.isValidDate = function (str) { return util.isDateStr(str); };
    store.addDays = function (date, n) {
      if (!isInt(n)) fail('E_INVALID', 'n must be a whole number');
      return util.addDays(dateArg(date), n);
    };
    store.weekStartOf = function (date) { return util.weekStart(dateArg(date)); };
    store.weekdayKey = function (date) { return util.weekdayKey(dateArg(date)); };
    store.compareDates = function (a, b) { return util.compareDates(dateArg(a, 'a'), dateArg(b, 'b')); };
    store.weekdays = function () { return WEEKDAYS.slice(); };

    store.planFor = function (kidId, date) {
      var d = dateArg(date), found = null;
      (cur().plans[kidId] || []).forEach(function (v) {
        if (v.effectiveFrom <= d && (!found || v.effectiveFrom > found.effectiveFrom)) found = v;
      });
      return found ? util.deepClone(found) : null;
    };
    store.blocksFor = function (kidId, date) { return util.deepClone(rules.planFor(cur(), kidId, dateArg(date))); };
    store.isPlannedDay = function (kidId, date) { return rules.isPlannedDay(cur(), kidId, dateArg(date)); };
    store.isDayOff = function (kidId, date) {
      var d = dateArg(date);
      return (cur().daysOff[kidId] || []).indexOf(d) >= 0;
    };
    store.daysOffFor = function (kidId) { return (cur().daysOff[kidId] || []).slice().sort(); };

    store.balance = function (kidId) { return rules.balance(cur(), kidId); };
    store.availableBalance = function (kidId) { return rules.availableBalance(cur(), kidId); };
    store.computeStreak = function (kidId) { return rules.computeStreak(cur(), kidId, store.today()); };
    store.todayView = function (kidId) {
      var now = clock();
      return util.deepClone(rules.todayView(cur(), kidId, util.toDateStr(now), now));
    };
    store.weeklySummary = function (kidId, weekStart) {
      var today = store.today();
      var ws = util.weekStart(weekStart && util.isDateStr(weekStart) ? weekStart : today);
      return util.deepClone(rules.weeklySummary(cur(), kidId, ws, today));
    };
    store.ledgerFor = function (kidId) {
      return util.deepClone(cur().ledger.filter(function (e) { return e.kidId === kidId; }).reverse());
    };
    store.activeSession = function (kidId) {
      var now = clock();
      var s = runningSession(cur(), kidId, { now: now, today: util.toDateStr(now) });
      return s ? util.deepClone(s) : null;
    };
    store.pendingConfirmations = function () {
      var now = clock(), today = util.toDateStr(now);
      var list = cur().sessions.filter(function (s) {
        return s.date === today && rules.effectiveStatus(s, now) === 'timer_done';
      });
      list.sort(function (a, b) { return a.timerEndsAt - b.timerEndsAt; });
      return util.deepClone(list);
    };
    store.pendingRedemptions = function () {
      var list = cur().redemptions.filter(function (r) { return r.status === 'requested'; });
      list = list.map(function (r, i) { return { r: r, i: i }; });
      list.sort(function (a, b) { return a.r.createdAt < b.r.createdAt ? -1 : (a.r.createdAt > b.r.createdAt ? 1 : a.i - b.i); });
      return util.deepClone(list.map(function (x) { return x.r; }));
    };

    // Sessions

    store.startSession = function (kidId, blockId) {
      return mutate({}, function (d, ctx) {
        findKid(d, kidId);
        var block = rules.planFor(d, kidId, ctx.today).find(function (b) { return b.id === blockId; });
        if (!block) fail('E_NOT_PLANNED', 'This block is not in today\'s plan');
        if (runningSession(d, kidId, ctx)) fail('E_ACTIVE_SESSION', 'Another timer is running. Stop it first, or wait for it to finish.');
        var done = d.sessions.some(function (s) {
          if (s.kidId !== kidId || s.blockId !== blockId || s.date !== ctx.today) return false;
          var st = rules.effectiveStatus(s, ctx.now);
          return st === 'confirmed' || st === 'timer_done';
        });
        if (done) fail('E_ALREADY_DONE', 'This block is already done or waiting for a parent today');
        var ends = ctx.now + block.minutes * 60000;
        if (ends > util.endOfDayMs(ctx.today)) fail('E_TOO_LATE', 'The timer would end after midnight');
        var s = {
          id: newId('ses', d), kidId: kidId, blockId: blockId, date: ctx.today, status: 'started',
          startedAt: ctx.now, timerEndsAt: ends, finishedAt: null, confirmRequestedAt: null, confirmedAt: null,
          rejectedAt: null, rejectReason: null, minutes: block.minutes, label: block.label, subject: block.subject
        };
        d.sessions.push(s);
        return s;
      });
    };

    function expiredCheck(s, ctx) {
      if ((s.status === 'rejected' && s.rejectReason === 'expired') || s.date !== ctx.today) {
        fail('E_EXPIRED', 'This session was from another day and has expired');
      }
    }

    /** Applies finishTimer to a draft session (after the sweep, an ended timer is already timer_done). */
    function finishInto(s, ctx) {
      expiredCheck(s, ctx);
      var st = rules.effectiveStatus(s, ctx.now);
      if (st === 'started') fail('E_TIMER_RUNNING', 'The timer is still running');
      if (st !== 'timer_done') fail('E_STATE', 'This session is not waiting to be finished');
      if (s.status === 'started') { s.status = 'timer_done'; s.finishedAt = s.timerEndsAt; }
    }

    store.finishTimer = function (sessionId) {
      return mutate({}, function (d, ctx) {
        var s = findSession(d, sessionId);
        finishInto(s, ctx);
        return s;
      });
    };

    store.requestConfirm = function (sessionId) {
      return mutate({}, function (d, ctx) {
        var s = findSession(d, sessionId);
        finishInto(s, ctx);
        if (s.confirmRequestedAt === null) s.confirmRequestedAt = ctx.now;
        return s;
      });
    };

    store.abandonSession = function (sessionId) {
      return mutate({}, function (d, ctx) {
        var s = findSession(d, sessionId);
        if (rules.effectiveStatus(s, ctx.now) !== 'started') fail('E_STATE', 'Only a running timer can be stopped');
        s.status = 'rejected'; s.rejectReason = 'quit'; s.rejectedAt = ctx.now;
        return s;
      });
    };

    store.confirmSession = function (pin, sessionId) {
      return mutate({ pin: pin }, function (d, ctx) {
        var s = findSession(d, sessionId);
        expiredCheck(s, ctx);
        var st = rules.effectiveStatus(s, ctx.now);
        if (st === 'started') fail('E_TIMER_RUNNING', 'The timer is still running');
        if (st !== 'timer_done') fail('E_STATE', 'This session is not waiting for a parent');
        if (s.status === 'started') s.finishedAt = s.timerEndsAt;
        s.status = 'confirmed';
        s.confirmedAt = ctx.now;
        var ppb = d.settings.pointsPerBlock;
        if (ppb > 0) appendLedger(d, { kidId: s.kidId, date: s.date, type: 'block', points: ppb, refId: s.id, note: '' }, ctx);
        awardInto(d, s.kidId, ctx);
        return s;
      });
    };

    /** The Redo action. PO clarification: a running session can't be redone; stop it on the timer screen first. */
    store.rejectSession = function (pin, sessionId) {
      return mutate({ pin: pin }, function (d, ctx) {
        var s = findSession(d, sessionId);
        var st = rules.effectiveStatus(s, ctx.now);
        if (st === 'started') fail('E_TIMER_RUNNING', STOP_FIRST);
        if (st !== 'timer_done') fail('E_STATE', 'Only a block waiting for a parent can be redone');
        if (s.status === 'started') s.finishedAt = s.timerEndsAt;
        s.status = 'rejected'; s.rejectReason = 'parent'; s.rejectedAt = ctx.now;
        return s;
      });
    };

    store.awardBonuses = function (kidId) {
      return mutate({}, function (d, ctx) {
        findKid(d, kidId);
        awardInto(d, kidId, ctx);
      });
    };

    // Rewards and points

    store.requestRedemption = function (kidId, rewardId) {
      return mutate({}, function (d, ctx) {
        findKid(d, kidId);
        var r = d.rewards.find(function (x) { return x.id === rewardId; });
        if (!r || !r.active) fail('E_NOT_FOUND', 'Reward not found');
        if (d.redemptions.some(function (x) { return x.kidId === kidId && x.rewardId === rewardId && x.status === 'requested'; })) {
          fail('E_PENDING', 'Already asked for this reward');
        }
        if (rules.availableBalance(d, kidId) < r.price) fail('E_FUNDS', 'Not enough points');
        var red = { id: newId('red', d), kidId: kidId, rewardId: r.id, rewardName: r.name, price: r.price,
                    status: 'requested', createdAt: ctx.iso, decidedAt: null, refundedAt: null };
        d.redemptions.push(red);
        return red;
      });
    };

    store.approveRedemption = function (pin, redemptionId) {
      return mutate({ pin: pin }, function (d, ctx) {
        var r = findRedemption(d, redemptionId);
        if (r.status !== 'requested') fail('E_STATE', 'This request was already decided');
        if (rules.balance(d, r.kidId) < r.price) fail('E_FUNDS', 'Not enough points');
        appendLedger(d, { kidId: r.kidId, date: ctx.today, type: 'redemption', points: -r.price, refId: r.id, note: r.rewardName }, ctx);
        r.status = 'approved'; r.decidedAt = ctx.iso;
        return r;
      });
    };

    store.denyRedemption = function (pin, redemptionId) {
      return mutate({ pin: pin }, function (d, ctx) {
        var r = findRedemption(d, redemptionId);
        if (r.status !== 'requested') fail('E_STATE', 'This request was already decided');
        r.status = 'denied'; r.decidedAt = ctx.iso;
        return r;
      });
    };

    store.refundRedemption = function (pin, redemptionId) {
      return mutate({ pin: pin }, function (d, ctx) {
        var r = findRedemption(d, redemptionId);
        if (r.status !== 'approved') fail('E_STATE', 'Only an approved request can be refunded');
        appendLedger(d, { kidId: r.kidId, date: ctx.today, type: 'refund', points: r.price, refId: r.id, note: r.rewardName }, ctx);
        r.status = 'refunded'; r.refundedAt = ctx.iso;
        return r;
      });
    };

    store.adjustPoints = function (pin, kidId, points, reason) {
      return mutate({ pin: pin }, function (d, ctx) {
        findKid(d, kidId);
        if (!isInt(points) || points === 0) fail('E_INVALID', 'Points must be a whole number other than 0');
        if (typeof reason !== 'string' || !reason.trim()) fail('E_INVALID', 'A reason is required');
        if (rules.balance(d, kidId) + points < 0) fail('E_FUNDS', 'The balance can\'t go below 0');
        return appendLedger(d, { kidId: kidId, date: ctx.today, type: 'adjustment', points: points, refId: null, note: reason.trim() }, ctx);
      });
    };

    // Kids, plans and settings

    store.addKid = function (pin, input) {
      return mutate({ pin: pin }, function (d, ctx) {
        var kid = newKidRecord(d, input, ctx);
        d.kids.push(kid);
        d.plans[kid.id] = [{ effectiveFrom: ctx.today, days: schema.defaultPlanDays() }];
        d.daysOff[kid.id] = [];
        return kid;
      });
    };

    store.updateKid = function (pin, kidId, patch) {
      return mutate({ pin: pin }, function (d) {
        var kid = findKid(d, kidId);
        if (!isObj(patch)) fail('E_INVALID', 'Nothing to update');
        var merged = {
          name: Object.prototype.hasOwnProperty.call(patch, 'name') ? patch.name : kid.name,
          avatar: Object.prototype.hasOwnProperty.call(patch, 'avatar') ? patch.avatar : kid.avatar,
          age: Object.prototype.hasOwnProperty.call(patch, 'age') ? patch.age : kid.age
        };
        var k = cleanKid(merged);
        kid.name = k.name; kid.avatar = k.avatar; kid.age = k.age;
        return kid;
      });
    };

    store.setKidActive = function (pin, kidId, bool) {
      return mutate({ pin: pin }, function (d) {
        var kid = findKid(d, kidId);
        if (typeof bool !== 'boolean') fail('E_INVALID', 'active must be true or false');
        kid.active = bool;
        return kid;
      });
    };

    store.setPlan = function (pin, kidId, days) {
      return mutate({ pin: pin }, function (d, ctx) {
        findKid(d, kidId);
        var clean = buildPlanDays(d, kidId, days);
        var running = runningSession(d, kidId, ctx);
        var versions = (d.plans[kidId] || []).filter(function (v) { return v.effectiveFrom < ctx.today; });
        versions.push({ effectiveFrom: ctx.today, days: clean });
        d.plans[kidId] = versions;
        if (running && !rules.planFor(d, kidId, ctx.today).some(function (b) { return b.id === running.blockId; })) {
          fail('E_ACTIVE_SESSION', STOP_FIRST);
        }
        awardInto(d, kidId, ctx);
        return clean;
      });
    };

    store.setDayOff = function (pin, kidId, date, bool) {
      return mutate({ pin: pin }, function (d, ctx) {
        findKid(d, kidId);
        if (!util.isDateStr(date) || date < ctx.today) fail('E_INVALID', 'A day off can only be set for today or later');
        if (typeof bool !== 'boolean') fail('E_INVALID', 'The value must be true or false');
        if (date === ctx.today && bool && runningSession(d, kidId, ctx)) fail('E_ACTIVE_SESSION', STOP_FIRST);
        var list = (d.daysOff[kidId] || []).filter(function (x) { return x !== date; });
        if (bool) list.push(date);
        list.sort();
        d.daysOff[kidId] = list;
        awardInto(d, kidId, ctx);
        return list;
      });
    };

    store.upsertReward = function (pin, reward) {
      return mutate({ pin: pin }, function (d) {
        if (!isObj(reward)) fail('E_INVALID', 'Reward details are missing');
        var existing = null;
        if (reward.id !== undefined && reward.id !== null && reward.id !== '') existing = findReward(d, reward.id);
        var r = {
          id: existing ? existing.id : newId('rwd', d),
          name: typeof reward.name === 'string' ? reward.name.trim() : (existing ? existing.name : reward.name),
          emoji: reward.emoji === undefined ? (existing ? existing.emoji : '') : reward.emoji,
          price: reward.price === undefined && existing ? existing.price : reward.price,
          active: reward.active === undefined ? (existing ? existing.active : true) : reward.active
        };
        if (!r.name) fail('E_INVALID', 'The reward needs a name');
        if (typeof r.emoji !== 'string') fail('E_INVALID', 'emoji must be a string');
        if (!isInt(r.price) || r.price < 1) fail('E_INVALID', 'The price must be a whole number of at least 1');
        if (typeof r.active !== 'boolean') fail('E_INVALID', 'active must be true or false');
        if (existing) Object.assign(existing, r); else d.rewards.push(r);
        return r;
      });
    };

    store.setRewardActive = function (pin, rewardId, bool) {
      return mutate({ pin: pin }, function (d) {
        var r = findReward(d, rewardId);
        if (typeof bool !== 'boolean') fail('E_INVALID', 'active must be true or false');
        r.active = bool;
        return r;
      });
    };

    var SETTINGS_KEYS = ['pointsPerBlock', 'fullDayBonus', 'parentIdleMinutes', 'streakMilestones', 'reviewChecklist'];

    store.updateSettings = function (pin, patch) {
      return mutate({ pin: pin }, function (d, ctx) {
        if (!isObj(patch)) fail('E_INVALID', 'Nothing to update');
        Object.keys(patch).forEach(function (k) {
          if (SETTINGS_KEYS.indexOf(k) < 0) fail('E_INVALID', 'Unknown setting ' + k);
        });
        var s = d.settings;
        ['pointsPerBlock', 'fullDayBonus'].forEach(function (k) {
          if (k in patch) {
            if (!isInt(patch[k]) || patch[k] < 0) fail('E_INVALID', k + ' must be a whole number >= 0');
            s[k] = patch[k];
          }
        });
        if ('parentIdleMinutes' in patch) {
          var m = patch.parentIdleMinutes;
          if (!isInt(m) || m < 1 || m > 60) fail('E_INVALID', 'parentIdleMinutes must be 1–60');
          s.parentIdleMinutes = m;
        }
        if ('streakMilestones' in patch) s.streakMilestones = cleanMilestones(patch.streakMilestones);
        if ('reviewChecklist' in patch) s.reviewChecklist = cleanChecklist(d, patch.reviewChecklist);
        return util.deepClone(Object.assign({}, s, { pin: undefined }));
      });
    };

    store.saveWeeklyNotes = function (pin, kidId, weekStart, data) {
      return mutate({ pin: pin }, function (d, ctx) {
        findKid(d, kidId);
        if (!util.isDateStr(weekStart) || util.weekdayKey(weekStart) !== 'mon') fail('E_INVALID', 'weekStart must be a Monday');
        data = data || {};
        var notes = data.notes === undefined ? '' : data.notes;
        var checklist = data.checklist === undefined ? {} : data.checklist;
        if (typeof notes !== 'string') fail('E_INVALID', 'notes must be text');
        if (!isObj(checklist) || Object.keys(checklist).some(function (k) { return typeof checklist[k] !== 'boolean'; })) {
          fail('E_INVALID', 'checklist must map item ids to true/false');
        }
        var entry = { notes: notes, checklist: util.deepClone(checklist), updatedAt: ctx.iso };
        d.weeklyNotes[kidId + '|' + weekStart] = entry;
        return entry;
      });
    };

    // Export and import

    store.exportJSON = function (pin) {
      if (reloadInternal()) notify();
      if (!state) fail('E_NOT_SETUP', 'Not set up yet');
      requirePin(pin);
      return JSON.stringify(state, null, 2);
    };

    store.importJSON = function (pin, text) {
      return mutate({ pin: pin }, function (d, ctx) {
        var next = parseImport(text);                                  // steps 1–3
        var currentRaw = lastRaw;
        try { storage.setItem(BACKUP_KEY, currentRaw); }               // step 4
        catch (e) { fail('E_STORAGE', 'Could not save a backup of the current data, so nothing was imported'); }
        ctx.replace = next;                                            // step 5
        failures = 0; lockedUntil = 0;
      });
    };

    // bootstrap
    reloadInternal();
    try { store.sweep(); } catch (e) { if (!(e instanceof AlphaError)) throw e; } // retried by the 60 s tick
    return store;
  }

  return {
    createStore: createStore,
    AlphaError: AlphaError,
    ERROR_CODES: ERROR_CODES,
    STORAGE_KEY: STORAGE_KEY,
    BACKUP_KEY: BACKUP_KEY,
    CORRUPT_PREFIX: CORRUPT_PREFIX,
    localStorageAdapter: localStorageAdapter,
    memoryStorageAdapter: memoryStorageAdapter
  };
});
