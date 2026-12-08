/**
 * Briefing engine: the rules in docs/HOW-IT-WORKS.md.
 *
 * buildBriefing(reader, tags, opts) -> { subject, text, html, verdict, ... }
 *
 * Deterministic: the result depends only on the export, the tag list and opts
 * (exportTimeMs, webAppUrl). It never reads the clock, and uses no locale formatting.
 */

var SETTINGS = (typeof HB_SETTINGS !== 'undefined') ? HB_SETTINGS : require('./Config.js').HB_SETTINGS;

var AWAKE_STAGES = { 1: true, 3: true, 7: true };
var DAY = 86400000, HOUR = 3600000;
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
function sd(a) { if (a.length < 2) return 0; var m = mean(a), t = 0; for (var i = 0; i < a.length; i++) t += (a[i] - m) * (a[i] - m); return Math.sqrt(t / a.length); }
function r0(x) { return Math.round(x); }
function f1(x) { return (Math.round(x * 10) / 10).toFixed(1); }
function signed(x) { var v = Math.round(x); return (v > 0 ? '+' : v < 0 ? '-' : '+') + Math.abs(v); }
function thousands(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function epochDay(ms, offSec) { return Math.floor((ms + (offSec || 0) * 1000) / DAY); }
function dayToIso(d) { var t = new Date(d * DAY); return t.getUTCFullYear() + '-' + pad2(t.getUTCMonth() + 1) + '-' + pad2(t.getUTCDate()); }
function isoToDay(s) { var p = s.split('-'); return Math.floor(Date.UTC(+p[0], +p[1] - 1, +p[2]) / DAY); }
function dayLabel(d) { var t = new Date(d * DAY); return DOW[t.getUTCDay()] + ' ' + MON[t.getUTCMonth()] + ' ' + t.getUTCDate(); }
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

/* ---------- loading ---------- */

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
  var stepsPer = {};
  reader.select('steps_record_table', ['local_date', 'app_info_id', 'count']).forEach(function (r) {
    var k = r[0] + '|' + r[1]; stepsPer[k] = (stepsPer[k] || 0) + (r[2] || 0);
  });
  var steps = {};   // highest source per day: phone and watch never add up
  Object.keys(stepsPer).forEach(function (k) { var d = +k.split('|')[0]; steps[d] = Math.max(steps[d] || 0, stepsPer[k]); });
  var weights = reader.select('weight_record_table', ['time', 'weight']).map(function (r) { return r[0]; }).sort(function (a, b) { return a - b; });
  var workouts = reader.select('exercise_session_record_table', ['start_time', 'start_zone_offset'])
    .map(function (r) { return epochDay(r[0], r[1]); });
  return { sessions: sessions, stagesBy: stagesBy, hr: hr, spo2: spo2, steps: steps, weights: weights, workouts: workouts };
}

/* ---------- nights ---------- */

function buildNights(D) {
  var groups = [];
  D.sessions.forEach(function (s) {
    var g = groups[groups.length - 1];
    if (g && s.s - g.e < SETTINGS.mergeGapHours * HOUR) { g.ids.push(s.id); g.e = Math.max(g.e, s.e); g.offEnd = s.offEnd; }
    else groups.push({ ids: [s.id], s: s.s, e: s.e, off: s.off, offEnd: s.offEnd });
  });
  var nights = [];
  groups.forEach(function (g) {
    var asleepIv = [];
    var hasStages = false;
    g.ids.forEach(function (id) {
      (D.stagesBy[id] || []).forEach(function (st) { hasStages = true; if (!AWAKE_STAGES[st.t]) asleepIv.push([st.s, st.e]); });
    });
    if (!hasStages) asleepIv.push([g.s, g.e]);
    asleepIv.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    var segs = [];
    asleepIv.forEach(function (iv) {
      var last = segs[segs.length - 1];
      if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]); else segs.push([iv[0], iv[1]]);
    });
    var asleepMs = 0; segs.forEach(function (x) { asleepMs += x[1] - x[0]; });
    var asleepH = asleepMs / HOUR;
    if ((g.e - g.s) / HOUR < SETTINGS.minInBedHours) return;
    var hrVals = [];
    segs.forEach(function (x) { for (var i = lowerBound(D.hr, 't', x[0]); i < D.hr.length && D.hr[i].t <= x[1]; i++) hrVals.push(D.hr[i].v); });
    var bedVals = [];
    for (var i = lowerBound(D.hr, 't', g.s); i < D.hr.length && D.hr[i].t <= g.e; i++) bedVals.push(D.hr[i].v);
    var low30 = null;
    if (bedVals.length >= 30) {
      var sum = 0; for (var k = 0; k < 30; k++) sum += bedVals[k]; low30 = sum;
      for (k = 30; k < bedVals.length; k++) { sum += bedVals[k] - bedVals[k - 30]; if (sum < low30) low30 = sum; }
      low30 /= 30;
    }
    var ox = [];
    for (var j = lowerBound(D.spo2, 't', g.s); j < D.spo2.length && D.spo2[j].t <= g.e; j++) ox.push(D.spo2[j].v);
    nights.push({
      day: epochDay(g.e, g.offEnd), start: g.s, end: g.e, off: g.offEnd,
      inBed: (g.e - g.s) / HOUR, asleep: asleepH, awake: Math.max(0, (g.e - g.s) / HOUR - asleepH),
      hr: hrVals.length ? mean(hrVals) : null, low30: low30, spo2: ox.length ? mean(ox) : null,
      onsetMin: segs.length ? minutesOfDay(segs[0][0], g.off) : null, wakeMin: minutesOfDay(g.e, g.offEnd)
    });
  });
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
  return { has: function (d, tag) { return !!(set[d] && set[d][tag]); }, any: function (d) { return !!(set[d] && Object.keys(set[d]).some(function (k) { return CAUSE_TAGS.indexOf(k) >= 0; })); } };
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

/* ---------- main ---------- */

function buildBriefing(reader, tags, opts) {
  opts = opts || {};
  var D = loadData(reader);
  var nights = buildNights(D);
  var T = indexTags(tags);
  var url = opts.webAppUrl || '';
  var exportMs = opts.exportTimeMs;
  var newestHr = D.hr.length ? D.hr[D.hr.length - 1].t : null;

  if (!nights.length) return simple('No sleep data', 'No sleep recorded in this export.');
  var i = nights.length - 1, N = nights[i];
  if (exportMs != null && exportMs - N.end > SETTINGS.lastNightMaxAgeHours * HOUR) {
    var d0 = epochDay(exportMs, N.off);
    return simple('No verdict today (' + dayLabel(d0) + ')',
      'Last night\'s sleep isn\'t in today\'s export. It may have ended after the export ran, or the watch wasn\'t worn.\n' +
      'The latest sleep in the export ended ' + dayLabel(N.day) + ' at ' + clock(N.wakeMin) + '.', d0);
  }
  var today = N.day;

  // --- recovery
  var base = baselineAt(nights, i, T, false), baseNote = null;
  if (!base) { base = baselineAt(nights, i, T, true); if (base) baseNote = 'Too few untagged nights, so tagged nights were counted in your normal today.'; }
  var state = stateOf(N.hr, base);
  var prev = i > 0 ? nights[i - 1] : null;
  var prevState = prev && prev.day >= today - 2 ? stateOf(prev.hr, base) : null;

  // --- sleep
  var recent = nights.slice(Math.max(0, i - SETTINGS.debtNights + 1), i + 1);
  var debt = 0; recent.forEach(function (n) { debt += SETTINGS.sleepNeedHours - n.asleep; }); debt = Math.max(0, debt);   // long nights pay debt back
  var short = N.asleep < SETTINGS.shortSleepHours;
  var prior = nights.slice(Math.max(0, i - SETTINGS.baselineNights), i);
  var usualAwake = median(prior.map(function (n) { return n.awake; }));
  var usualSpo2 = median(prior.filter(function (n) { return n.spo2 != null; }).map(function (n) { return n.spo2; }));

  // --- second signals (for REST)
  var signals = [];
  if (prevState === 'ELEVATED' || prevState === 'STRAINED') signals.push('second raised night in a row');
  if (N.spo2 != null && usualSpo2 != null && N.spo2 <= usualSpo2 - SETTINGS.spo2DropPoints) signals.push('blood oxygen below your usual');
  if (usualAwake != null && N.awake >= Math.max(2, 2 * usualAwake)) signals.push('a very broken night');
  if (T.has(today, 'Sick') || T.has(today - 1, 'Sick')) signals.push('you tagged yourself sick');

  // --- verdict (first match wins)
  var verdict, why, rule;
  if (state === 'STRAINED' && signals.length) { verdict = 'REST'; why = 'your heart rate is well above normal, plus ' + signals[0]; rule = 'heart rate at least ' + SETTINGS.strainedSpreads + 'x your usual spread above normal, with a second signal'; }
  else if (state === 'STRAINED') { verdict = 'EASY'; why = 'your heart rate is well above normal'; rule = 'heart rate at least ' + SETTINGS.strainedSpreads + 'x your usual spread above normal, no second signal'; }
  else if (state === 'ELEVATED') { verdict = 'EASY'; why = 'your heart rate is above your usual range'; rule = 'heart rate ' + SETTINGS.elevatedSpreads + '-' + SETTINGS.strainedSpreads + 'x your usual spread above normal'; }
  else if (short) { verdict = 'EASY'; why = 'you\'re short on actual sleep'; rule = 'under ' + f1(SETTINGS.shortSleepHours) + ' h asleep'; }
  else if (debt >= SETTINGS.debtEasyHours) { verdict = 'EASY'; why = 'you\'ve built up sleep debt'; rule = 'sleep debt of ' + f1(SETTINGS.debtEasyHours) + ' h or more over ' + SETTINGS.debtNights + ' nights'; }
  else { verdict = 'GO'; why = 'recovered and rested'; rule = 'no rule fired'; }
  var advice = {
    REST: 'Stay low-key: short gentle walks at most, fluids, early night.',
    EASY: 'Light movement only: a 20-30 min walk or stretching, no hard training.',
    GO: 'Normal activity and training are fine.'
  }[verdict];

  // --- tonight's target
  // Tonight's target: my own usual time of falling asleep (last 14 nights),
  // moved earlier by the sleep debt, up to 1 hour.
  var usualOnset = median(nights.slice(Math.max(0, i - 13), i + 1).filter(function (n) { return n.onsetMin != null; })
    .map(function (n) { return n.onsetMin < 720 ? n.onsetMin + 1440 : n.onsetMin; }));
  var target = usualOnset == null ? null : Math.round((usualOnset - 60 * Math.min(SETTINGS.maxDebtRepayHours, debt)) / 15) * 15;
  var onsets = nights.slice(Math.max(0, i - 6), i + 1).filter(function (n) { return n.onsetMin != null; })
    .map(function (n) { var m = n.onsetMin; return m < 720 ? m + 1440 : m; });   // keep late nights after midnight in order
  var onsetSd = sd(onsets) / 60;

  // --- steps
  var yday = today - 1, ySteps = D.steps[yday];
  var hist = []; for (var dd = today - 31; dd < yday; dd++) if (D.steps[dd] != null) hist.push(D.steps[dd]);
  var usualSteps = median(hist);

  // --- side notes
  var notes = [];
  if ((ySteps != null && usualSteps && ySteps >= SETTINGS.bigDayFactor * usualSteps) || D.workouts.indexOf(yday) >= 0)
    notes.push('Big day yesterday: listen to your body.');
  var wk = 0, wkN = 0, four = 0, fourN = 0;
  for (dd = yday - 6; dd <= yday; dd++) if (D.steps[dd] != null) { wk += D.steps[dd]; wkN++; }
  for (dd = yday - 34; dd <= yday - 7; dd++) if (D.steps[dd] != null) { four += D.steps[dd]; fourN++; }
  if (wkN >= 5 && fourN >= 20 && wk / wkN >= SETTINGS.rampFactor * (four / fourN))
    notes.push('This week\'s activity is ' + r0(100 * (wk / wkN) / (four / fourN) - 100) + '% above your 4-week average: ease in.');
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
    if (all && !baseNote && Math.abs(all.normal - base.normal) >= SETTINGS.secondNumberBpm)
      notes.push('Your normal would be ' + r0(all.normal) + ' if sick and alcohol nights were counted.');
  }
  if (baseNote) notes.push(baseNote);
  if (!D.weights.length) notes.push('No weigh-ins recorded yet.');
  else { var wd = Math.floor((N.end - D.weights[D.weights.length - 1]) / DAY); if (wd >= SETTINGS.weighInDays) notes.push('Last weigh-in was ' + wd + ' days ago.'); }
  if (newestHr != null && exportMs != null && exportMs - newestHr > SETTINGS.staleHours * HOUR) notes.push('Heart-rate data looks stale: check the watch is syncing.');

  // --- red flags
  var flags = [], F = SETTINGS.flags;
  function count(tag, days) { var c = 0; for (var d = today - days + 1; d <= today; d++) if (T.has(d, tag)) c++; return c; }
  var a7 = count('Alcohol', 7), a30 = count('Alcohol', 30), s30 = count('Sick', 30);
  var bouts = 0, lastSick = -99; for (var d2 = today - 29; d2 <= today; d2++) if (T.has(d2, 'Sick')) { if (d2 - lastSick > 2) bouts++; lastSick = d2; }
  if (a7 >= F.alcohol7) flags.push(a7 + ' alcohol nights in the last 7 days.');
  else if (a30 >= F.alcohol30) flags.push(a30 + ' alcohol nights in the last 30 days.');
  if (s30 >= F.sick30 || bouts >= F.sickBouts30) flags.push('Sick ' + s30 + ' night(s) in 30 days' + (bouts >= F.sickBouts30 ? ', in ' + bouts + ' separate bouts' : '') + '. Worth raising with a doctor.');
  var last30 = nights.filter(function (n) { return n.day > today - 30 && n.day <= today; });
  var exN = last30.filter(function (n) { return excluded(n, T); }).length;
  if (last30.length && exN / last30.length > F.excludedShare) flags.push(exN + ' of the last ' + last30.length + ' nights are excluded, so your normal rests on few nights.');
  var spikes = 0;
  for (k = i; k >= 0 && nights[k].day > today - 14; k--) {
    if (T.any(nights[k].day)) continue;
    if (stateOf(nights[k].hr, baselineAt(nights, k, T, false)) === 'STRAINED') spikes++;
  }
  if (spikes >= F.spikes14) flags.push(spikes + ' unexplained heart-rate spikes in 2 weeks. Tag them if you know the cause.');
  ['Alcohol', 'Sick'].forEach(function (tag) {
    if (!base || !flags.length) return;
    var diffs = nights.filter(function (n) { return n.hr != null && T.has(n.day, tag); }).map(function (n) { return n.hr - base.normal; });
    if (diffs.length) flags.push('On ' + tag.toLowerCase() + ' nights your sleeping heart rate averaged ' + signed(mean(diffs)) + ' vs normal.');
  });

  // --- compose
  var L = [];
  flags.forEach(function (f, n) { L.push((n === 0 || f.indexOf('On ') !== 0 ? 'RED FLAG: ' : '  ') + f); });
  if (flags.length) L.push('');
  L.push('TODAY: ' + verdict + ' - ' + why + '.');
  L.push('  ' + advice);
  L.push('');
  if (state && base) {
    L.push('Recovery: ' + state + ' - sleeping heart rate ' + r0(N.hr) + ' vs your normal ' + r0(base.normal) +
      ' (raised from ' + r0(base.normal + SETTINGS.elevatedSpreads * base.spread) + ', strained from ' + r0(base.normal + SETTINGS.strainedSpreads * base.spread) + ').');
  } else L.push('Recovery: not enough heart-rate history yet for a verdict.');
  L.push('Sleep: ' + f1(N.asleep) + ' h asleep of ' + f1(N.inBed) + ' h in bed (' + f1(N.awake) + ' h awake). Debt over ' + recent.length + ' nights: ' + f1(debt) + ' h.');
  L.push('Bedtime varied by ' + f1(onsetSd) + ' h this week.' + (target != null ? ' Tonight: aim to be asleep by ' + clock(target) + '.' : ''));
  if (ySteps != null) L.push('Steps yesterday: ' + thousands(ySteps) + (usualSteps ? ' (your usual ' + thousands(usualSteps) + ').' : '.'));
  if (notes.length) { L.push(''); notes.forEach(function (n) { L.push(n); }); }
  L.push('');
  L.push('Rule: ' + rule + '. Rule-based comparison with your own history; not medical advice.');

  var subject = 'Health: ' + verdict + ' - ' + why + ' (' + dayLabel(today) + ')';
  return {
    subject: subject, text: L.join('\n') + linksText(url, today), html: toHtml(L, url, today),
    verdict: verdict, day: dayToIso(today), state: state, hr: N.hr, normal: base ? base.normal : null,
    asleep: N.asleep, debt: debt, flags: flags.length, offsetSec: N.off
  };

  function simple(subj, body, d) {
    var dd = d != null ? d : (nights.length ? nights[nights.length - 1].day : 0);
    return { subject: 'Health: ' + subj, text: body + '\n', html: toHtml(body.split('\n'), '', dd), verdict: null, day: dayToIso(dd), offsetSec: nights.length ? nights[nights.length - 1].off : null };
  }
}

/* ---------- output ---------- */

function tagUrl(base, tag, day) {
  return base + '?tag=' + encodeURIComponent(tag) + '&date=' + dayToIso(day);
}
function linksText(url, day) {
  if (!url) return '';
  var t = '\nHow do you feel today?\n';
  FEEL_TAGS.forEach(function (f) { t += '  ' + f + ': ' + tagUrl(url, f, day) + '\n'; });
  t += 'Anything behind last night?\n';
  CAUSE_TAGS.forEach(function (c) { t += '  ' + c + ': ' + tagUrl(url, c, day) + '\n'; });
  return t;
}
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function toHtml(lines, url, day) {
  var h = '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.45;color:#1f2328;max-width:560px">';
  lines.forEach(function (l) {
    if (l === '') { h += '<div style="height:10px"></div>'; return; }
    var st = '';
    if (l.indexOf('RED FLAG') === 0) st = 'color:#b42318;font-weight:bold;';
    else if (l.indexOf('TODAY:') === 0) st = 'font-size:18px;font-weight:bold;';
    else if (l.indexOf('Rule:') === 0) st = 'color:#656d76;font-size:12px;';
    h += '<div style="' + st + (l.indexOf('  ') === 0 ? 'padding-left:16px;' : '') + '">' + esc(l.trim()) + '</div>';
  });
  if (url) {
    var btn = function (tag) {
      return '<a href="' + esc(tagUrl(url, tag, day)) + '" style="display:inline-block;margin:4px 6px 4px 0;padding:8px 14px;border:1px solid #d0d7de;border-radius:6px;color:#1f2328;text-decoration:none;font-size:14px">' + esc(tag) + '</a>';
    };
    h += '<div style="height:14px"></div><div style="font-weight:bold">How do you feel today?</div><div>' + FEEL_TAGS.map(btn).join('') + '</div>';
    h += '<div style="font-weight:bold;margin-top:8px">Anything behind last night?</div><div>' + CAUSE_TAGS.map(btn).join('') + '</div>';
  }
  return h + '</div>';
}

if (typeof module !== 'undefined') module.exports = { buildBriefing: buildBriefing, buildNights: buildNights, loadData: loadData, SETTINGS: SETTINGS, dayToIso: dayToIso, isoToDay: isoToDay };
