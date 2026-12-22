/* Alpha Layer core: util.js — local date helpers, cloning and ids.
 * Classic script. Browser: window.AL.util. Node: module.exports. */
(function (root, factory) {
  var isNode = typeof module === 'object' && module.exports;
  var api = factory();
  if (isNode) module.exports = api; else { root.AL = root.AL || {}; root.AL.util = api; }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  var DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /** Local 'YYYY-MM-DD' for an epoch-ms timestamp. */
  function toDateStr(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function parseDate(str) {
    var m = DATE_RE.exec(str);
    if (!m) throw new Error('Bad date string: ' + str);
    return { y: +m[1], m: +m[2], d: +m[3] };
  }

  /** true when str is a real calendar date in 'YYYY-MM-DD' form. */
  function isDateStr(str) {
    if (typeof str !== 'string' || !DATE_RE.test(str)) return false;
    var p = parseDate(str);
    if (p.y < 1000) return false;
    return toDateStr(new Date(p.y, p.m - 1, p.d).getTime()) === str;
  }

  /** Calendar arithmetic on local dates; uses new Date(y, m-1, d+n) so DST can't shift it. */
  function addDays(str, n) {
    var p = parseDate(str);
    return toDateStr(new Date(p.y, p.m - 1, p.d + n).getTime());
  }

  /** 'mon' … 'sun' */
  function weekdayKey(str) {
    var p = parseDate(str);
    return WEEKDAY_KEYS[new Date(p.y, p.m - 1, p.d).getDay()];
  }

  /** The Monday on or before the date. */
  function weekStart(str) {
    var p = parseDate(str);
    var dow = (new Date(p.y, p.m - 1, p.d).getDay() + 6) % 7; // Mon = 0
    return addDays(str, -dow);
  }

  /** -1, 0 or 1. Valid date strings compare correctly as strings. */
  function compareDates(a, b) { return a < b ? -1 : (a > b ? 1 : 0); }

  /** Epoch ms of 23:59:59.000 local on that date. */
  function endOfDayMs(str) {
    var p = parseDate(str);
    return new Date(p.y, p.m - 1, p.d, 23, 59, 59, 0).getTime();
  }

  function toISO(ms) { return new Date(ms).toISOString(); }

  /** Deep clone of JSON data (the state is pure JSON). */
  function deepClone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

  /** prefix_<time base36><6 random base36 chars>. rng and clock are injected. */
  function makeId(prefix, rng, clock) {
    var t = (typeof clock === 'function' ? clock() : Date.now());
    var r = typeof rng === 'function' ? rng : Math.random;
    var s = '';
    for (var i = 0; i < 6; i++) s += Math.floor(r() * 36).toString(36);
    return prefix + '_' + Math.floor(t).toString(36) + s;
  }

  return {
    WEEKDAYS: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
    toDateStr: toDateStr,
    isDateStr: isDateStr,
    addDays: addDays,
    weekdayKey: weekdayKey,
    weekStart: weekStart,
    compareDates: compareDates,
    endOfDayMs: endOfDayMs,
    toISO: toISO,
    deepClone: deepClone,
    makeId: makeId
  };
});
