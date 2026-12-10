/**
 * Briefing engine: the rules in docs/HOW-IT-WORKS.md.
 *
 *   buildBriefing(reader, tags, opts) -> the morning email  { subject, text, html, verdict, view, ... }
 *   buildWeekly(reader, tags, opts)   -> the weekly summary { subject, text, html, view }
 *   inspectExport(reader)             -> what the export contains, for the setup check
 *
 * Deterministic: a result depends only on the export, the tag list and opts
 * (exportTimeMs, webAppUrl, version, extraNotes). Nothing here reads the clock or uses
 * locale formatting. This file decides WHAT to say; Render.js decides how it looks.
 */

var SETTINGS = null;
function settings_() {
  if (typeof HB_SETTINGS !== 'undefined') return HB_SETTINGS;
  if (typeof require === 'function') return require('./Config.js').HB_SETTINGS;
  throw new Error('Config.gs is missing. Add it from the firstlight download, next to Code.gs.');
}

var AWAKE_STAGES = { 1: true, 3: true, 7: true };
var DAY = 86400000, HOUR = 3600000, MINUTE = 60000;
var CAUSE_TAGS = ['Sick', 'Alcohol', 'Late meal', 'Stress', 'Travel'];
var FEEL_TAGS = ['Good', 'OK', 'Rough'];

/* ---------- small helpers (no locale, no clock) ---------- */

function median(a) {
  if (!a.length) return null;
  var s = a.slice().sort(function (x, y) { return x - y; });
  var m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function mean(a) { if (!a.length) return null; var t = 0; for (var i = 0; i < a.length; i++) t += a[i]; return t / a.length; }
function sum(a) { var t = 0; for (var i = 0; i < a.length; i++) t += a[i]; return t; }
function sd(a) { if (a.length < 2) return 0; var m = mean(a), t = 0; for (var i = 0; i < a.length; i++) t += (a[i] - m) * (a[i] - m); return Math.sqrt(t / a.length); }
function r0(x) { return Math.round(x); }
function f1(x) { return (Math.round(x * 10) / 10).toFixed(1); }
function signed(x) { var v = Math.round(x); return (v > 0 ? '+' : v < 0 ? '-' : '+') + Math.abs(v); }
function signed1(x) { var v = Math.round(x * 10) / 10; return (v > 0 ? '+' : v < 0 ? '-' : '+') + Math.abs(v).toFixed(1); }
function thousands(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function epochDay(ms, offSec) { return Math.floor((ms + (offSec || 0) * 1000) / DAY); }
function dayToIso(d) { var t = new Date(d * DAY); return t.getUTCFullYear() + '-' + pad2(t.getUTCMonth() + 1) + '-' + pad2(t.getUTCDate()); }
function isoToDay(s) { var p = s.split('-'); return Math.floor(Date.UTC(+p[0], +p[1] - 1, +p[2]) / DAY); }
function dayLabel(d) { var t = new Date(d * DAY); return DOW[t.getUTCDay()] + ' ' + MON[t.getUTCMonth()] + ' ' + t.getUTCDate(); }
function shortDate(d) { var t = new Date(d * DAY); return MON[t.getUTCMonth()] + ' ' + t.getUTCDate(); }
function dowOf(d) { return DOW[new Date(d * DAY).getUTCDay()]; }
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function minutesOfDay(ms, offSec) { var t = new Date(ms + (offSec || 0) * 1000); return t.getUTCHours() * 60 + t.getUTCMinutes(); }

/** Log rows that record an export, each export once (a forced rerun logs the same export again). */
function distinctExports(log) {
  var seen = {}, out = [];
  (log || []).forEach(function (r) {
    if (!r.exportMs) return;
    var k = (r.file || '') + '@' + r.exportMs;
    if (!seen[k]) { seen[k] = true; out.push(r); }
  });
  return out;
}

/** The usual local time (minutes after midnight) exports arrived over the 14 days to `today`, or null with fewer than 3. */
function usualExportMinute(log, offSec, today) {
  var mins = distinctExports(log).filter(function (r) { var d = epochDay(r.exportMs, offSec); return d > today - 14 && d <= today; })
    .map(function (r) { return minutesOfDay(r.exportMs, offSec); });
  return mins.length >= 3 ? Math.round(median(mins)) : null;
}
function clock(min) {
  min = ((Math.round(min) % 1440) + 1440) % 1440;
  var h = Math.floor(min / 60), m = min % 60, ap = h < 12 ? 'AM' : 'PM';
  var h12 = h % 12 === 0 ? 12 : h % 12;
  return h12 + ':' + pad2(m) + ' ' + ap;
}
function tzLabel(offSec) { var h = (offSec || 0) / 3600; return 'UTC' + (h >= 0 ? '+' : '-') + Math.abs(h); }
function lowerBound(arr, key, x) { var lo = 0, hi = arr.length; while (lo < hi) { var m = (lo + hi) >> 1; if (arr[m][key] < x) lo = m + 1; else hi = m; } return lo; }
function lateOrder(m) { return m < 720 ? m + 1440 : m; }   // keeps times after midnight after the evening
function weightText(g) { return SETTINGS.units === 'metric' ? f1(g / 1000) + ' kg' : f1(g / 453.59237) + ' lb'; }
function weightDelta(g) { return SETTINGS.units === 'metric' ? signed1(g / 1000) + ' kg' : signed1(g / 453.59237) + ' lb'; }
function distanceText(m) { return SETTINGS.units === 'metric' ? f1(m / 1000) + ' km' : f1(m / 1609.344) + ' mi'; }

/* ---------- loading ---------- */

function perDayMax(rows) {
  // rows: [local_date, app_info_id, value]. Phone and watch both count; never add them up.
  return perDayByApp(rows).max;
}

/** Daily totals per app, and for each day the app with the largest total. */
function perDayByApp(rows) {
  var per = {}, max = {}, app = {}, byApp = {};
  rows.forEach(function (r) { if (r[0] == null) return; var k = r[0] + '|' + r[1]; per[k] = (per[k] || 0) + (r[2] || 0); });
  Object.keys(per).forEach(function (k) {
    var p = k.split('|'), d = +p[0], a = p[1];
    (byApp[a] = byApp[a] || {})[d] = per[k];
    if (max[d] == null || per[k] > max[d]) { max[d] = per[k]; app[d] = a; }
  });
  return { max: max, app: app, byApp: byApp };
}

/**
 * How fresh the export is, from the time each record was written to Health Connect
 * (last_modified_time; the record's own end time when that is missing). The fingerprint
 * changes whenever anything new is written, so an old file that Drive marks as modified is
 * recognised as already seen.
 */
var FRESHNESS_TABLES = [['sleep_session_record_table', 'end_time'], ['heart_rate_record_table', 'end_time'],
  ['steps_record_table', 'end_time'], ['active_calories_burned_record_table', 'end_time'], ['oxygen_saturation_record_table', 'time']];
function exportFreshness(reader) {
  var newest = null, sleepWrite = null, parts = [];
  FRESHNESS_TABLES.forEach(function (t) {
    var rows = reader.select(t[0], ['last_modified_time', t[1]]), mx = null;
    rows.forEach(function (r) { var v = r[0] != null ? r[0] : r[1]; if (v != null && (mx == null || v > mx)) mx = v; });
    parts.push(rows.length + ':' + (mx == null ? '' : mx));
    if (mx != null && (newest == null || mx > newest)) newest = mx;
    if (t[0] === 'sleep_session_record_table') sleepWrite = mx;
  });
  return { newestMs: newest, sleepWriteMs: sleepWrite, fingerprint: parts.join('|') };
}

function loadData(reader) {
  var sessions = reader.select('sleep_session_record_table', ['row_id', 'start_time', 'end_time', 'start_zone_offset', 'end_zone_offset'])
    .map(function (r) { return { id: r[0], s: r[1], e: r[2], off: r[3] || 0, offEnd: r[4] == null ? (r[3] || 0) : r[4] }; })
    .sort(function (a, b) { return a.s - b.s || a.id - b.id; });
  var stagesBy = {};
  reader.select('sleep_stages_table', ['parent_key', 'stage_start_time', 'stage_end_time', 'stage_type']).forEach(function (r) {
    (stagesBy[r[0]] = stagesBy[r[0]] || []).push({ s: r[1], e: r[2], t: r[3] });
  });
  var hr = reader.select('heart_rate_record_series_table', ['epoch_millis', 'beats_per_minute'])
    .map(function (r) { return { t: r[0], v: r[1] }; })
    .sort(function (a, b) { return a.t - b.t; });
  var spo2 = reader.select('oxygen_saturation_record_table', ['time', 'percentage'])
    .map(function (r) { return { t: r[0], v: r[1] }; }).sort(function (a, b) { return a.t - b.t; });
  var apps = {};
  reader.select('application_info_table', ['row_id', 'app_name', 'package_name']).forEach(function (r) { apps[r[0]] = r[1] || r[2] || 'an unnamed app'; });
  var stepsBy = perDayByApp(reader.select('steps_record_table', ['local_date', 'app_info_id', 'count']));
  var distBy = perDayByApp(reader.select('distance_record_table', ['local_date', 'app_info_id', 'distance']));
  var calBy = perDayByApp(reader.select('active_calories_burned_record_table', ['local_date', 'app_info_id', 'energy']));
  var steps = stepsBy.max;
  // Distance and active calories only count on days when the app that wrote them also saw
  // most of the day's steps: a phone left on a desk records a fraction of the day.
  function trusted(by) {
    var out = {};
    Object.keys(by.max).forEach(function (d) {
      var a = by.app[d], own = stepsBy.byApp[a] && stepsBy.byApp[a][d];
      if (!steps[d] || own == null || own >= SETTINGS.sourceCoverage * steps[d]) out[d] = by.max[d];
    });
    return out;
  }
  var distance = trusted(distBy), activeCal = trusted(calBy);
  Object.keys(activeCal).forEach(function (d) { activeCal[d] = activeCal[d] / 1000; });   // stored in small calories
  var point = function (r) { return { t: r[0], v: r[1] }; }, byT = function (a, b) { return a.t - b.t; };
  var weights = reader.select('weight_record_table', ['time', 'weight']).map(point).sort(byT);
  var bodyFat = reader.select('body_fat_record_table', ['time', 'percentage']).map(point).sort(byT);
  var workouts = reader.select('exercise_session_record_table', ['start_time', 'end_time', 'start_zone_offset'])
    .map(function (r) { return { day: epochDay(r[0], r[2]), s: r[0], e: r[1], mins: r[1] && r[0] ? (r[1] - r[0]) / MINUTE : 0 }; });
  return { sessions: sessions, stagesBy: stagesBy, hr: hr, spo2: spo2, steps: steps, distance: distance, activeCal: activeCal,
    weights: weights, bodyFat: bodyFat, workouts: workouts, naps: [], apps: apps, stepsApp: stepsBy.app,
    distanceHidden: Object.keys(distBy.max).length - Object.keys(distance).length, fresh: exportFreshness(reader) };
}

/** Lowest average heart rate over any restingWindowMinutes between t0 and t1 (at least 5 readings). */
function restingHr(hr, t0, t1) {
  var w = SETTINGS.restingWindowMinutes * MINUTE, best = null;
  var a = lowerBound(hr, 't', t0), b = a, total = 0;
  for (; a < hr.length && hr[a].t <= t1; a++) {
    while (b < hr.length && hr[b].t <= t1 && hr[b].t < hr[a].t + w) { total += hr[b].v; b++; }
    var n = b - a;
    if (n >= 5) { var m = total / n; if (best == null || m < best) best = m; }
    total -= hr[a].v;
  }
  return best;
}

/** Share of [t0, t1] covered by heart-rate readings; a gap counts as covered up to 15 minutes. */
function hrCoverage(hr, t0, t1) {
  if (t1 <= t0) return null;
  var cap = 15 * MINUTE, prev = t0, covered = 0;
  for (var i = lowerBound(hr, 't', t0); i < hr.length && hr[i].t <= t1; i++) { covered += Math.min(cap, hr[i].t - prev); prev = hr[i].t; }
  covered += Math.min(cap, t1 - prev);
  if (prev === t0) return 0;
  return Math.min(1, covered / (t1 - t0));
}

/* ---------- nights ---------- */

function buildNights(D) {
  var groups = [];
  D.sessions.forEach(function (s) {
    var g = groups[groups.length - 1];
    if (g && s.s - g.e < SETTINGS.mergeGapHours * HOUR) { g.ids.push(s.id); g.e = Math.max(g.e, s.e); g.offEnd = s.offEnd; }
    else groups.push({ ids: [s.id], s: s.s, e: s.e, off: s.off, offEnd: s.offEnd });
  });
  var nights = [], naps = [];
  groups.forEach(function (g) {
    var asleepIv = [], byType = {}, hasStages = false;
    g.ids.forEach(function (id) {
      (D.stagesBy[id] || []).forEach(function (st) {
        hasStages = true;
        byType[st.t] = (byType[st.t] || 0) + (st.e - st.s) / HOUR;
        if (!AWAKE_STAGES[st.t]) asleepIv.push([st.s, st.e]);
      });
    });
    if (!hasStages) asleepIv.push([g.s, g.e]);
    asleepIv.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    var segs = [];
    asleepIv.forEach(function (iv) {
      var last = segs[segs.length - 1];
      if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]); else segs.push([iv[0], iv[1]]);
    });
    var asleepMs = 0; segs.forEach(function (x) { asleepMs += x[1] - x[0]; });
    var asleepH = asleepMs / HOUR, inBedH = (g.e - g.s) / HOUR;
    if (inBedH < SETTINGS.minInBedHours) {
      if (inBedH * 60 >= SETTINGS.napMinMinutes) naps.push({ s: g.s, e: g.e, asleep: asleepH, day: epochDay(g.e, g.offEnd) });
      return;
    }
    var wakeups = 0, longestWake = 0;
    for (var w = 1; w < segs.length; w++) {
      var gap = (segs[w][0] - segs[w - 1][1]) / MINUTE;
      if (gap >= SETTINGS.wakeUpMinutes) { wakeups++; if (gap > longestWake) longestWake = gap; }
    }
    var hrVals = [];
    segs.forEach(function (x) { for (var i = lowerBound(D.hr, 't', x[0]); i < D.hr.length && D.hr[i].t <= x[1]; i++) hrVals.push(D.hr[i].v); });
    var ox = [];
    for (var j = lowerBound(D.spo2, 't', g.s); j < D.spo2.length && D.spo2[j].t <= g.e; j++) ox.push(D.spo2[j].v);
    var deep = byType[5] || 0, rem = byType[6] || 0;
    nights.push({
      day: epochDay(g.e, g.offEnd), start: g.s, end: g.e, off: g.offEnd,
      inBed: inBedH, asleep: asleepH, awake: Math.max(0, inBedH - asleepH),
      deep: deep, rem: rem, hasStageDetail: deep + rem > 0,
      wakeups: wakeups, longestWake: longestWake, nap: 0,
      hr: hrVals.length ? mean(hrVals) : null, spo2: ox.length ? mean(ox) : null, coverage: hrCoverage(D.hr, g.s, g.e),
      onsetMs: segs.length ? segs[0][0] : g.s,
      onsetMin: segs.length ? minutesOfDay(segs[0][0], g.off) : null, wakeMin: minutesOfDay(g.e, g.offEnd)
    });
  });
  // A nap counts toward the sleep of the night that follows it; the day's resting heart
  // rate is read between the two nights.
  naps.forEach(function (n) {
    for (var k = 0; k < nights.length; k++) if (nights[k].start >= n.e) { if (k === 0 || nights[k - 1].end <= n.s) nights[k].nap += n.asleep; break; }
  });
  for (var k = 1; k < nights.length; k++) {
    var t0 = nights[k - 1].end, t1 = nights[k].start;
    nights[k].dayRest = t1 - t0 <= 24 * HOUR ? restingHr(D.hr, t0, t1) : null;
    // night-time dip: how far the sleeping heart rate sits below the day before it
    var dayVals = [];
    if (t1 - t0 <= 24 * HOUR) for (var q = lowerBound(D.hr, 't', t0); q < D.hr.length && D.hr[q].t < t1; q++) dayVals.push(D.hr[q].v);
    var dayMean = dayVals.length >= 100 && hrCoverage(D.hr, t0, t1) >= 0.5 ? mean(dayVals) : null;
    nights[k].dip = dayMean && nights[k].hr != null ? 100 * (1 - nights[k].hr / dayMean) : null;
  }
  if (nights.length) { nights[0].dayRest = null; nights[0].dip = null; }
  D.naps = naps;
  return nights;
}

/* ---------- effort, from heart rate ---------- */

/**
 * Effort minutes per day, from heart-rate reserve (Karvonen): moderate from moderateHrr,
 * vigorous from vigorousHrr of the way from your resting rate to your maximum. Awake time
 * only (between nights). The maximum is your setting, else the higher of 208 - 0.7 x age
 * and your highest sustained reading. Returns { on: false, why } when it can't be measured.
 */
function effortModel(D, nights) {
  var age = SETTINGS.age, set = SETTINGS.maxHeartRate;
  if (!set && !age) return { on: false, why: 'set your age in Config.gs (age) to see effort minutes' };
  if (D.hr.length < 1000 || nights.length < 8) return { on: false, why: 'needs a week of heart-rate data' };
  var last = D.hr[D.hr.length - 1].t, gaps = [], i;
  for (i = lowerBound(D.hr, 't', last - 7 * DAY) + 1; i < D.hr.length; i++) gaps.push(D.hr[i].t - D.hr[i - 1].t);
  if (median(gaps) > 3 * MINUTE) return { on: false, why: 'needs heart rate about once a minute; this watch records less often' };
  var obs = 0;
  for (i = lowerBound(D.hr, 't', last - 180 * DAY) + 2; i < D.hr.length; i++) {
    if (D.hr[i].t - D.hr[i - 2].t > 5 * MINUTE) continue;
    var a = D.hr[i - 2].v, b = D.hr[i - 1].v, c = D.hr[i].v, m = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));   // median of 3
    if (m > obs) obs = m;
  }
  var formula = age ? 208 - 0.7 * age : 0;
  var max = set || Math.max(formula, obs);
  var rest = median(nights.slice(-30).map(function (n) { return n.dayRest; }).filter(function (x) { return x != null; }));
  if (rest == null || max <= rest + 20) return { on: false, why: 'needs a few days of daytime heart rate' };
  var mod = rest + SETTINGS.moderateHrr * (max - rest), vig = rest + SETTINGS.vigorousHrr * (max - rest);
  var byDay = {}, late = {};
  for (var k = 1; k < nights.length; k++) {
    var t0 = nights[k - 1].end, t1 = nights[k].start;
    if (t1 - t0 > 24 * HOUR) continue;
    var mm = 0, vv = 0, lateMin = 0, lateFrom = nights[k].onsetMs - SETTINGS.lateEffortHours * HOUR;
    for (var q = lowerBound(D.hr, 't', t0); q < D.hr.length && D.hr[q].t < t1; q++) {
      var nx = q + 1 < D.hr.length ? D.hr[q + 1].t : D.hr[q].t + MINUTE;
      var w = Math.min(2 * MINUTE, Math.max(0, nx - D.hr[q].t)) / MINUTE;
      if (D.hr[q].v >= vig) vv += w; else if (D.hr[q].v >= mod) mm += w; else continue;
      if (D.hr[q].t >= lateFrom) lateMin += w;
    }
    byDay[nights[k - 1].day] = { moderate: mm, vigorous: vv, total: mm + 2 * vv };   // vigorous counts double, as in the WHO guideline
    late[nights[k].day] = lateMin;
  }
  return { on: true, max: max, maxFrom: set ? 'your setting' : obs > formula ? 'your highest reading' : 'the age formula',
    rest: rest, mod: mod, vig: vig, byDay: byDay, late: late };
}

/* ---------- tags ---------- */

function indexTags(tags) {
  // tags: [{date:'YYYY-MM-DD', tag:'Sick'}]. Latest action wins; "Undo:<tag>" removes.
  var set = {};
  (tags || []).forEach(function (t) {
    if (!t || !t.date || !t.tag) return;
    var d = isoToDay(String(t.date)), tag = String(t.tag);
    if (tag.indexOf('Undo:') === 0) { if (set[d]) delete set[d][tag.slice(5)]; return; }
    (set[d] = set[d] || {})[tag] = true;
  });
  return {
    has: function (d, tag) { return !!(set[d] && set[d][tag]); },
    any: function (d) { return !!(set[d] && Object.keys(set[d]).some(function (k) { return CAUSE_TAGS.indexOf(k) >= 0; })); },
    list: function (d) { return set[d] ? Object.keys(set[d]) : []; }
  };
}

function excluded(night, T) { return T.has(night.day, 'Sick') || T.has(night.day - 1, 'Sick') || T.has(night.day, 'Alcohol'); }

/* ---------- baseline and state ---------- */

function baselineAt(nights, i, T, includeExcluded) {
  var vals = [];
  for (var k = i - 1; k >= 0 && vals.length < SETTINGS.baselineNights; k--) {
    if (nights[k].hr == null) continue;
    if (!includeExcluded && excluded(nights[k], T)) continue;
    vals.push(nights[k].hr);
  }
  if (vals.length < SETTINGS.minBaselineNights) return null;
  var m = median(vals);
  var mad = median(vals.map(function (v) { return Math.abs(v - m); }));
  var spread = Math.min(SETTINGS.spreadCeilingBpm, Math.max(SETTINGS.spreadFloorBpm, 1.4826 * mad));
  return { normal: m, spread: spread, n: vals.length };
}

function stateOf(hr, base) {
  if (hr == null || !base) return null;
  var d = hr - base.normal;
  if (d >= SETTINGS.strainedSpreads * base.spread) return 'STRAINED';
  if (d >= SETTINGS.elevatedSpreads * base.spread) return 'ELEVATED';
  return 'NORMAL';
}

function sleepLevel(h) { return h < SETTINGS.shortSleepHours ? 'bad' : h < SETTINGS.sleepNeedHours ? 'warn' : 'ok'; }
var STATE_LEVEL = { NORMAL: 'ok', ELEVATED: 'warn', STRAINED: 'bad' };
var STATE_WORD = { NORMAL: 'normal', ELEVATED: 'raised', STRAINED: 'high' };

/** The verdict for night i, from the rules alone. Shared by the daily email and the weekly summary. */
function assess(nights, i, T) {
  var N = nights[i], today = N.day;
  var base = baselineAt(nights, i, T, false), baseNote = null;
  if (!base) { base = baselineAt(nights, i, T, true); if (base) baseNote = 'Too few untagged nights, so tagged nights were counted in your normal today.'; }
  var state = stateOf(N.hr, base);
  var prev = i > 0 ? nights[i - 1] : null;
  var prevState = prev && prev.day >= today - 2 ? stateOf(prev.hr, base) : null;
  var recent = nights.slice(Math.max(0, i - SETTINGS.debtNights + 1), i + 1);
  var debt = 0; recent.forEach(function (n) { debt += SETTINGS.sleepNeedHours - n.asleep - n.nap; }); debt = Math.max(0, debt);   // long nights and naps pay debt back
  var short = N.asleep < SETTINGS.shortSleepHours;
  var prior = nights.slice(Math.max(0, i - SETTINGS.baselineNights), i);
  var usualAwake = median(prior.map(function (n) { return n.awake; }));
  var usualSpo2 = median(prior.filter(function (n) { return n.spo2 != null; }).map(function (n) { return n.spo2; }));

  var signals = [];
  if (prevState === 'ELEVATED' || prevState === 'STRAINED') signals.push(['second raised night in a row', 'second raised night']);
  if (N.spo2 != null && usualSpo2 != null && N.spo2 <= usualSpo2 - SETTINGS.spo2DropPoints) signals.push(['blood oxygen below your usual', 'low blood oxygen']);
  if (usualAwake != null && N.awake >= Math.max(2, 2 * usualAwake)) signals.push(['a very broken night', 'broken night']);
  if (T.has(today, 'Sick') || T.has(today - 1, 'Sick')) signals.push(['you tagged yourself sick', 'tagged sick']);

  var verdict, why, headline, rule;
  var thin = N.coverage != null && N.coverage < SETTINGS.minHrCoverage;
  if (state === 'STRAINED' && signals.length && thin) { verdict = 'EASY'; why = 'your heart rate is well above normal, but the watch missed part of the night'; headline = 'Heart rate high, partial night'; rule = 'heart rate at least ' + SETTINGS.strainedSpreads + 'x your usual spread above normal with a second signal; REST needs heart rate over ' + r0(100 * SETTINGS.minHrCoverage) + '% of the night, it covered ' + r0(100 * N.coverage) + '%'; }
  else if (state === 'STRAINED' && signals.length) { verdict = 'REST'; why = 'your heart rate is well above normal, plus ' + signals[0][0]; headline = 'Heart rate high + ' + signals[0][1]; rule = 'heart rate at least ' + SETTINGS.strainedSpreads + 'x your usual spread above normal, with a second signal'; }
  else if (state === 'STRAINED') { verdict = 'EASY'; why = 'your heart rate is well above normal'; headline = 'Heart rate well above normal'; rule = 'heart rate at least ' + SETTINGS.strainedSpreads + 'x your usual spread above normal, no second signal'; }
  else if (state === 'ELEVATED') { verdict = 'EASY'; why = 'your heart rate is above your usual range'; headline = 'Heart rate above your range'; rule = 'heart rate ' + SETTINGS.elevatedSpreads + '-' + SETTINGS.strainedSpreads + 'x your usual spread above normal'; }
  else if (short) { verdict = 'EASY'; why = 'you\'re short on actual sleep'; headline = 'Short on sleep'; rule = 'under ' + f1(SETTINGS.shortSleepHours) + ' h asleep'; }
  else if (debt >= SETTINGS.debtEasyHours) { verdict = 'EASY'; why = 'you\'ve built up sleep debt'; headline = 'Sleep debt building'; rule = 'sleep debt of ' + f1(SETTINGS.debtEasyHours) + ' h or more over ' + SETTINGS.debtNights + ' nights'; }
  else { verdict = 'GO'; why = 'recovered and rested'; headline = 'Recovered and rested'; rule = 'no rule fired'; }
  return { base: base, baseNote: baseNote, state: state, debt: debt, thin: thin, debtNights: recent.length, short: short,
    usualAwake: usualAwake, usualSpo2: usualSpo2, signals: signals, verdict: verdict, why: why, headline: headline, rule: rule };
}

var ADVICE = {
  REST: 'Stay low-key: short gentle walks at most, fluids, early night.',
  EASY: 'Walk or stretch for 20-30 minutes. No hard training.',
  GO: 'Normal activity and training are fine.'
};

/* ---------- the morning email ---------- */

function whenLabel(ms, off) { return dowOf(epochDay(ms, off)) + ' ' + clock(minutesOfDay(ms, off)); }
function hoursText(h) { return h < 48 ? r0(h) + ' hour' + (r0(h) === 1 ? '' : 's') : f1(h / 24) + ' days'; }
function pct(a, q) { if (!a.length) return null; var s = a.slice().sort(function (x, y) { return x - y; }); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; }

/** Context shared by the daily email, the weekly summary and the doctor summary. */
function context_(reader, tags) {
  var D = loadData(reader), nights = buildNights(D), T = indexTags(tags);
  return { D: D, nights: nights, T: T, E: effortModel(D, nights) };
}

/** The lowest 30-night normal in the last 180 days, sampled weekly. */
function lowestNormal(nights, i, T) {
  var best = null;
  for (var k = i; k >= 0 && nights[k].day > nights[i].day - 180; k -= 7) {
    var b = baselineAt(nights, k + 1, T, false);
    if (b && (!best || b.normal < best.normal)) best = { normal: b.normal, day: nights[k].day };
  }
  return best;
}

/** Days of the last n before (not including) day d with an effort reading, Sick days left out. */
function effortHistory(E, T, d, n) {
  var out = [];
  for (var x = d - n; x < d; x++) if (E.byDay[x] && !T.has(x, 'Sick') && !T.has(x + 1, 'Sick')) out.push(E.byDay[x].total);
  return out;
}
function weekEffort(E, T, lastDay) {
  var tot = 0, n = 0;
  for (var x = lastDay - 6; x <= lastDay; x++) if (E.byDay[x] && !T.has(x, 'Sick')) { tot += E.byDay[x].total; n++; }
  return n >= 5 ? tot * 7 / n : null;   // scaled to a full week when a day or two is missing
}

function buildBriefing(reader, tags, opts) {
  SETTINGS = settings_();
  opts = opts || {};
  var C = context_(reader, tags), D = C.D, nights = C.nights, T = C.T, E = C.E;
  var exportMs = opts.exportTimeMs, log = opts.log || [];
  var newestHr = D.hr.length ? D.hr[D.hr.length - 1].t : null;
  var common = { url: opts.webAppUrl || '', version: opts.version || '', extraNotes: opts.extraNotes || [] };

  if (!nights.length) return finish(simpleView('No sleep data', ['No sleep was recorded in this export.'], 0), 'no-sleep');
  var i = nights.length - 1, N = nights[i];
  if (exportMs != null && exportMs - N.end > SETTINGS.lastNightMaxAgeHours * HOUR) return noVerdict();
  var today = N.day, A = assess(nights, i, T), base = A.base;

  // --- tonight
  var usualOnset = median(nights.slice(Math.max(0, i - 13), i + 1).filter(function (n) { return n.onsetMin != null; })
    .map(function (n) { return lateOrder(n.onsetMin); }));
  var target = usualOnset == null ? null : Math.round((usualOnset - 60 * Math.min(SETTINGS.maxDebtRepayHours, A.debt)) / 15) * 15;
  var onsetSd = sd(nights.slice(Math.max(0, i - 6), i + 1).filter(function (n) { return n.onsetMin != null; })
    .map(function (n) { return lateOrder(n.onsetMin); })) / 60;

  // --- yesterday's activity
  var yday = today - 1;
  function usualOf(series) { var h = []; for (var d = today - 31; d < yday; d++) if (series[d] != null) h.push(series[d]); return median(h); }
  var ySteps = D.steps[yday], usualSteps = usualOf(D.steps);
  var yEffort = E.on ? E.byDay[yday] : null, effortHist = E.on ? effortHistory(E, T, yday, 28) : [];
  var usualEffort = effortHist.length >= 7 ? median(effortHist) : null;

  // --- data alerts, shown at the top in yellow
  var alerts = [];
  if (newestHr != null && exportMs != null && exportMs - newestHr > SETTINGS.staleHours * HOUR)
    alerts.push('Heart rate is ' + hoursText((exportMs - newestHr) / HOUR) + ' behind: the newest reading is from ' + whenLabel(newestHr, N.off) + '. Check the watch is syncing.');
  if (N.coverage != null && N.coverage < SETTINGS.minHrCoverage)
    alerts.push('Heart rate covers ' + r0(100 * N.coverage) + '% of the night, so the heart reading is less certain' + (A.thin && A.state === 'STRAINED' ? ' and REST was not called' : '') + '.');

  // --- side notes (short, only when they apply)
  var notes = [];
  // what the log says about earlier mornings
  var logged = {};
  log.forEach(function (r) { if (r.kind === 'briefing' && r.night && r.verdict) logged[r.night] = r.verdict; });
  if (i > 0 && nights[i - 1].day === yday) {
    var y = assess(nights, i - 1, T), yIso = dayToIso(yday);
    if (logged[yIso] && logged[yIso] !== y.verdict) notes.push('Yesterday revised: ' + logged[yIso] + ' to ' + y.verdict + ' after data that arrived late (' + y.why + ').');
    else if (!logged[yIso] && log.some(function (r) { return r.night && r.night < yIso; }))
      notes.push('Yesterday (' + dayLabel(yday) + ') had no briefing: it would have been ' + y.verdict + ' (' + y.why + ').');
  }
  if (logged[dayToIso(today)] && logged[dayToIso(today)] !== A.verdict) notes.push('Changed from ' + logged[dayToIso(today)] + ' earlier today, after newer data.');

  if ((ySteps != null && usualSteps && ySteps >= SETTINGS.bigDayFactor * usualSteps) || D.workouts.some(function (w) { return w.day === yday; }))
    notes.push('Big day yesterday: listen to your body.');
  var wk = [], four = [];
  for (var dd = yday - 6; dd <= yday; dd++) if (D.steps[dd] != null) wk.push(D.steps[dd]);
  for (dd = yday - 34; dd <= yday - 7; dd++) if (D.steps[dd] != null) four.push(D.steps[dd]);
  if (wk.length >= 5 && four.length >= 20 && mean(wk) >= SETTINGS.rampFactor * mean(four))
    notes.push('Steps this week are ' + r0(100 * mean(wk) / mean(four) - 100) + '% above your 4-week average.');
  if (E.on) {
    var thisWk = weekEffort(E, T, yday), prevWks = [];
    for (var w4 = 1; w4 <= 4; w4++) { var x4 = weekEffort(E, T, yday - 7 * w4); if (x4 != null) prevWks.push(x4); }
    if (thisWk != null && prevWks.length === 4 && thisWk > Math.max.apply(null, prevWks) && thisWk >= 60)
      notes.push('Effort this week: ' + r0(thisWk) + ' min, above your range of the last 4 weeks (' + r0(Math.min.apply(null, prevWks)) + ' to ' + r0(Math.max.apply(null, prevWks)) + ').');
  }
  var zoneChange = null;
  for (var k = i - 1; k >= 0 && nights[k].day >= today - SETTINGS.travelDays; k--) {
    if (nights[k].off !== N.off) { zoneChange = today - nights[k + 1].day + 1; notes.push('Time zone changed ' + zoneChange + ' day(s) ago (' + tzLabel(nights[k].off) + ' to ' + tzLabel(N.off) + '): a raised heart rate is expected.'); break; }
  }
  // likely reasons for a raised night, from data already in the export
  if ((A.state === 'ELEVATED' || A.state === 'STRAINED') && !T.any(today)) {
    var why = [];
    if (i > 0 && nights[i - 1].day === yday && nights[i - 1].asleep < SETTINGS.shortSleepHours) why.push('short sleep the night before (' + f1(nights[i - 1].asleep) + ' h)');
    var prevOnset = median(nights.slice(Math.max(0, i - 14), i).filter(function (n) { return n.onsetMin != null; }).map(function (n) { return lateOrder(n.onsetMin); }));
    if (prevOnset != null && N.onsetMin != null && lateOrder(N.onsetMin) - prevOnset >= 90) why.push('bedtime ' + f1((lateOrder(N.onsetMin) - prevOnset) / 60) + ' h later than usual');
    if (yEffort && usualEffort != null && yEffort.total >= Math.max(30, 1.5 * usualEffort)) {
      var top = effortHistory(E, T, yday, 21).every(function (x) { return x < yEffort.total; });
      why.push(top ? 'yesterday was your highest-effort day in 3 weeks (' + r0(yEffort.total) + ' min)' : 'a high-effort day yesterday (' + r0(yEffort.total) + ' min, usual ' + r0(usualEffort) + ')');
    } else if (ySteps != null && usualSteps && ySteps >= SETTINGS.bigDayFactor * usualSteps) why.push('a big day yesterday (' + thousands(ySteps) + ' steps)');
    if (E.on && E.late[today] >= SETTINGS.lateEffortMinutes) why.push(r0(E.late[today]) + ' min of effort within ' + SETTINGS.lateEffortHours + ' hours of bedtime');
    if (zoneChange) why.push('the time-zone change');
    if (A.signals.some(function (s) { return s[1] === 'broken night'; })) why.push('a broken night');
    if (why.length) notes.push('Possible reasons in your data: ' + why.join('; ') + '. Tag the night if you know the cause.');
  }
  // recovery after being sick
  var lastSick = null;
  for (var sd0 = today; sd0 > today - 14; sd0--) if (T.has(sd0, 'Sick')) { lastSick = sd0; break; }
  if (lastSick != null && lastSick < today && base && N.hr != null) {
    var peak = null;
    nights.forEach(function (n) { if (n.hr != null && n.day < today && n.day >= lastSick - 6 && n.day <= lastSick + 1 && (T.has(n.day, 'Sick') || T.has(n.day - 1, 'Sick'))) peak = Math.max(peak == null ? -99 : peak, n.hr - base.normal); });
    var above = N.hr - base.normal, raised = A.state === 'ELEVATED' || A.state === 'STRAINED';
    var prevBack = i > 0 && nights[i - 1].day > lastSick + 1 && nights[i - 1].hr != null && stateOf(nights[i - 1].hr, baselineAt(nights, i - 1, T, false)) === 'NORMAL';
    if (raised) notes.push('Day ' + (today - lastSick) + ' after being sick: heart rate ' + signed(above) + ' vs normal' + (peak != null && peak > above ? ', down from ' + signed(peak) + ' at the worst' : '') + '. Ease back in gradually.');
    else if (today > lastSick + 1 && !prevBack) notes.push('Back to your normal heart rate, ' + (today - lastSick) + ' day(s) after being sick.');
  }
  if (base) {
    var j30 = -1; for (k = i - 1; k >= 0; k--) if (nights[k].day <= today - 30) { j30 = k; break; }
    var then = j30 >= 0 ? baselineAt(nights, j30 + 1, T, false) : null;
    if (then && Math.abs(base.normal - then.normal) >= SETTINGS.trendBpm)
      notes.push('Your normal is ' + r0(base.normal) + ', ' + (base.normal > then.normal ? 'up ' : 'down ') + r0(Math.abs(base.normal - then.normal)) + ' from ' + r0(then.normal) + ' a month ago.');
    var all = baselineAt(nights, i, T, true);
    if (all && !A.baseNote && Math.abs(all.normal - base.normal) >= SETTINGS.secondNumberBpm)
      notes.push('Your normal would be ' + r0(all.normal) + ' if sick and alcohol nights were counted.');
  }
  if (A.baseNote) notes.push(A.baseNote);
  var usualAwakeNow = A.usualAwake;
  if (N.awake >= SETTINGS.awakeNoteHours && usualAwakeNow != null && N.awake >= 1.5 * usualAwakeNow)
    notes.push(f1(N.awake) + ' h awake in bed last night. If you are awake for more than about 20 minutes, getting up until you feel sleepy usually helps more than staying in bed.');
  notes = notes.concat(common.extraNotes);

  // --- red flags: each names its nights, so they can be tagged
  var flags = [], F = SETTINGS.flags;
  function tagged(tag, days) { var out = []; for (var d = today - days + 1; d <= today; d++) if (T.has(d, tag)) out.push(d); return out; }
  var a7 = tagged('Alcohol', 7), a30 = tagged('Alcohol', 30), s30 = tagged('Sick', 30);
  var bouts = 0, lastS = -99; s30.forEach(function (d) { if (d - lastS > 2) bouts++; lastS = d; });
  if (a7.length >= F.alcohol7) flags.push({ text: a7.length + ' alcohol nights in the last 7 days', days: a7 });
  else if (a30.length >= F.alcohol30) flags.push({ text: a30.length + ' alcohol nights in the last 30 days', days: a30 });
  if (s30.length >= F.sick30 || bouts >= F.sickBouts30)
    flags.push({ text: 'Sick ' + s30.length + ' night(s) in 30 days' + (bouts >= F.sickBouts30 ? ', in ' + bouts + ' separate bouts' : '') + '. Worth raising with a doctor', days: s30 });
  var last30 = nights.filter(function (n) { return n.day > today - 30 && n.day <= today; });
  var exN = last30.filter(function (n) { return excluded(n, T); }).length;
  if (last30.length && exN / last30.length > F.excludedShare) flags.push({ text: exN + ' of the last ' + last30.length + ' nights are excluded, so your normal rests on few nights', days: [] });
  var spikeDays = [];
  for (k = i; k >= 0 && nights[k].day > today - 14; k--) {
    if (T.any(nights[k].day)) continue;
    if (stateOf(nights[k].hr, baselineAt(nights, k, T, false)) === 'STRAINED') spikeDays.unshift(nights[k].day);
  }
  if (spikeDays.length >= F.spikes14) flags.push({ text: spikeDays.length + ' unexplained heart-rate spike' + (spikeDays.length === 1 ? '' : 's') + ' in 2 weeks. Tap ' + (spikeDays.length === 1 ? 'the date' : 'a date') + ' to tag what caused it', days: spikeDays, pick: true });
  // a slow rise that the rolling normal would absorb
  var low = base ? lowestNormal(nights, i, T) : null;
  if (low && base.normal - low.normal >= F.anchorGapBpm) {
    var steady = [7, 14, 21].every(function (back) {
      var kk = -1; for (var x = i; x >= 0; x--) if (nights[x].day <= today - back) { kk = x; break; }
      var b = kk >= 0 ? baselineAt(nights, kk + 1, T, false) : null;
      return b && b.normal - low.normal >= F.anchorGapBpm;
    });
    if (steady) {
      var causes = [], firstZone = null, sickN = 0, alcN = 0;
      for (k = 1; k <= i; k++) if (nights[k].day > low.day && nights[k].off !== nights[k - 1].off && firstZone == null) firstZone = nights[k].day;
      nights.forEach(function (n) { if (n.day > low.day) { if (T.has(n.day, 'Sick')) sickN++; if (T.has(n.day, 'Alcohol')) alcN++; } });
      if (firstZone != null) causes.push('a time-zone change (' + shortDate(firstZone) + ')');
      if (sickN) causes.push(sickN + ' sick night' + (sickN === 1 ? '' : 's'));
      if (alcN) causes.push(alcN + ' alcohol night' + (alcN === 1 ? '' : 's'));
      flags.push({ text: 'Your normal (' + r0(base.normal) + ') has stayed ' + r0(base.normal - low.normal) + ' bpm above your lowest this half-year (' + r0(low.normal) + ', ' + shortDate(low.day) + ') for 3 weeks' +
        (causes.length ? '. In that time: ' + causes.join(', ') : '') + '. A rolling normal hides a slow rise; if it keeps climbing or you feel unwell, raise it with a doctor', days: [] });
    }
  }
  // night-time dip: a small fall from day to night, night after night
  var dips = []; for (k = i; k >= 0 && nights[k].day > today - 14; k--) if (nights[k].dip != null) dips.push(nights[k]);
  var lowDips = dips.filter(function (n) { return n.dip < SETTINGS.dipLowPct; });
  if (dips.length >= 10 && lowDips.length >= F.lowDip14)
    flags.push({ text: 'Your heart rate fell less than ' + SETTINGS.dipLowPct + '% from day to night on ' + lowDips.length + ' of the last ' + dips.length + ' nights. In studies a small night-time dip goes with higher heart risk; worth raising with a doctor if it continues', days: [] });
  if (base && flags.length) ['Alcohol', 'Sick'].forEach(function (tag) {
    var diffs = nights.filter(function (n) { return n.hr != null && T.has(n.day, tag); }).map(function (n) { return n.hr - base.normal; });
    if (diffs.length) flags.push({ text: 'On ' + tag.toLowerCase() + ' nights your sleeping heart rate averaged ' + signed(mean(diffs)) + ' bpm vs normal', days: [], info: true });
  });

  // --- the three tiles
  var heart = base && A.state
    ? { label: 'Heart', value: String(r0(N.hr)), unit: 'bpm', status: STATE_WORD[A.state], level: STATE_LEVEL[A.state], ref: 'usual ' + r0(base.normal) + (A.thin ? ' · partial' : '') }
    : { label: 'Heart', value: N.hr != null ? String(r0(N.hr)) : '-', unit: 'bpm', status: 'learning', level: 'none', ref: 'needs ' + SETTINGS.minBaselineNights + ' nights' };
  var sLevel = sleepLevel(N.asleep);
  var sleepTile = { label: 'Sleep', value: f1(N.asleep), unit: 'h', status: { bad: 'short', warn: 'a bit short', ok: 'enough' }[sLevel], level: sLevel,
    ref: N.hasStageDetail ? 'deep ' + f1(N.deep) + ' · REM ' + f1(N.rem) : 'in bed ' + f1(N.inBed) + ' h' };
  var dLevel = A.debt >= SETTINGS.debtEasyHours ? 'bad' : A.debt >= SETTINGS.debtEasyHours / 2 ? 'warn' : 'ok';
  var debtTile = { label: A.debtNights + '-night debt', value: f1(A.debt), unit: 'h', status: { bad: 'high', warn: 'building', ok: 'low' }[dLevel], level: dLevel,
    ref: 'need ' + f1(SETTINGS.sleepNeedHours) + ' h/night' };

  // --- last 7 nights, oldest first
  var week = [];
  for (k = Math.max(0, i - 6); k <= i; k++) {
    var n = nights[k], st = stateOf(n.hr, baselineAt(nights, k, T, false));
    week.push({ day: n.day, dow: dowOf(n.day).slice(0, 2), hr: n.hr == null ? null : r0(n.hr), hrLevel: st ? STATE_LEVEL[st] : 'none',
      asleep: n.asleep, sleepLevel: sleepLevel(n.asleep), today: k === i, tags: T.list(n.day).filter(function (t) { return CAUSE_TAGS.indexOf(t) >= 0; }) });
  }

  // --- details, for reference only
  var det = [];
  det.push(['In bed', f1(N.inBed) + ' h (' + f1(N.asleep) + ' asleep, ' + f1(N.awake) + ' awake)']);
  if (N.onsetMin != null) det.push(['Asleep / up', clock(N.onsetMin) + ' to ' + clock(N.wakeMin)]);
  det.push(['Wake-ups', N.wakeups + (N.wakeups ? ' (longest ' + r0(N.longestWake) + ' min)' : '')]);
  if (N.nap) det.push(['Nap yesterday', f1(N.nap) + ' h (counted in the debt)']);
  if (N.spo2 != null) det.push(['Blood oxygen', r0(N.spo2) + '%' + (A.usualSpo2 != null ? ' (usual ' + r0(A.usualSpo2) + '%)' : '')]);
  if (N.coverage != null) det.push(['Heart-rate coverage', r0(100 * N.coverage) + '% of the night']);
  if (N.dip != null) {
    var dipHist = nights.slice(Math.max(0, i - 30), i).map(function (x) { return x.dip; }).filter(function (x) { return x != null; });
    det.push(['Night-time dip', r0(N.dip) + '%' + (dipHist.length >= 7 ? ' (usual ' + r0(pct(dipHist, 0.25)) + ' to ' + r0(pct(dipHist, 0.75)) + '%)' : '')]);
  }
  if (N.dayRest != null) {
    var usualRest = median(nights.slice(Math.max(0, i - 30), i).filter(function (x) { return x.dayRest != null; }).map(function (x) { return x.dayRest; }));
    det.push(['Daytime resting HR', r0(N.dayRest) + ' bpm' + (usualRest != null ? ' (usual ' + r0(usualRest) + ')' : '')]);
  }
  if (ySteps != null) det.push(['Steps yesterday', thousands(ySteps) + (usualSteps ? ' (usual ' + thousands(usualSteps) + ')' : '') + (D.apps[D.stepsApp[yday]] ? ', from ' + D.apps[D.stepsApp[yday]] : '')]);
  if (yEffort) det.push(['Effort yesterday', r0(yEffort.total) + ' min (' + r0(yEffort.moderate) + ' moderate, ' + r0(yEffort.vigorous) + ' vigorous' + (usualEffort ? '; usual ' + r0(usualEffort) : '') + ')']);
  if (D.activeCal[yday] != null) { var uc = usualOf(D.activeCal); det.push(['Active calories', thousands(D.activeCal[yday]) + ' kcal' + (uc ? ' (usual ' + thousands(uc) + ')' : '')]); }
  if (D.distance[yday] != null) det.push(['Distance yesterday', distanceText(D.distance[yday])]);
  else if (ySteps != null && D.distanceHidden) det.push(['Distance, calories', 'not shown: the app that recorded them saw under ' + r0(100 * SETTINGS.sourceCoverage) + '% of your steps']);
  det.push(['Bedtime spread', f1(onsetSd) + ' h over 7 nights']);
  if (base) det.push(['Heart thresholds', 'raised from ' + r0(base.normal + SETTINGS.elevatedSpreads * base.spread) + ', high from ' + r0(base.normal + SETTINGS.strainedSpreads * base.spread)]);

  var view = {
    kind: 'daily', day: today, iso: dayToIso(today), dateLabel: dayLabel(today),
    verdict: A.verdict, headline: A.headline, action: ADVICE[A.verdict], alerts: alerts,
    tiles: [heart, sleepTile, debtTile], week: week, tonight: target != null ? clock(target) : null,
    flags: flags, notes: notes, details: det, rule: A.rule,
    subject: A.verdict + ' · Sleep ' + f1(N.asleep) + ' h · HR ' + heart.status + ' · ' + dayLabel(today),
    url: common.url, version: common.version
  };
  var out = finish(view, 'briefing');
  out.verdict = A.verdict; out.state = A.state; out.hr = N.hr; out.normal = base ? base.normal : null;
  out.asleep = N.asleep; out.debt = A.debt; out.flags = flags.filter(function (f) { return !f.info; }).length; out.offsetSec = N.off;
  out.coverage = N.coverage; out.rule = A.rule;
  out.quiet = A.verdict === 'GO' && !out.flags && !alerts.length;   // calm mode skips these
  return out;

  function noVerdict() {
    var d0 = epochDay(exportMs, N.off), newest = D.fresh.newestMs, age = newest != null ? (exportMs - newest) / HOUR : null, lines, kind;
    var latest = 'The latest sleep in the export ended ' + dayLabel(N.day) + ' at ' + clock(N.wakeMin) + '.';
    var w0 = d0 * DAY - N.off * 1000 + HOUR, w1 = w0 + 4 * HOUR;   // 1 AM to 5 AM local
    if (age != null && age > SETTINGS.noVerdictStaleHours) {
      kind = 'stale';
      lines = ['The newest data in this export is from ' + whenLabel(newest, N.off) + ', ' + hoursText(age) + ' before the export. Nothing newer reached Health Connect, so last night isn\'t here.',
        'Either the export didn\'t really run, or your watch\'s data stopped reaching Health Connect. On the phone, open Samsung Health (or your watch\'s app) and check it can still write to Health Connect. If it looks stuck, restart the phone.',
        'firstlight sends the briefing as soon as a newer export arrives.', latest];
    } else if (exportMs > w1 && newestHr != null && newestHr > w1 && hrCoverage(D.hr, w0, w1) < 0.3) {
      kind = 'not-worn';
      lines = ['The watch recorded almost no heart rate between 1 AM and 5 AM, so it probably wasn\'t worn or was switched off. There is no night to judge today.', latest];
    } else {
      kind = 'sleep-late';
      lines = ['Last night\'s sleep hasn\'t reached Health Connect yet. Other data is up to date' + (newest != null ? ' (newest from ' + whenLabel(newest, N.off) + ')' : '') + '.',
        'Samsung Health usually writes sleep soon after you wake, but sometimes hours later. firstlight sends the briefing as soon as an export has it.', latest];
      var wakes = nights.slice(-7).map(function (n) { return n.wakeMin; }).filter(function (x) { return x != null; });
      var expMin = minutesOfDay(exportMs, N.off), usualWake = wakes.length >= 3 ? median(wakes) : null;
      if (usualWake != null && expMin < usualWake - 30)
        lines.splice(1, 0, 'This export was made at ' + clock(expMin) + ', before you usually wake (' + clock(usualWake) + '), so it could not include last night. If exports keep arriving this early, see Troubleshooting in the setup guide.');
    }
    var r = finish(simpleView('No verdict yet', lines, d0, N.off), 'no-verdict');
    r.noVerdict = kind;
    return r;
  }
  function simpleView(title, lines, d, off) {
    return { kind: 'simple', day: d, iso: dayToIso(d), dateLabel: dayLabel(d), title: title, lines: lines.concat(common.extraNotes),
      subject: title + ' · ' + dayLabel(d), url: '', version: common.version, offsetSec: off != null ? off : null };
  }
  function finish(v, kind) {
    var r = renderEmail(v);
    return { subject: r.subject, text: r.text, html: r.html, view: v, verdict: null, day: v.iso, kind: kind,
      offsetSec: v.offsetSec != null ? v.offsetSec : null, newestMs: D.fresh.newestMs, fingerprint: D.fresh.fingerprint };
  }
}

/* ---------- the weekly summary ---------- */

function buildWeekly(reader, tags, opts) {
  SETTINGS = settings_();
  opts = opts || {};
  var C = context_(reader, tags), D = C.D, nights = C.nights, T = C.T, E = C.E;
  if (!nights.length) return null;
  var i = nights.length - 1, today = nights[i].day, off = nights[i].off;
  var thisWeek = [], lastWeek = [];
  for (var k = i; k >= 0 && nights[k].day > today - 14; k--) (nights[k].day > today - 7 ? thisWeek : lastWeek).push(k);
  thisWeek.reverse(); lastWeek.reverse();

  var counts = { GO: 0, EASY: 0, REST: 0 }, days = [];
  thisWeek.forEach(function (k) {
    var a = assess(nights, k, T); counts[a.verdict]++;
    days.push({ day: nights[k].day, dow: dowOf(nights[k].day).slice(0, 2), verdict: a.verdict, asleep: nights[k].asleep, hr: nights[k].hr == null ? null : r0(nights[k].hr) });
  });
  function avg(ks, f) { var v = ks.map(function (k) { return f(nights[k]); }).filter(function (x) { return x != null; }); return v.length ? mean(v) : null; }
  function daySeries(series, from, to) { var v = []; for (var d = from; d <= to; d++) if (series[d] != null) v.push(series[d]); return v; }
  var tw0 = today - 7, tw1 = today - 1, lw0 = today - 14, lw1 = today - 8;   // activity days end yesterday
  var rows = [];
  function row(label, a, b, fmt, deltaFmt) {
    if (a == null) return;
    rows.push([label, fmt(a), b == null ? '-' : fmt(b), b == null ? '' : deltaFmt(a - b)]);
  }
  var hNum = function (x) { return f1(x) + ' h'; }, hDelta = function (x) { return signed1(x) + ' h'; };
  row('Sleep a night', avg(thisWeek, function (n) { return n.asleep; }), avg(lastWeek, function (n) { return n.asleep; }), hNum, hDelta);
  row('Deep + REM', avg(thisWeek, function (n) { return n.hasStageDetail ? n.deep + n.rem : null; }), avg(lastWeek, function (n) { return n.hasStageDetail ? n.deep + n.rem : null; }), hNum, hDelta);
  row('Sleeping heart rate', avg(thisWeek, function (n) { return n.hr; }), avg(lastWeek, function (n) { return n.hr; }), function (x) { return r0(x) + ' bpm'; }, function (x) { return signed(x); });
  row('Daytime resting HR', avg(thisWeek, function (n) { return n.dayRest; }), avg(lastWeek, function (n) { return n.dayRest; }), function (x) { return r0(x) + ' bpm'; }, function (x) { return signed(x); });
  row('Night-time dip', avg(thisWeek, function (n) { return n.dip; }), avg(lastWeek, function (n) { return n.dip; }), function (x) { return r0(x) + '%'; }, function (x) { return signed(x); });
  row('Wake-ups a night', avg(thisWeek, function (n) { return n.wakeups; }), avg(lastWeek, function (n) { return n.wakeups; }), f1, signed1);
  var st = daySeries(D.steps, tw0, tw1), sl = daySeries(D.steps, lw0, lw1);
  row('Steps a day', st.length ? mean(st) : null, sl.length ? mean(sl) : null, thousands, function (x) { return (x >= 0 ? '+' : '-') + thousands(Math.abs(x)); });
  var ct = daySeries(D.activeCal, tw0, tw1), cl = daySeries(D.activeCal, lw0, lw1);
  if (ct.length >= 4) row('Active calories a day', mean(ct), cl.length >= 4 ? mean(cl) : null, function (x) { return thousands(x) + ' kcal'; }, function (x) { return (x >= 0 ? '+' : '-') + thousands(Math.abs(x)); });
  var dt = daySeries(D.distance, tw0, tw1), dl = daySeries(D.distance, lw0, lw1);
  if (dt.length >= 4) row('Distance a day', mean(dt), dl.length >= 4 ? mean(dl) : null, distanceText, function (x) { return (x >= 0 ? '+' : '-') + distanceText(Math.abs(x)); });
  var wkT = D.workouts.filter(function (w) { return w.day >= tw0 && w.day <= tw1; }), wkL = D.workouts.filter(function (w) { return w.day >= lw0 && w.day <= lw1; });
  rows.push(['Workouts logged', wkT.length + (wkT.length ? ' (' + r0(sum(wkT.map(function (w) { return w.mins; }))) + ' min)' : ''), String(wkL.length), signed(wkT.length - wkL.length)]);
  var napsT = D.naps.filter(function (n) { return n.day >= tw0 && n.day <= today; }).length;
  if (napsT) rows.push(['Naps', String(napsT), '', '']);

  // sleep timing, and whether it is steadier than last week
  function timing(ks) {
    var on = ks.map(function (k) { return nights[k].onsetMin; }).filter(function (x) { return x != null; }).map(lateOrder);
    var wk = ks.map(function (k) { return nights[k].wakeMin; });
    return { on: on, wake: wk, onSd: sd(on) / 60, wakeSd: sd(wk) / 60 };
  }
  var tt = timing(thisWeek), tl = timing(lastWeek);
  function steadier(a, b) { return tl.wake.length < 5 || tt.wake.length < 5 ? '' : a <= b - 0.25 ? ', steadier than last week' : a >= b + 0.25 ? ', less regular than last week' : ''; }
  var habits = [['Usual bedtime', tt.on.length ? clock(median(tt.on)) + ' (varies ' + f1(tt.onSd) + ' h' + steadier(tt.onSd, tl.onSd) + ')' : '-'],
    ['Usual wake time', tt.wake.length ? clock(median(tt.wake)) + ' (varies ' + f1(tt.wakeSd) + ' h' + steadier(tt.wakeSd, tl.wakeSd) + ')' : '-']];

  var base = baselineAt(nights, i + 1, T, false), body = [], j30 = -1;
  for (k = i; k >= 0; k--) if (nights[k].day <= today - 30) { j30 = k; break; }
  var then = j30 >= 0 ? baselineAt(nights, j30 + 1, T, false) : null, low = base ? lowestNormal(nights, i, T) : null;
  if (base) body.push(['Your normal (sleeping HR)', r0(base.normal) + ' bpm' + (then ? ' (' + signed(base.normal - then.normal) + ' in 30 days)' : '') +
    (low && base.normal - low.normal >= 2 ? '; lowest this half-year ' + r0(low.normal) + ' (' + shortDate(low.day) + ')' : '')]);
  if (D.weights.length) {
    var w = D.weights[D.weights.length - 1], ago = Math.floor((nights[i].end - w.t) / DAY), wOld = null;
    for (k = D.weights.length - 1; k >= 0; k--) if (D.weights[k].t <= w.t - 30 * DAY) { wOld = D.weights[k]; break; }
    var recent = D.weights.filter(function (x) { return x.t > w.t - 7 * DAY; });
    body.push(['Weight', weightText(w.v) + (recent.length >= 3 ? ' (7-day average ' + weightText(mean(recent.map(function (x) { return x.v; }))) + ')' : '') +
      (wOld ? ' (' + weightDelta(w.v - wOld.v) + ' in 30+ days)' : '') + ', ' + (ago <= 0 ? 'today' : ago + ' day' + (ago === 1 ? '' : 's') + ' ago')]);
  } else body.push(['Weight', 'no weigh-ins recorded']);
  if (D.bodyFat.length) body.push(['Body fat', f1(D.bodyFat[D.bodyFat.length - 1].v) + '%']);

  // activity, measured from heart rate
  var activity = [];
  if (E.on) {
    var eW = [], active = 0, sick = 0;
    for (var d = tw0; d <= tw1; d++) {
      if (T.has(d, 'Sick')) { sick++; continue; }
      if (E.byDay[d]) { eW.push(E.byDay[d]); if (E.byDay[d].total >= SETTINGS.activeDayMinutes) active++; }
    }
    var tot = sum(eW.map(function (x) { return x.total; })), lastTot = weekEffort(E, T, lw1);
    activity.push(['Effort minutes', r0(tot) + ' (' + r0(sum(eW.map(function (x) { return x.moderate; }))) + ' moderate, ' + r0(sum(eW.map(function (x) { return x.vigorous; }))) + ' vigorous x2)' +
      (lastTot != null ? '; last week ' + r0(lastTot) : '') + (sick ? '; ' + sick + ' sick day' + (sick === 1 ? '' : 's') + ' left out' : '')]);
    activity.push(['WHO range', '150 to 300 a week: ' + (tot >= 300 ? 'above it' : tot >= 150 ? 'within it' : 'below it')]);
    activity.push(['Active days', active + ' of ' + eW.length + ' (' + SETTINGS.activeDayMinutes + '+ effort minutes)']);
    activity.push(['How it is measured', 'minutes above ' + r0(E.mod) + ' bpm (moderate) and ' + r0(E.vig) + ' bpm (vigorous), from resting ' + r0(E.rest) + ' and maximum ' + r0(E.max) + ' (' + E.maxFrom + ')']);
  } else activity.push(['Effort minutes', 'not shown: ' + E.why]);
  if (st.length) activity.push(['Steps', thousands(Math.min.apply(null, st)) + ' to ' + thousands(Math.max.apply(null, st)) + ' a day']);
  activity.push(['Strength training', 'not visible in watch data; WHO also advises it on 2 days a week']);

  // what your data shows over 90 days: tags, hard days, late effort
  var effects = [];
  CAUSE_TAGS.forEach(function (tag) {
    var diffs = [];
    for (var k2 = 0; k2 <= i; k2++) {
      if (nights[k2].day <= today - 90 || nights[k2].hr == null || !T.has(nights[k2].day, tag)) continue;
      var b = baselineAt(nights, k2, T, false); if (b) diffs.push(nights[k2].hr - b.normal);
    }
    if (diffs.length) effects.push([tag + ' (' + diffs.length + ' night' + (diffs.length === 1 ? '' : 's') + ')', signed(mean(diffs)) + ' bpm vs normal']);
  });
  if (E.on) {
    var pairs = [];
    for (var k3 = 1; k3 <= i; k3++) {
      var n3 = nights[k3], yd = nights[k3 - 1].day;
      if (n3.day <= today - 90 || n3.hr == null || T.any(n3.day) || !E.byDay[yd]) continue;
      var b3 = baselineAt(nights, k3, T, false); if (!b3) continue;
      pairs.push({ effort: E.byDay[yd].total, late: E.late[n3.day] || 0, diff: n3.hr - b3.normal });
    }
    var cut = pct(pairs.map(function (p) { return p.effort; }), 0.75);
    var hard = pairs.filter(function (p) { return p.effort >= cut && p.effort >= SETTINGS.activeDayMinutes; }), easy = pairs.filter(function (p) { return p.effort < cut || p.effort < SETTINGS.activeDayMinutes; });
    var M = SETTINGS.patternMinNights;
    if (hard.length >= M && easy.length >= M)
      effects.push(['After hard days (' + hard.length + ')', signed(mean(hard.map(function (p) { return p.diff; }))) + ' bpm vs ' + signed(mean(easy.map(function (p) { return p.diff; }))) + ' after other days']);
    var lateN = pairs.filter(function (p) { return p.late >= SETTINGS.lateEffortMinutes; }), earlyN = pairs.filter(function (p) { return p.late < SETTINGS.lateEffortMinutes; });
    if (lateN.length >= M && earlyN.length >= M)
      effects.push(['Effort within ' + SETTINGS.lateEffortHours + ' h of bed (' + lateN.length + ')', signed(mean(lateN.map(function (p) { return p.diff; }))) + ' bpm vs ' + signed(mean(earlyN.map(function (p) { return p.diff; }))) + ' on other nights']);
  }
  if (effects.length) effects.push(['Reading these', 'patterns in your own data, not proof of cause']);

  var feel = { GO: { Good: 0, OK: 0, Rough: 0 }, EASY: { Good: 0, OK: 0, Rough: 0 }, REST: { Good: 0, OK: 0, Rough: 0 } }, feelN = 0;
  for (k = i; k >= 0 && nights[k].day > today - 30; k--) {
    var fs = FEEL_TAGS.filter(function (f) { return T.has(nights[k].day, f); });
    if (!fs.length) continue;
    feel[assess(nights, k, T).verdict][fs[fs.length - 1]]++; feelN++;
  }

  // once a month: did the verdicts match how you felt?
  var accuracy = null;
  if (new Date(today * DAY).getUTCDate() <= 7) {
    accuracy = [];
    if (feelN < SETTINGS.accuracyMinAnswers) accuracy.push(['Answers in 30 days', feelN + ': too few to judge. Tap Good, OK or Rough most mornings and this fills in.']);
    else {
      var go = feel.GO, ez = { Good: feel.EASY.Good + feel.REST.Good, OK: feel.EASY.OK + feel.REST.OK, Rough: feel.EASY.Rough + feel.REST.Rough };
      var goN = go.Good + go.OK + go.Rough, ezN = ez.Good + ez.OK + ez.Rough;
      if (goN) accuracy.push(['GO mornings', 'felt Good or OK on ' + (go.Good + go.OK) + ' of ' + goN]);
      if (ezN) accuracy.push(['EASY or REST mornings', 'felt Rough or OK on ' + (ez.Rough + ez.OK) + ' of ' + ezN]);
      var tip = 'the verdicts match how you felt; no change suggested';
      if (ezN >= 5 && ez.Good / ezN >= 0.7) tip = 'you often felt Good when told to take it easy: consider raising elevatedSpreads in Config.gs from ' + SETTINGS.elevatedSpreads + ' to ' + (SETTINGS.elevatedSpreads + 0.25);
      else if (goN >= 5 && go.Rough / goN >= 0.3) tip = 'you often felt Rough on GO mornings: consider lowering elevatedSpreads in Config.gs from ' + SETTINGS.elevatedSpreads + ' to ' + Math.max(1, SETTINGS.elevatedSpreads - 0.25);
      accuracy.push(['Suggestion', tip]);
    }
  }

  // firstlight itself: exports, data, checks
  var system = [], log = opts.log || [], H = opts.health || {};
  var exp = distinctExports(log).filter(function (r) { return epochDay(r.exportMs, off) > today - 7 && epochDay(r.exportMs, off) <= today; });
  if (exp.length) {
    var mins = exp.map(function (r) { return minutesOfDay(r.exportMs, off); });
    var expDays = {}, briefDays = {};
    exp.forEach(function (r) { var d2 = epochDay(r.exportMs, off); expDays[d2] = true; if (r.kind === 'briefing') briefDays[d2] = true; });
    system.push(['Exports', exp.length + ' on ' + Object.keys(expDays).length + ' of 7 days, arriving ' + clock(Math.min.apply(null, mins)) + ' to ' + clock(Math.max.apply(null, mins))]);
    system.push(['Last night included', 'on ' + Object.keys(briefDays).length + ' of those ' + Object.keys(expDays).length + ' days']);
    var ages = exp.map(function (r) { return r.ageH; }).filter(function (x) { return x != null; });
    if (ages.length) system.push(['Data age at export', 'newest data ' + hoursText(Math.min.apply(null, ages)) + ' to ' + hoursText(Math.max.apply(null, ages)) + ' old']);
    if (exp.length >= 3) {
      var usualExp = median(mins), usualWake = tt.wake.length ? median(tt.wake) : null;
      if (usualWake != null && usualExp < usualWake)
        system.push(['Export timing', 'usually ' + clock(usualExp) + ', before you wake (' + clock(usualWake) + '), so each export misses the night just ended. Exports run about a day after the last one; a phone restart can move them']);
      else if (usualExp >= 12 * 60)
        system.push(['Export timing', 'usually ' + clock(usualExp) + ', after midday. Exports run about a day after the last one, so a late one makes the next late too; a phone restart after you wake has brought a late export through before']);
    }
  }
  if (H.checkDays != null) system.push(['firstlight checks', 'ran on ' + H.checkDays + ' of the last 7 days']);
  if (H.sizeMB != null) {
    var head = H.growthMBPerDay > 0 ? '; about ' + Math.max(0, Math.floor((50 - H.sizeMB) / H.growthMBPerDay / 30)) + ' months before Google\'s 50 MB limit' : '';
    system.push(['Export size', f1(H.sizeMB) + ' MB unzipped' + head]);
  }
  if (H.files != null) system.push(['Export files', H.files + (H.filesMB != null ? ' (' + f1(H.filesMB) + ' MB)' : '') + (H.files > 3 ? '; set keepExportFiles in Config.gs to tidy old ones' : '')]);

  var first = days.length ? days[0].day : today;
  var view = {
    kind: 'weekly', day: today, iso: dayToIso(today), dateLabel: dayLabel(today),
    title: 'Your week', range: shortDate(first) + ' to ' + shortDate(today),
    counts: counts, days: days, rows: rows, habits: habits, body: body, activity: activity, effects: effects,
    feel: feelN ? feel : null, accuracy: accuracy, system: system, version: opts.version || '',
    reportUrl: opts.webAppUrl ? opts.webAppUrl + '?report=90' : '',
    subject: 'Week to ' + shortDate(today) + ' · ' + counts.GO + ' GO · ' + counts.EASY + ' EASY · ' + counts.REST + ' REST'
  };
  var r = renderEmail(view);
  return { subject: r.subject, text: r.text, html: r.html, view: view, day: view.iso };
}

/* ---------- the doctor summary ---------- */

/** One page covering the last 90 days, in plain terms, for a clinician. */
function buildReport(reader, tags, opts) {
  SETTINGS = settings_();
  opts = opts || {};
  var C = context_(reader, tags), D = C.D, nights = C.nights, T = C.T, E = C.E;
  if (!nights.length) return null;
  var i = nights.length - 1, today = nights[i].day, from = today - 89;
  var inRange = nights.filter(function (n) { return n.day >= from; });
  function rng(vals, fmt) { vals = vals.filter(function (x) { return x != null; }); return vals.length ? fmt(median(vals)) + ' (' + fmt(Math.min.apply(null, vals)) + ' to ' + fmt(Math.max.apply(null, vals)) + ')' : '-'; }
  var bpm = function (x) { return r0(x) + ''; }, hrs = function (x) { return f1(x); };
  var periods = [];
  for (var p0 = from; p0 <= today; p0 += 14) {
    var p1 = Math.min(today, p0 + 13), ns = inRange.filter(function (n) { return n.day >= p0 && n.day <= p1; });
    var steps = []; for (var d = p0; d <= p1; d++) if (D.steps[d] != null) steps.push(D.steps[d]);
    var eff = null; if (E.on) { var e = []; for (d = p0; d <= p1; d++) if (E.byDay[d]) e.push(E.byDay[d].total); if (e.length >= 5) eff = sum(e) * 7 / e.length; }
    periods.push([shortDate(p0) + ' to ' + shortDate(p1), String(ns.length), rng(ns.map(function (n) { return n.hr; }), bpm), rng(ns.map(function (n) { return n.asleep; }), hrs),
      rng(ns.map(function (n) { return n.spo2; }), function (x) { return r0(x) + '%'; }), rng(ns.map(function (n) { return n.dayRest; }), bpm),
      steps.length ? thousands(median(steps)) : '-', eff != null ? String(r0(eff)) : '-']);
  }
  var tagRows = [];
  CAUSE_TAGS.forEach(function (tag) { var ds = []; for (var d2 = from; d2 <= today; d2++) if (T.has(d2, tag)) ds.push(shortDate(d2)); if (ds.length) tagRows.push([tag + ' (' + ds.length + ')', ds.join(', ')]); });
  var b = briefingFlags_(reader, tags, opts);
  var cov = inRange.map(function (n) { return n.coverage; }).filter(function (x) { return x != null; });
  var quality = [['Nights recorded', inRange.length + ' of 90'], ['Heart-rate coverage', cov.length ? 'median ' + r0(100 * median(cov)) + '% of each night' : '-'],
    ['Heart rate sampled', D.hr.length ? 'about every ' + r0(medianGap(D.hr) / 1000) + ' seconds' : '-'], ['Sources', sourcesText(D)]];
  var view = { kind: 'report', title: 'Health summary', range: shortDate(from) + ' to ' + shortDate(today), dateLabel: dayLabel(today), periods: periods,
    flags: b, tags: tagRows, quality: quality, version: opts.version || '',
    notes: ['Sleeping heart rate: average while asleep, in bpm. Daytime resting: lowest 30-minute average while awake.',
      'Effort: minutes a week at moderate heart rate or above, vigorous counted double (WHO advises 150 to 300).',
      'Values are median (lowest to highest) for each two weeks. Measured by a consumer watch, not a medical device.'],
    subject: 'Health summary ' + shortDate(from) + ' to ' + shortDate(today) };
  var r = renderEmail(view);
  return { subject: r.subject, text: r.text, html: r.html, view: view };
}
function medianGap(hr) { var g = []; for (var k = Math.max(1, hr.length - 2000); k < hr.length; k++) g.push(hr[k].t - hr[k - 1].t); return median(g) || 0; }
function sourcesText(D) {
  var seen = {}; Object.keys(D.stepsApp).forEach(function (d) { var a = D.apps[D.stepsApp[d]]; if (a) seen[a] = true; });
  return 'steps from ' + (Object.keys(seen).join(', ') || 'unknown') + '; sleep and heart rate as written to Health Connect';
}
/** The current red flags (without the info lines), for the doctor summary. */
function briefingFlags_(reader, tags, opts) {
  var b = buildBriefing(reader, tags, { version: opts.version || '' });
  if (!b.view || !b.view.flags) return [];
  return b.view.flags.filter(function (f) { return !f.info; }).map(function (f) { return f.text.replace(/\. Tap (the|a) date to tag what caused it$/, '') + (f.days.length ? ' (' + f.days.map(shortDate).join(', ') + ')' : ''); });
}

/* ---------- the setup check ---------- */

function inspectExport(reader) {
  SETTINGS = settings_();
  var D = loadData(reader), nights = buildNights(D);
  var stageNights = nights.filter(function (n) { return n.hasStageDetail; }).length;
  var last = nights.length ? nights[nights.length - 1] : null;
  return {
    nights: nights.length,
    firstNight: nights.length ? dayLabel(nights[0].day) : null,
    lastNight: last ? dayLabel(last.day) : null,
    lastNightEndMs: last ? last.end : null,
    checks: [
      ['Sleep sessions', nights.length >= SETTINGS.minBaselineNights ? 'ok' : nights.length ? 'warn' : 'bad',
        nights.length + ' nights' + (nights.length < SETTINGS.minBaselineNights ? ' (heart-rate verdicts start after ' + SETTINGS.minBaselineNights + ')' : '')],
      ['Sleep stages', stageNights ? 'ok' : 'warn', stageNights ? stageNights + ' nights with deep and REM' : 'none: sleep totals still work'],
      ['Heart rate', D.hr.length ? 'ok' : 'bad', D.hr.length ? thousands(D.hr.length) + ' readings' : 'none: no recovery verdicts possible'],
      ['Blood oxygen', D.spo2.length ? 'ok' : 'warn', D.spo2.length ? D.spo2.length + ' readings' : 'none: one second signal unavailable'],
      ['Steps', Object.keys(D.steps).length ? 'ok' : 'warn', Object.keys(D.steps).length + ' days'],
      ['Active calories', Object.keys(D.activeCal).length ? 'ok' : 'warn', Object.keys(D.activeCal).length + ' days'],
      ['Weight', D.weights.length ? 'ok' : 'warn', D.weights.length ? D.weights.length + ' weigh-ins' : 'none (optional)'],
      ['Sources', 'ok', sourcesText(D)],
      ['Newest data', D.fresh.newestMs != null ? 'ok' : 'warn', D.fresh.newestMs != null ? new Date(D.fresh.newestMs).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'unknown']
    ]
  };
}

if (typeof module !== 'undefined') module.exports = { buildBriefing: buildBriefing, usualExportMinute: usualExportMinute, distinctExports: distinctExports, buildWeekly: buildWeekly, buildReport: buildReport, inspectExport: inspectExport,
  exportFreshness: exportFreshness, effortModel: effortModel, hrCoverage: hrCoverage,
  buildNights: buildNights, loadData: loadData, dayToIso: dayToIso, isoToDay: isoToDay,
  _setSettings: function () { SETTINGS = settings_(); } };
if (typeof module !== 'undefined' && typeof renderEmail === 'undefined') global.renderEmail = require('./Render.js').renderEmail;
