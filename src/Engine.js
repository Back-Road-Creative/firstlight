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
  var per = {}, out = {};
  rows.forEach(function (r) { if (r[0] == null) return; var k = r[0] + '|' + r[1]; per[k] = (per[k] || 0) + (r[2] || 0); });
  Object.keys(per).forEach(function (k) { var d = +k.split('|')[0]; out[d] = Math.max(out[d] || 0, per[k]); });
  return out;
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
  var steps = perDayMax(reader.select('steps_record_table', ['local_date', 'app_info_id', 'count']));
  var distance = perDayMax(reader.select('distance_record_table', ['local_date', 'app_info_id', 'distance']));
  var activeCal = perDayMax(reader.select('active_calories_burned_record_table', ['local_date', 'app_info_id', 'energy']));
  Object.keys(activeCal).forEach(function (d) { activeCal[d] = activeCal[d] / 1000; });   // stored in small calories
  var point = function (r) { return { t: r[0], v: r[1] }; }, byT = function (a, b) { return a.t - b.t; };
  var weights = reader.select('weight_record_table', ['time', 'weight']).map(point).sort(byT);
  var bodyFat = reader.select('body_fat_record_table', ['time', 'percentage']).map(point).sort(byT);
  var workouts = reader.select('exercise_session_record_table', ['start_time', 'end_time', 'start_zone_offset'])
    .map(function (r) { return { day: epochDay(r[0], r[2]), mins: r[1] && r[0] ? (r[1] - r[0]) / MINUTE : 0 }; });
  return { sessions: sessions, stagesBy: stagesBy, hr: hr, spo2: spo2, steps: steps, distance: distance, activeCal: activeCal,
    weights: weights, bodyFat: bodyFat, workouts: workouts, naps: [] };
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
      hr: hrVals.length ? mean(hrVals) : null, spo2: ox.length ? mean(ox) : null,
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
  }
  if (nights.length) nights[0].dayRest = null;
  D.naps = naps;
  return nights;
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
  if (state === 'STRAINED' && signals.length) { verdict = 'REST'; why = 'your heart rate is well above normal, plus ' + signals[0][0]; headline = 'Heart rate high + ' + signals[0][1]; rule = 'heart rate at least ' + SETTINGS.strainedSpreads + 'x your usual spread above normal, with a second signal'; }
  else if (state === 'STRAINED') { verdict = 'EASY'; why = 'your heart rate is well above normal'; headline = 'Heart rate well above normal'; rule = 'heart rate at least ' + SETTINGS.strainedSpreads + 'x your usual spread above normal, no second signal'; }
  else if (state === 'ELEVATED') { verdict = 'EASY'; why = 'your heart rate is above your usual range'; headline = 'Heart rate above your range'; rule = 'heart rate ' + SETTINGS.elevatedSpreads + '-' + SETTINGS.strainedSpreads + 'x your usual spread above normal'; }
  else if (short) { verdict = 'EASY'; why = 'you\'re short on actual sleep'; headline = 'Short on sleep'; rule = 'under ' + f1(SETTINGS.shortSleepHours) + ' h asleep'; }
  else if (debt >= SETTINGS.debtEasyHours) { verdict = 'EASY'; why = 'you\'ve built up sleep debt'; headline = 'Sleep debt building'; rule = 'sleep debt of ' + f1(SETTINGS.debtEasyHours) + ' h or more over ' + SETTINGS.debtNights + ' nights'; }
  else { verdict = 'GO'; why = 'recovered and rested'; headline = 'Recovered and rested'; rule = 'no rule fired'; }
  return { base: base, baseNote: baseNote, state: state, debt: debt, debtNights: recent.length, short: short,
    usualAwake: usualAwake, usualSpo2: usualSpo2, signals: signals, verdict: verdict, why: why, headline: headline, rule: rule };
}

var ADVICE = {
  REST: 'Stay low-key: short gentle walks at most, fluids, early night.',
  EASY: 'Walk or stretch for 20-30 minutes. No hard training.',
  GO: 'Normal activity and training are fine.'
};

/* ---------- the morning email ---------- */

function buildBriefing(reader, tags, opts) {
  SETTINGS = settings_();
  opts = opts || {};
  var D = loadData(reader);
  var nights = buildNights(D);
  var T = indexTags(tags);
  var exportMs = opts.exportTimeMs;
  var newestHr = D.hr.length ? D.hr[D.hr.length - 1].t : null;
  var common = { url: opts.webAppUrl || '', version: opts.version || '', extraNotes: opts.extraNotes || [] };

  if (!nights.length) return finish(simpleView('No sleep data', ['No sleep was recorded in this export.'], 0));
  var i = nights.length - 1, N = nights[i];
  if (exportMs != null && exportMs - N.end > SETTINGS.lastNightMaxAgeHours * HOUR) {
    var d0 = epochDay(exportMs, N.off);
    return finish(simpleView('No verdict today', [
      'Last night\'s sleep isn\'t in today\'s export. It may have ended after the export ran, or the watch wasn\'t worn.',
      'The latest sleep in the export ended ' + dayLabel(N.day) + ' at ' + clock(N.wakeMin) + '.'], d0, N.off));
  }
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

  // --- side notes (short, only when they apply)
  var notes = [];
  if ((ySteps != null && usualSteps && ySteps >= SETTINGS.bigDayFactor * usualSteps) || D.workouts.some(function (w) { return w.day === yday; }))
    notes.push('Big day yesterday: listen to your body.');
  var wk = [], four = [];
  for (var dd = yday - 6; dd <= yday; dd++) if (D.steps[dd] != null) wk.push(D.steps[dd]);
  for (dd = yday - 34; dd <= yday - 7; dd++) if (D.steps[dd] != null) four.push(D.steps[dd]);
  if (wk.length >= 5 && four.length >= 20 && mean(wk) >= SETTINGS.rampFactor * mean(four))
    notes.push('Activity this week is ' + r0(100 * mean(wk) / mean(four) - 100) + '% above your 4-week average: ease in.');
  for (var k = i - 1; k >= 0 && nights[k].day >= today - SETTINGS.travelDays; k--) {
    if (nights[k].off !== N.off) {
      notes.push('Time zone changed ' + (today - nights[k + 1].day + 1) + ' day(s) ago (' + tzLabel(nights[k].off) + ' to ' + tzLabel(N.off) + '): a raised heart rate is expected.');
      break;
    }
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
  if (newestHr != null && exportMs != null && exportMs - newestHr > SETTINGS.staleHours * HOUR) notes.push('Heart-rate data looks stale: check the watch is syncing.');
  notes = notes.concat(common.extraNotes);

  // --- red flags: each names its nights, so they can be tagged
  var flags = [], F = SETTINGS.flags;
  function tagged(tag, days) { var out = []; for (var d = today - days + 1; d <= today; d++) if (T.has(d, tag)) out.push(d); return out; }
  var a7 = tagged('Alcohol', 7), a30 = tagged('Alcohol', 30), s30 = tagged('Sick', 30);
  var bouts = 0, lastSick = -99; s30.forEach(function (d) { if (d - lastSick > 2) bouts++; lastSick = d; });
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
  if (base && flags.length) ['Alcohol', 'Sick'].forEach(function (tag) {
    var diffs = nights.filter(function (n) { return n.hr != null && T.has(n.day, tag); }).map(function (n) { return n.hr - base.normal; });
    if (diffs.length) flags.push({ text: 'On ' + tag.toLowerCase() + ' nights your sleeping heart rate averaged ' + signed(mean(diffs)) + ' bpm vs normal', days: [], info: true });
  });

  // --- the three tiles
  var heart = base && A.state
    ? { label: 'Heart', value: String(r0(N.hr)), unit: 'bpm', status: STATE_WORD[A.state], level: STATE_LEVEL[A.state], ref: 'usual ' + r0(base.normal) }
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
  if (N.dayRest != null) {
    var usualRest = median(nights.slice(Math.max(0, i - 30), i).filter(function (x) { return x.dayRest != null; }).map(function (x) { return x.dayRest; }));
    det.push(['Daytime resting HR', r0(N.dayRest) + ' bpm' + (usualRest != null ? ' (usual ' + r0(usualRest) + ')' : '')]);
  }
  if (ySteps != null) det.push(['Steps yesterday', thousands(ySteps) + (usualSteps ? ' (usual ' + thousands(usualSteps) + ')' : '')]);
  if (D.activeCal[yday] != null) { var uc = usualOf(D.activeCal); det.push(['Active calories', thousands(D.activeCal[yday]) + ' kcal' + (uc ? ' (usual ' + thousands(uc) + ')' : '')]); }
  if (D.distance[yday] != null) det.push(['Distance yesterday', distanceText(D.distance[yday])]);
  det.push(['Bedtime spread', f1(onsetSd) + ' h over 7 nights']);
  if (base) det.push(['Heart thresholds', 'raised from ' + r0(base.normal + SETTINGS.elevatedSpreads * base.spread) + ', high from ' + r0(base.normal + SETTINGS.strainedSpreads * base.spread)]);

  var view = {
    kind: 'daily', day: today, iso: dayToIso(today), dateLabel: dayLabel(today),
    verdict: A.verdict, headline: A.headline, action: ADVICE[A.verdict],
    tiles: [heart, sleepTile, debtTile], week: week, tonight: target != null ? clock(target) : null,
    flags: flags, notes: notes, details: det, rule: A.rule,
    subject: A.verdict + ' · Sleep ' + f1(N.asleep) + ' h · HR ' + heart.status + ' · ' + dayLabel(today),
    url: common.url, version: common.version
  };
  var out = finish(view);
  out.verdict = A.verdict; out.state = A.state; out.hr = N.hr; out.normal = base ? base.normal : null;
  out.asleep = N.asleep; out.debt = A.debt; out.flags = flags.filter(function (f) { return !f.info; }).length; out.offsetSec = N.off;
  return out;

  function simpleView(title, lines, d, off) {
    return { kind: 'simple', day: d, iso: dayToIso(d), dateLabel: dayLabel(d), title: title, lines: lines.concat(common.extraNotes),
      subject: title + ' · ' + dayLabel(d), url: '', version: common.version, offsetSec: off != null ? off : null };
  }
  function finish(v) {
    var r = renderEmail(v);
    return { subject: r.subject, text: r.text, html: r.html, view: v, verdict: null, day: v.iso, offsetSec: v.offsetSec != null ? v.offsetSec : null };
  }
}

/* ---------- the weekly summary ---------- */

function buildWeekly(reader, tags, opts) {
  SETTINGS = settings_();
  opts = opts || {};
  var D = loadData(reader), nights = buildNights(D), T = indexTags(tags);
  if (!nights.length) return null;
  var i = nights.length - 1, today = nights[i].day;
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
  row('Wake-ups a night', avg(thisWeek, function (n) { return n.wakeups; }), avg(lastWeek, function (n) { return n.wakeups; }), f1, signed1);
  var st = daySeries(D.steps, tw0, tw1), sl = daySeries(D.steps, lw0, lw1);
  row('Steps a day', st.length ? mean(st) : null, sl.length ? mean(sl) : null, thousands, function (x) { return (x >= 0 ? '+' : '-') + thousands(Math.abs(x)); });
  var ct = daySeries(D.activeCal, tw0, tw1), cl = daySeries(D.activeCal, lw0, lw1);
  row('Active calories a day', ct.length ? mean(ct) : null, cl.length ? mean(cl) : null, function (x) { return thousands(x) + ' kcal'; }, function (x) { return (x >= 0 ? '+' : '-') + thousands(Math.abs(x)); });
  var dt = daySeries(D.distance, tw0, tw1), dl = daySeries(D.distance, lw0, lw1);
  row('Distance', dt.length ? sum(dt) : null, dl.length ? sum(dl) : null, distanceText, function (x) { return (x >= 0 ? '+' : '-') + distanceText(Math.abs(x)); });
  var wkT = D.workouts.filter(function (w) { return w.day >= tw0 && w.day <= tw1; }), wkL = D.workouts.filter(function (w) { return w.day >= lw0 && w.day <= lw1; });
  rows.push(['Workouts', wkT.length + (wkT.length ? ' (' + r0(sum(wkT.map(function (w) { return w.mins; }))) + ' min)' : ''), String(wkL.length), signed(wkT.length - wkL.length)]);
  var napsT = D.naps.filter(function (n) { return n.day >= tw0 && n.day <= today; }).length;
  if (napsT) rows.push(['Naps', String(napsT), '', '']);
  var onsets = thisWeek.map(function (k) { return nights[k].onsetMin; }).filter(function (x) { return x != null; }).map(lateOrder);
  var wakes = thisWeek.map(function (k) { return nights[k].wakeMin; });
  var habits = [['Usual bedtime', onsets.length ? clock(median(onsets)) + ' (varies ' + f1(sd(onsets) / 60) + ' h)' : '-'],
    ['Usual wake time', wakes.length ? clock(median(wakes)) + ' (varies ' + f1(sd(wakes) / 60) + ' h)' : '-']];

  var base = baselineAt(nights, i + 1, T, false), body = [], j30 = -1;
  for (k = i; k >= 0; k--) if (nights[k].day <= today - 30) { j30 = k; break; }
  var then = j30 >= 0 ? baselineAt(nights, j30 + 1, T, false) : null;
  if (base) body.push(['Your normal (sleeping HR)', r0(base.normal) + ' bpm' + (then ? ' (' + signed(base.normal - then.normal) + ' in 30 days)' : '')]);
  if (D.weights.length) {
    var w = D.weights[D.weights.length - 1], ago = Math.floor((nights[i].end - w.t) / DAY), wOld = null;
    for (k = D.weights.length - 1; k >= 0; k--) if (D.weights[k].t <= w.t - 30 * DAY) { wOld = D.weights[k]; break; }
    body.push(['Weight', weightText(w.v) + (wOld ? ' (' + weightDelta(w.v - wOld.v) + ' in 30+ days)' : '') + ', ' + (ago <= 0 ? 'today' : ago + ' day' + (ago === 1 ? '' : 's') + ' ago')]);
  } else body.push(['Weight', 'no weigh-ins recorded']);
  if (D.bodyFat.length) body.push(['Body fat', f1(D.bodyFat[D.bodyFat.length - 1].v) + '%']);

  var effects = [];
  CAUSE_TAGS.forEach(function (tag) {
    var diffs = [];
    for (var k2 = 0; k2 <= i; k2++) {
      if (nights[k2].day <= today - 90 || nights[k2].hr == null || !T.has(nights[k2].day, tag)) continue;
      var b = baselineAt(nights, k2, T, false); if (b) diffs.push(nights[k2].hr - b.normal);
    }
    if (diffs.length) effects.push([tag + ' (' + diffs.length + ' night' + (diffs.length === 1 ? '' : 's') + ')', signed(mean(diffs)) + ' bpm vs normal']);
  });

  var feel = { GO: { Good: 0, OK: 0, Rough: 0 }, EASY: { Good: 0, OK: 0, Rough: 0 }, REST: { Good: 0, OK: 0, Rough: 0 } }, feelN = 0;
  for (k = i; k >= 0 && nights[k].day > today - 30; k--) {
    var fs = FEEL_TAGS.filter(function (f) { return T.has(nights[k].day, f); });
    if (!fs.length) continue;
    feel[assess(nights, k, T).verdict][fs[fs.length - 1]]++; feelN++;
  }

  var first = days.length ? days[0].day : today;
  var view = {
    kind: 'weekly', day: today, iso: dayToIso(today), dateLabel: dayLabel(today),
    title: 'Your week', range: shortDate(first) + ' to ' + shortDate(today),
    counts: counts, days: days, rows: rows, habits: habits, body: body, effects: effects,
    feel: feelN ? feel : null, version: opts.version || '',
    subject: 'Week to ' + shortDate(today) + ' · ' + counts.GO + ' GO · ' + counts.EASY + ' EASY · ' + counts.REST + ' REST'
  };
  var r = renderEmail(view);
  return { subject: r.subject, text: r.text, html: r.html, view: view, day: view.iso };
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
      ['Weight', D.weights.length ? 'ok' : 'warn', D.weights.length ? D.weights.length + ' weigh-ins' : 'none (optional)']
    ]
  };
}

if (typeof module !== 'undefined') module.exports = { buildBriefing: buildBriefing, buildWeekly: buildWeekly, inspectExport: inspectExport,
  buildNights: buildNights, loadData: loadData, dayToIso: dayToIso, isoToDay: isoToDay,
  _setSettings: function () { SETTINGS = settings_(); } };
if (typeof module !== 'undefined' && typeof renderEmail === 'undefined') global.renderEmail = require('./Render.js').renderEmail;
