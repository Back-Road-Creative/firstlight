// All tests, on the synthetic export only. Run: npm test
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert'), { execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
const DB = path.join(__dirname, 'fixture', 'health_connect_export.db');
const { SqliteReader } = require('../src/SqliteReader.js');
const E = require('../src/Engine.js');
const S = require('../src/Config.js').HB_SETTINGS;
const pkg = require('../package.json');
const buf = fs.readFileSync(DB);
const r = new SqliteReader(buf);
const URL = 'https://script.google.com/macros/s/EXAMPLE/exec';
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok  ' + name); }
function withSetting(obj, key, val, fn) { const old = obj[key]; obj[key] = val; try { return fn(); } finally { obj[key] = old; } }

// Morning of Feb 20, 2026 (night 45, second raised night) - export at 09:00 UTC.
const EXP = Date.UTC(2026, 1, 20, 9, 0);
// What an export taken at time ms would hold: records written by then (last_modified_time),
// heart-rate readings and sleep stages up to then. cut can hold a different time per table.
const TIME_COL = { sleep_stages_table: 'stage_end_time', heart_rate_record_series_table: 'epoch_millis' };
const RECORD_TABLES = ['sleep_session_record_table', 'heart_rate_record_table', 'oxygen_saturation_record_table', 'weight_record_table', 'body_fat_record_table',
  'exercise_session_record_table', 'steps_record_table', 'distance_record_table', 'active_calories_burned_record_table'];
const cutoff = (ms, per = {}, drop) => ({ select(t, cols) {
  const tc = TIME_COL[t] || (RECORD_TABLES.includes(t) ? 'last_modified_time' : null), until = per[t] != null ? per[t] : ms;
  let rows = r.select(t, tc ? cols.concat([tc]) : cols);
  if (tc) rows = rows.filter(x => x[x.length - 1] <= until).map(x => x.slice(0, cols.length));
  if (drop && drop[t]) rows = rows.filter(x => !drop[t](x, cols));
  return rows;
} });
const opts = (exp, extra) => Object.assign({ exportTimeMs: exp, webAppUrl: URL, version: pkg.version }, extra || {});
const brief = (tags, exp = EXP, src, extra) => E.buildBriefing(src || cutoff(exp), tags || [], opts(exp, extra));

/* ---------- reading the export ---------- */

test('reader matches Python sqlite3 on every column used', () => {
  const spec = {
    sleep_session_record_table: ['row_id', 'start_time', 'end_time', 'start_zone_offset', 'end_zone_offset'],
    sleep_stages_table: ['parent_key', 'stage_start_time', 'stage_end_time', 'stage_type'],
    heart_rate_record_series_table: ['epoch_millis', 'beats_per_minute'],
    steps_record_table: ['local_date', 'app_info_id', 'count'], distance_record_table: ['local_date', 'app_info_id', 'distance'],
    active_calories_burned_record_table: ['local_date', 'app_info_id', 'energy'],
    oxygen_saturation_record_table: ['time', 'percentage'], weight_record_table: ['time', 'weight'], body_fat_record_table: ['time', 'percentage'],
    exercise_session_record_table: ['start_time', 'end_time', 'start_zone_offset'], application_info_table: ['row_id', 'package_name', 'app_name'] };
  for (const [t, cols] of Object.entries(spec)) {
    const py = JSON.parse(execFileSync('python3', ['-I', '-c', `import sqlite3,json,sys;c=sqlite3.connect(sys.argv[1]);print(json.dumps(c.execute("select ${cols.join(',')} from ${t} order by rowid").fetchall()))`, DB], { maxBuffer: 1 << 28 }).toString());
    assert.deepStrictEqual(r.select(t, cols), py, t);
  }
});
test('reader accepts a binary string and a signed byte array', () => {
  const s = new SqliteReader(buf.toString('latin1')), a = new SqliteReader(Array.from(buf, x => (x > 127 ? x - 256 : x)));
  for (const x of [s, a]) assert.deepStrictEqual(x.select('sleep_stages_table', ['stage_type']), r.select('sleep_stages_table', ['stage_type']));
});
test('a missing table reads as empty, not an error', () => { assert.deepStrictEqual(r.select('no_such_table', ['x']), []); });

/* ---------- nights ---------- */

E._setSettings();
const D = E.loadData(r), nights = E.buildNights(D);
test('naps are kept apart from nights and counted toward the next night', () => {
  assert(D.naps.length >= 8, 'naps found: ' + D.naps.length);
  assert.strictEqual(nights.length, 60);
  assert(nights.filter(n => n.nap > 0).length >= 8);
});
test('sleep stages, wake-ups and the broken night are measured', () => {
  assert(nights.every(n => n.hasStageDetail)); assert(nights.filter(n => n.deep > 0 && n.rem > 0).length >= 55);
  const broken = nights[52];
  assert(broken.longestWake >= 75, 'longest wake ' + broken.longestWake);
  assert(broken.wakeups >= 1);
});
test('daytime resting heart rate is read between nights', () => {
  const v = nights.slice(1).map(n => n.dayRest);
  assert(v.every(x => x != null && x > 45 && x < 80), 'resting values ' + v.slice(0, 5));
});

/* ---------- the morning email ---------- */

test('deterministic: same inputs give the same email', () => {
  const a = brief(), b = brief();
  assert.strictEqual(a.text, b.text); assert.strictEqual(a.html, b.html); assert.strictEqual(a.subject, b.subject);
});
test('second raised night in a row gives REST', () => { const b = brief(); assert.strictEqual(b.verdict, 'REST'); assert.strictEqual(b.state, 'STRAINED'); });
test('subject carries verdict, sleep, heart state and date', () => {
  assert.strictEqual(brief().subject, 'REST · Sleep 7.3 h · HR high · Fri Feb 20');
});
test('short night gives EASY with a short headline', () => {
  const b = brief([], Date.UTC(2026, 0, 24, 14, 0));
  assert.strictEqual(b.verdict, 'EASY'); assert.strictEqual(b.view.headline, 'Short on sleep'); assert(/^EASY · Sleep 4\.\d h/.test(b.subject));
});
test('the three tiles and seven nights are in the view', () => {
  const v = brief().view;
  assert.deepStrictEqual(v.tiles.map(t => t.label), ['Heart', 'Sleep', '3-night debt']);
  assert.strictEqual(v.tiles[0].level, 'bad');
  assert.strictEqual(v.week.length, 7); assert(v.week[6].today); assert.strictEqual(v.week[6].hrLevel, 'bad');
});
test('the HTML leads with the colour band and has no images or outside links but the buttons', () => {
  const h = brief().html;
  assert(h.indexOf('#c62828') < h.lastIndexOf('Stay low-key'), 'band first');
  assert(!/<img|<link|@import|https?:\/\/(?!script\.google\.com)/.test(h));
  assert(h.includes('firstlight ' + pkg.version));
});
test('time zone change is noted', () => { assert(/Time zone changed/.test(brief([], Date.UTC(2026, 1, 17, 9, 0)).text)); });
test('a nap is listed in the details', () => { assert(/Nap yesterday/.test(brief().text)); });
test('a Sick tag adds a second signal', () => {
  const b = brief([{ date: '2026-02-19', tag: 'Sick' }]); assert.strictEqual(b.verdict, 'REST');
});
test('Undo removes a tag', () => {
  assert.strictEqual(brief([{ date: '2026-02-19', tag: 'Alcohol' }, { date: '2026-02-19', tag: 'Undo:Alcohol' }]).text, brief().text);
});
test('three Alcohol nights in a week raise a red flag naming the dates', () => {
  const b = brief(['2026-02-14', '2026-02-16', '2026-02-18'].map(d => ({ date: d, tag: 'Alcohol' })));
  assert(/! 3 alcohol nights in the last 7 days\. Feb 14, Feb 16, Feb 18/.test(b.text), b.text);
});
test('unexplained spikes are named, each linking to a tag picker for that night', () => {
  withSetting(S.flags, 'spikes14', 1, () => {
    const b = brief();
    assert(/1 unexplained heart-rate spike in 2 weeks\. Tap the date/.test(b.text), b.text);
    assert(b.html.includes(URL + '?date=2026-02-20'));
    assert(b.text.includes('Tag Feb 20: ' + URL + '?date=2026-02-20'));
  });
});
test('two separate sick bouts raise a red flag', () => {
  const b = brief(['2026-01-28', '2026-01-29', '2026-02-19', '2026-02-20'].map(d => ({ date: d, tag: 'Sick' })));
  assert(/separate bouts/.test(b.text));
});
test('too many excluded nights raise a red flag', () => {
  const tags = []; for (let d = 1; d <= 12; d++) tags.push({ date: '2026-02-' + String(d).padStart(2, '0'), tag: 'Alcohol' });
  assert(/nights are excluded/.test(brief(tags).text));
});
/* ---------- 1.2: telling a real export from a stale one, and saying why there is no verdict ---------- */

const H = 3600e3;
test('freshness: newest write time and a fingerprint that changes with new data', () => {
  const a = E.exportFreshness(cutoff(EXP)), b = E.exportFreshness(cutoff(EXP + H)), c = E.exportFreshness(cutoff(EXP));
  assert(a.newestMs <= EXP && EXP - a.newestMs < 2 * H, 'newest ' + new Date(a.newestMs).toISOString());
  assert.strictEqual(a.fingerprint, c.fingerprint); assert.notStrictEqual(a.fingerprint, b.fingerprint);
});
test('no verdict, data a day old: says sync or the export stopped, not "watch not worn"', () => {
  const b = brief([], EXP + 30 * H, cutoff(EXP));
  assert.strictEqual(b.verdict, null); assert.strictEqual(b.noVerdict, 'stale'); assert(/^No verdict yet · /.test(b.subject));
  assert(/Nothing newer reached Health Connect/.test(b.text) && /restart the phone/.test(b.text), b.text);
});
test('no verdict, other data current but sleep not written yet: no Export now advice', () => {
  const b = brief([], EXP, cutoff(EXP, { sleep_session_record_table: EXP - 24 * H, sleep_stages_table: EXP - 24 * H }));
  assert.strictEqual(b.noVerdict, 'sleep-late'); assert(/hasn't reached Health Connect yet/.test(b.text) && !/Export now/.test(b.text), b.text);
});
test('no verdict, no heart rate overnight: the watch was probably not worn', () => {
  const n0 = Date.UTC(2026, 1, 20, 1), n1 = Date.UTC(2026, 1, 20, 5);
  const b = brief([], EXP, cutoff(EXP, { sleep_session_record_table: EXP - 24 * H, sleep_stages_table: EXP - 24 * H },
    { heart_rate_record_series_table: (x, cols) => x[cols.indexOf('epoch_millis')] >= n0 && x[cols.indexOf('epoch_millis')] <= n1 }));
  assert.strictEqual(b.noVerdict, 'not-worn', b.text);
});
test('a night with heart rate over only part of it: an alert, and no REST', () => {
  const N = nights[45], half = N.start + (N.end - N.start) * 0.55;
  const b = brief([], EXP, cutoff(EXP, {}, { heart_rate_record_series_table: (x, cols) => { const t = x[cols.indexOf('epoch_millis')]; return t >= N.start && t < half; } }));
  assert.strictEqual(b.verdict, 'EASY', b.subject); assert(/Heart rate covers \d+% of the night/.test(b.text)); assert(/REST was not called/.test(b.text));
  assert(b.html.includes('#fff8c5'), 'yellow alert bar');
});
test('stale heart rate on a verdict day: a yellow alert at the top', () => {
  const b = brief([], EXP, cutoff(EXP, { heart_rate_record_series_table: EXP - 20 * H }));
  assert(/^!! Heart rate is \d+ hours behind/m.test(b.text), b.text.slice(0, 400));
});
test('the log: a night that had no briefing is named the next morning', () => {
  const log = ['2026-02-16', '2026-02-17', '2026-02-18'].map(n => ({ kind: 'briefing', night: n, verdict: 'GO' }));
  assert(/Yesterday \(Thu Feb 19\) had no briefing: it would have been EASY/.test(brief([], EXP, null, { log }).text));
  assert(!/had no briefing/.test(brief([], EXP, null, { log: [] }).text), 'no log, no claim');
});
test('the log: a verdict that changed after late data is said openly', () => {
  assert(/Yesterday revised: GO to EASY/.test(brief([], EXP, null, { log: [{ kind: 'briefing', night: '2026-02-19', verdict: 'GO' }] }).text));
  assert(/Changed from GO earlier today/.test(brief([], EXP, null, { log: [{ kind: 'briefing', night: '2026-02-20', verdict: 'GO' }] }).text));
});
test('distance and calories hidden when the app that wrote them missed most steps', () => {
  const src = { select: (t, cols) => cutoff(EXP).select(t, cols).map(x => (t === 'distance_record_table' && cols.includes('app_info_id') ? x.map((v, k) => cols[k] === 'app_info_id' ? 2 : v) : x)) };
  const b = brief([], EXP, src); assert(/Distance, calories\s+not shown/.test(b.text), b.text); assert(!/Distance yesterday/.test(b.text));
});

/* ---------- 1.3: insight from data already in the export ---------- */

test('night-time dip in details, and a flag for a run of small dips', () => {
  assert(/Night-time dip\s+\d+% \(usual \d+ to \d+%\)/.test(brief().text));
  withSetting(S, 'dipLowPct', 60, () => withSetting(S.flags, 'lowDip14', 10, () => assert(/fell less than 60% from day to night on \d+ of the last \d+ nights/.test(brief().text))));
});
test('a slow rise above the half-year low is flagged', () => {
  withSetting(S.flags, 'anchorGapBpm', 0, () => assert(/above your lowest this half-year \(\d+, \w+ \d+\) for 3 weeks/.test(brief().text), brief().text));
  assert(!/lowest this half-year/.test(brief().text));
});
test('recovery after being sick: day count while raised, then back to normal', () => {
  assert(/Day 1 after being sick: heart rate \+\d+ vs normal/.test(brief([{ date: '2026-02-19', tag: 'Sick' }]).text));
  const sick = [{ date: '2026-02-19', tag: 'Sick' }, { date: '2026-02-20', tag: 'Sick' }];
  assert(/Back to your normal heart rate, 2 day\(s\) after being sick/.test(brief(sick, Date.UTC(2026, 1, 22, 9)).text));
  assert(!/after being sick/.test(brief(sick, Date.UTC(2026, 1, 23, 9)).text));
});
test('a long time awake in bed gets the get-up-after-20-minutes note', () => {
  assert(/h awake in bed last night\. If you are awake for more than about 20 minutes/.test(brief([], Date.UTC(2026, 1, 27, 9)).text));
});
test('possible reasons are offered on a raised night', () => {
  withSetting(S, 'bigDayFactor', 0.1, () => assert(/Possible reasons in your data: a big day yesterday/.test(brief().text), brief().text));
  assert(!/Possible reasons/.test(brief([{ date: '2026-02-20', tag: 'Stress' }]).text), 'not when already tagged');
});
test('details name the steps source', () => { assert(/Steps yesterday\s+[\d,]+ \(usual [\d,]+\), from Samsung Health/.test(brief().text)); });

/* ---------- 1.4: effort from heart rate ---------- */

test('effort minutes need an age (or a measured maximum)', () => {
  assert(!/Effort yesterday/.test(brief().text));
  assert(/Effort minutes\s+not shown: set your age/.test(E.buildWeekly(r, [], {}).text));
});
test('effort minutes from heart rate: workouts count, quiet days do not', () => {
  withSetting(S, 'age', 45, () => {
    E._setSettings(); const M = E.effortModel(E.loadData(r), E.buildNights(E.loadData(r)));
    assert(M.on && M.maxFrom === 'the age formula', JSON.stringify(M).slice(0, 200));
    const wd = nights[52].day, quiet = nights[50].day;
    assert(M.byDay[wd].total >= 40 && M.byDay[wd].total <= 100, 'workout day ' + JSON.stringify(M.byDay[wd]));
    assert(M.byDay[quiet].total < 5, 'quiet day ' + JSON.stringify(M.byDay[quiet]));
    const w = E.buildWeekly(r, [], {}).text;
    assert(/Effort minutes\s+\d+ \(\d+ moderate, \d+ vigorous x2\)/.test(w) && /WHO range\s+150 to 300 a week: below it/.test(w) && /Strength training/.test(w), w);
  });
  withSetting(S, 'maxHeartRate', 150, () => { E._setSettings(); assert.strictEqual(E.effortModel(E.loadData(r), nights).maxFrom, 'your setting'); });
  E._setSettings();
});
test('a raised night after a hard day names it as a possible reason', () => {
  withSetting(S, 'age', 45, () => {
    const wd = Date.UTC(2026, 1, 21, 9), N = nights[46];   // the morning after the Feb 20 workout, with that night raised
    const raised = { select: (t, cols) => cutoff(wd).select(t, cols).map(x => { const t0 = t === 'heart_rate_record_series_table' && x[cols.indexOf('epoch_millis')];
      return t0 && t0 >= N.start && t0 <= N.end ? x.map((v, k) => cols[k] === 'beats_per_minute' ? v + 15 : v) : x; }) };
    assert(/Possible reasons in your data: .*high-effort day yesterday|highest-effort day in 3 weeks/.test(brief([], wd, raised).text), brief([], wd, raised).text);
  });
});

/* ---------- 1.5: over time ---------- */

test('doctor summary: 90 days on one page, no outside links', () => {
  const rep = E.buildReport(r, [{ date: '2026-02-19', tag: 'Sick' }], { version: pkg.version });
  assert(/^Health summary \w+ \d+ to Mar 6$/.test(rep.subject));
  assert(rep.view.periods.length === 7 && rep.view.tags.some(x => /^Sick \(1\)/.test(x[0])));
  assert(/Data quality/.test(rep.text) && /Nights recorded\s+60 of 90/.test(rep.text));
  assert(!/<img|<link|https?:\/\//.test(rep.html));
});
test('monthly accuracy check in the first weekly summary of a month', () => {
  const few = E.buildWeekly(r, [{ date: '2026-03-02', tag: 'Good' }], {}).text;   // Mar 6: first week of March
  assert(/Did the verdicts match how you felt\? \(30 days\)/.test(few) && /too few to judge/.test(few));
  const good = []; for (let d = 10; d <= 28; d++) good.push({ date: '2026-02-' + d, tag: 'Good' });
  const w = E.buildWeekly(r, good, {}).text;
  assert(/GO mornings\s+felt Good or OK on \d+ of \d+/.test(w) && /Suggestion/.test(w), w);
});
test('weekly: export timing and firstlight health when given', () => {
  const log = [{ kind: 'briefing', exportMs: Date.UTC(2026, 2, 5, 10, 20), ageH: 0.3 }, { kind: 'no-verdict', exportMs: Date.UTC(2026, 2, 6, 10, 38), ageH: 0.1 }];
  const w = E.buildWeekly(r, [], { log, health: { checkDays: 7, sizeMB: 25.4, growthMBPerDay: 0.1, files: 2, filesMB: 16 }, webAppUrl: URL }).text;
  assert(/Exports\s+2 on 2 of 7 days, arriving 10:20 AM to 10:38 AM/.test(w), w);
  assert(/Last night included\s+on 1 of those 2 days/.test(w) && /firstlight checks\s+ran on 7 of the last 7 days/.test(w));
  assert(/Export size\s+25\.4 MB unzipped; about 8 months/.test(w) && /Doctor summary \(90 days\): .*\?report=90/.test(w));
});
test('weekly: a forced rerun of the same export is counted once', () => {
  const t = Date.UTC(2026, 2, 6, 10, 38), log = [{ kind: 'briefing', file: 'a.zip', exportMs: t, ageH: 0 }, { kind: 'briefing', file: 'a.zip', exportMs: t, ageH: 0 }];
  const w = E.buildWeekly(r, [], { log }).text;
  assert(/Exports\s+1 on 1 of 7 days/.test(w), w);
});
test('weekly: says when exports arrive before you wake, or after midday', () => {
  const at = (h, m) => [4, 5, 6].map(d => ({ kind: 'briefing', file: 'f' + d, exportMs: Date.UTC(2026, 2, d, h, m) }));
  const early = E.buildWeekly(r, [], { log: at(3, 5) }).text, late = E.buildWeekly(r, [], { log: at(14, 10) }).text, usual = E.buildWeekly(r, [], { log: at(9, 30) }).text;
  assert(/Export timing\s+usually 3:05 AM, before you wake/.test(early), early);
  assert(/Export timing\s+usually 2:10 PM, after midday/.test(late), late);
  assert(!/Export timing/.test(usual), usual);
});
test('usual export time is learned from distinct exports in the last 14 days', () => {
  const day = E.isoToDay('2026-03-06'), row = (d, h, m, f) => ({ file: f || 'x' + d, exportMs: Date.UTC(2026, 2, d, h, m) });
  assert.strictEqual(E.usualExportMinute([row(5, 9, 0), row(5, 9, 0, 'x5')], 0, day), null, 'one export, logged twice, is not enough');
  assert.strictEqual(E.usualExportMinute([row(4, 9, 0), row(5, 10, 0), row(6, 9, 30), row(6, 9, 30, 'x6')], 0, day), 570);
  assert.strictEqual(E.usualExportMinute([row(4, 9, 0), row(5, 10, 0), row(6, 9, 30)], 3600, day), 630, 'local time');
});
test('no verdict: an export made before you wake says so', () => {
  const t = Date.UTC(2026, 1, 20, 3, 5);
  const b = brief([], t, cutoff(t, { sleep_session_record_table: t - 24 * H, sleep_stages_table: t - 24 * H }));
  assert.strictEqual(b.noVerdict, 'sleep-late', b.text);
  assert(/made at 3:05 AM, before you usually wake/.test(b.text), b.text);
});
test('email carries all eight buttons', () => {
  const h = brief().html; for (const t of ['Good', 'OK', 'Rough', 'Sick', 'Alcohol', 'Late%20meal', 'Stress', 'Travel']) assert(h.includes('?tag=' + t + '&amp;date=2026-02-20'), t);
});
test('metric units', () => {
  withSetting(S, 'units', 'metric', () => { assert(/Distance yesterday\s+\d+\.\d km/.test(brief().text)); });
});
test('snapshot of the Feb 20 email is unchanged', () => {
  const f = path.join(__dirname, 'expected', '2026-02-20.txt'), b = brief();
  const got = b.subject + '\n\n' + b.text;
  if (process.env.UPDATE || !fs.existsSync(f)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, got); }
  assert.strictEqual(got, fs.readFileSync(f, 'utf8'), 'email text changed: review, then run UPDATE=1 npm test');
});

/* ---------- the weekly summary ---------- */

const feelTags = [{ date: '2026-03-02', tag: 'Good' }, { date: '2026-03-04', tag: 'Rough' }, { date: '2026-02-26', tag: 'Alcohol' }];
test('weekly summary: verdict counts, this week vs last, body, tags and feelings', () => {
  const w = E.buildWeekly(r, feelTags, { version: pkg.version }), v = w.view;
  assert.strictEqual(v.counts.GO + v.counts.EASY + v.counts.REST, 7);
  assert.strictEqual(v.days.length, 7);
  assert.deepStrictEqual(v.rows.slice(0, 3).map(x => x[0]), ['Sleep a night', 'Deep + REM', 'Sleeping heart rate']);
  assert(v.body.some(x => x[0] === 'Weight') && v.body.some(x => x[0] === 'Body fat'));
  assert(v.effects.some(x => /^Alcohol \(1 night\)/.test(x[0])));
  assert.strictEqual(v.feel.GO.Good + v.feel.GO.Rough + v.feel.EASY.Good + v.feel.EASY.Rough + v.feel.REST.Good + v.feel.REST.Rough, 2);
  assert(/^Week to Mar 6 · \d GO · \d EASY · \d REST$/.test(w.subject));
});
test('weekly summary is deterministic and snapshot-stable', () => {
  const a = E.buildWeekly(r, feelTags, { version: pkg.version }), f = path.join(__dirname, 'expected', 'weekly-2026-03-06.txt');
  assert.strictEqual(a.html, E.buildWeekly(r, feelTags, { version: pkg.version }).html);
  const got = a.subject + '\n\n' + a.text;
  if (process.env.UPDATE || !fs.existsSync(f)) fs.writeFileSync(f, got);
  assert.strictEqual(got, fs.readFileSync(f, 'utf8'), 'weekly text changed: review, then run UPDATE=1 npm test');
});
test('setup check lists what the export holds', () => {
  const info = E.inspectExport(r);
  assert.strictEqual(info.nights, 60);
  assert(info.checks.every(c => c[1] === 'ok'), JSON.stringify(info.checks));
});

/* ---------- the Apps Script side, with fake Google services, on the built files ---------- */

// An export as it would have been written at time ms (a copy of the fixture with later rows removed).
function exportAt(ms) {
  const out = path.join(require('os').tmpdir(), 'firstlight-export-' + ms + '.db');
  if (!fs.existsSync(out)) execFileSync('python3', ['-I', '-c', `
import sqlite3, shutil, sys
shutil.copy(sys.argv[1], sys.argv[2]); c = sqlite3.connect(sys.argv[2]); ms = int(sys.argv[3])
for t in ${JSON.stringify(RECORD_TABLES)}: c.execute('delete from ' + t + ' where last_modified_time > ?', (ms,))
c.execute('delete from heart_rate_record_series_table where epoch_millis > ?', (ms,))
c.execute('delete from sleep_stages_table where stage_end_time > ?', (ms,))
c.commit(); c.execute('vacuum'); c.close()`, DB, out, String(ms)]);
  return fs.readFileSync(out).toString('latin1');
}

function appsScript(o) {
  o = o || {};
  execFileSync('node', [path.join(root, 'tools', 'build.js')]);
  const dbStr = buf.toString('latin1');
  const env = { sent: [], props: {}, triggers: [], sheets: 0, url: o.url === undefined ? URL : o.url, failFiles: false,
    rows: [['Logged at (UTC)', 'Night of (morning date)', 'Tag']], nights: null, files: [] };
  env.addFile = (name, lastUpdated, db) => {
    const f = { id: 'zip' + (env.files.length + 1), name, lastUpdated, db, trashed: false };
    f.api = { getId: () => f.id, getName: () => f.name, getLastUpdated: () => new Date(f.lastUpdated), getSize: () => f.db.length,
      getBlob: () => ({ setContentType() {}, file: f }), setTrashed: x => { f.trashed = x; } };
    env.files.push(f); return f;
  };
  const main = env.addFile('Health Connect.zip', Date.UTC(2026, 2, 6, 9, 0), o.db || dbStr);
  Object.defineProperty(env, 'lastUpdated', { get: () => main.lastUpdated, set: v => { main.lastUpdated = v; } });
  const folder = { getId: () => 'folder1', getName: () => 'HealthConnect', getFiles: () => {
    if (env.failFiles) throw new Error('Drive is unavailable');
    const live = env.files.filter(f => !f.trashed); let k = 0; return { hasNext: () => k < live.length, next: () => live[k++].api }; } };
  const makeSheet = rows => ({ getLastRow: () => rows.length, appendRow: x => rows.push(x), setName() {}, setFrozenRows() {},
    getRange: (a, b, n, m) => ({ getValues: () => rows.slice(a - 1, a - 1 + n).map(x => x.slice(b - 1, b - 1 + m)), setNumberFormat() {},
      setValues: v => { if (a === 1 && rows.length === 0) rows.push(v[0]); } }),
    getParent: () => ({ getSpreadsheetTimeZone: () => 'UTC' }) });
  const sheet = makeSheet(env.rows);
  const book = { getSheetByName: n => (n === 'Nights' ? (env.nights ? makeSheet(env.nights) : null) : sheet),
    insertSheet: () => { env.nights = []; return makeSheet(env.nights); } };
  // Pin the clock to the export's morning: maybeAlertNoExport_ reads Date.now(), so with the real
  // clock this suite failed every afternoon (UTC) with a 'no export today' email.
  env.now = o.now === undefined ? main.lastUpdated + 30 * 60 * 1000 : o.now;
  class FixedDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(env.now); }
    static now() { return env.now; }
  }
  const ctx = { console, Date: FixedDate, Logger: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in env.props ? env.props[k] : null), setProperty: (k, v) => { env.props[k] = String(v); } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    DriveApp: { getFoldersByName: () => { let d = false; return { hasNext: () => !d, next: () => { d = true; return folder; } }; }, getFolderById: () => folder, getFileById: () => ({ moveTo() {}, isTrashed: () => false }) },
    Utilities: { unzip: blob => [{ getName: () => 'health_connect_export.db', getDataAsString: cs => { assert.strictEqual(cs, 'ISO-8859-1'); return blob.file.db; } }], formatDate: d => d.toISOString().slice(0, 10) },
    SpreadsheetApp: { create: () => { env.sheets++; return { getId: () => 'sheet1', getSheets: () => [sheet] }; }, openById: () => book },
    ScriptApp: { getProjectTriggers: () => env.triggers.slice(), deleteTrigger: t => { env.triggers.splice(env.triggers.indexOf(t), 1); }, getService: () => ({ getUrl: () => env.url }),
      newTrigger: h => ({ timeBased: () => ({ everyMinutes: m => ({ create: () => env.triggers.push({ m, getHandlerFunction: () => h }) }) }) }) },
    MailApp: { sendEmail: (to, s, t, x) => env.sent.push({ to, s, t, o: x }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
    HtmlService: { createHtmlOutput: h => ({ html: h, setTitle() { return this; }, addMetaTag() { return this; } }) } };
  vm.createContext(ctx);
  if (!o.noConfig) vm.runInContext(fs.readFileSync(path.join(root, 'dist', 'Config.gs'), 'utf8'), ctx, { filename: 'Config.gs' });
  vm.runInContext(fs.readFileSync(path.join(root, 'dist', 'Code.gs'), 'utf8'), ctx, { filename: 'Code.gs' });
  env.ctx = ctx;
  return env;
}

test('build: settings in their own Config.gs, version stamped in Code.gs', () => {
  execFileSync('node', [path.join(root, 'tools', 'build.js')]);
  const code = fs.readFileSync(path.join(root, 'dist', 'Code.gs'), 'utf8'), conf = fs.readFileSync(path.join(root, 'dist', 'Config.gs'), 'utf8');
  assert(!/var HB_CONFIG|var HB_SETTINGS/.test(code)); assert(/var HB_CONFIG/.test(conf) && /var HB_SETTINGS/.test(conf));
  assert(code.includes("var FIRSTLIGHT_VERSION = '" + pkg.version + "';"));
});
test('Apps Script: Code.gs loaded before Config.gs still works', () => {
  execFileSync('node', [path.join(root, 'tools', 'build.js')]);
  const env = appsScript({ noConfig: true });
  vm.runInContext(fs.readFileSync(path.join(root, 'dist', 'Config.gs'), 'utf8'), env.ctx);
  env.ctx.setup(); assert(env.sent.some(m => /^(GO|EASY|REST) · /.test(m.s)));
});
test('Apps Script: a missing Config.gs is named in the error', () => {
  const env = appsScript({ noConfig: true });
  assert.throws(() => env.ctx.setup(), /Config\.gs is missing/);
});
test('Apps Script: setup emails a check and the first briefing; running it twice keeps one timer and one sheet', () => {
  const env = appsScript(), c = env.ctx;
  c.setup();
  assert.strictEqual(env.sent.length, 2);
  assert.strictEqual(env.sent[0].s, 'firstlight: Setup check'); assert(/✓ Heart rate: [\d,]+ readings/.test(env.sent[0].t)); assert(/✓ Email buttons: web app found/.test(env.sent[0].t));
  assert(/^(GO|EASY|REST) · Sleep \d+\.\d h · HR \w+ · Fri Mar 6$/.test(env.sent[1].s), env.sent[1].s);
  c.setup();
  assert.strictEqual(env.triggers.length, 1); assert.strictEqual(env.triggers[0].m, 15); assert.strictEqual(env.sheets, 1);
});
test('Apps Script: setup check warns when the web app is not deployed', () => {
  const env = appsScript({ url: null }); env.ctx.setup();
  assert(/! Email buttons: not deployed yet/.test(env.sent[0].t));
});
test('Apps Script: send once per export, buttons, tags, red flag, recipient', () => {
  const env = appsScript(), c = env.ctx;
  c.setup(); const n = env.sent.length;
  c.checkForExport(); assert.strictEqual(env.sent.length, n, 'same export sent twice');
  const page = c.doGet({ parameter: { tag: 'Sick', date: '2026-03-06' } });
  assert(/Confirm/.test(page.html)); assert.strictEqual(env.rows.length, 1, 'opening the page must not log');
  assert(/What was behind the night of 2026-03-02/.test(c.doGet({ parameter: { date: '2026-03-02' } }).html));
  assert(/isn't valid/.test(c.doGet({ parameter: { tag: '<b>', date: 'x' } }).html));
  assert.throws(() => c.logTag('Bogus', '2026-02-20'));
  env.lastUpdated += 1000; c.checkForExport();
  assert.strictEqual(env.sent.length, n, 'Drive touched the file but nothing new inside: no email');
  ['2026-03-02', '2026-03-04', '2026-03-06'].forEach(d => c.logTag('Alcohol', d));
  c.sendNow();
  assert.strictEqual(env.sent.length, n + 1); assert(/! 3 alcohol nights/.test(env.sent[n].t));
  vm.runInContext("HB_CONFIG.recipient = 'other@example.com';", c); c.sendNow();
  assert.strictEqual(env.sent[n + 1].to, 'other@example.com');
});
test('Apps Script: buttons use the deployed /exec address once known, not the editor /dev one', () => {
  const env = appsScript({ url: 'https://script.google.com/macros/s/HEAD/dev' }), c = env.ctx;
  c.setup(); const last = () => env.sent[env.sent.length - 1].o.htmlBody;
  assert(last().includes('/HEAD/dev?tag='));
  env.url = 'https://script.google.com/macros/s/LIVE/exec'; c.doGet({ parameter: { tag: 'OK', date: '2026-03-06' } });
  env.url = 'https://script.google.com/macros/s/HEAD/dev'; c.sendNow();
  assert(last().includes('/LIVE/exec?tag=') && !last().includes('/dev?'));
});
test('Apps Script: weekly summary on the chosen day, once', () => {
  const env = appsScript(), c = env.ctx;
  vm.runInContext("HB_CONFIG.weeklySummaryDay = 'Fri';", c);
  c.setup();
  assert.deepStrictEqual(env.sent.map(m => m.s.split(' · ')[0]), ['firstlight: Setup check', env.sent[1].s.split(' · ')[0], 'Week to Mar 6']);
  assert(/firstlight checks\s+ran on 1 of the last 7 days/.test(env.sent[2].t) && /Export files\s+1 /.test(env.sent[2].t), env.sent[2].t);
  env.addFile('Health Connect (1).zip', env.lastUpdated + 3600e3, exportAt(Date.UTC(2026, 2, 6, 10, 0))); c.checkForExport();
  assert.strictEqual(env.sent.filter(m => /^Week to/.test(m.s)).length, 1);
});
test('Apps Script: an unexpected failure is emailed, at most once a day', () => {
  const env = appsScript(), c = env.ctx;
  c.setup(); const n = env.sent.length;
  env.failFiles = true; c.checkForExport(); c.checkForExport();
  assert.strictEqual(env.sent.length, n + 1); env.sent.splice(0, n); assert.strictEqual(env.sent[0].s, 'firstlight: something went wrong'); assert(/Drive is unavailable/.test(env.sent[0].t));
});


/* ---------- 1.2 on the Apps Script side: the Dec 9 morning, replayed on synthetic data ---------- */

test('Apps Script: an old file that Drive marks modified is not a new export; the real one is', () => {
  const day1 = Date.UTC(2026, 2, 5, 9, 0), day2 = Date.UTC(2026, 2, 6, 9, 0);
  const env = appsScript({ db: exportAt(day1), now: day1 + 30 * 60e3 }), c = env.ctx;
  env.lastUpdated = day1; c.setup();
  assert(/· Thu Mar 5$/.test(env.sent[1].s), env.sent[1].s); const n = env.sent.length;
  env.now = day2 + 26 * 60e3; env.lastUpdated = day2 + 20 * 60e3;   // 10:20: Drive touches yesterday's file
  c.checkForExport(); assert.strictEqual(env.sent.length, n, 'no email for the touched file: ' + (env.sent[n] || {}).s);
  env.now = Date.UTC(2026, 2, 6, 15, 30); c.checkForExport();         // 3:30 PM: still no real export, so the reminder fires
  assert.strictEqual(env.sent[n].s, 'firstlight: no export today');
  env.addFile('Health Connect (1).zip', Date.UTC(2026, 2, 6, 15, 36), exportAt(day2)); env.now = Date.UTC(2026, 2, 6, 15, 40);
  c.checkForExport(); assert(/^(GO|EASY|REST) · Sleep .* · Fri Mar 6$/.test(env.sent[n + 1].s), env.sent[n + 1].s);
  const log = env.nights.slice(1).map(x => x[1] + ' ' + x[2] + ' ' + x[11]);
  assert.deepStrictEqual(log, ['briefing 2026-03-05 Health Connect.zip', 'no-export 2026-03-06 ', 'briefing 2026-03-06 Health Connect (1).zip']);
});
test('Apps Script: a late export gets a waiting note, then the reminder, each once and logged', () => {
  const day1 = Date.UTC(2026, 2, 5, 9, 0);
  const env = appsScript({ db: exportAt(day1), now: day1 + 30 * 60e3 }), c = env.ctx;
  env.lastUpdated = day1; c.setup(); const n = env.sent.length;
  env.now = Date.UTC(2026, 2, 6, 11, 50); c.checkForExport(); assert.strictEqual(env.sent.length, n, 'too early for the note');
  env.now = Date.UTC(2026, 2, 6, 12, 5); c.checkForExport(); c.checkForExport();
  assert.strictEqual(env.sent.length, n + 1); const w = env.sent[n];
  assert.strictEqual(w.s, "firstlight: waiting for today's export");
  assert(/firstlight is running: it checked at 12:05 PM/.test(w.t) && /The last one arrived Thu Mar 5 at 9:00 AM/.test(w.t) && /reminder/.test(w.t), w.t);
  env.now = Date.UTC(2026, 2, 6, 15, 5); c.checkForExport(); c.checkForExport();
  assert.strictEqual(env.sent.length, n + 2); const a = env.sent[n + 1];
  assert.strictEqual(a.s, 'firstlight: no export today');
  assert(/Scheduled export is on/.test(a.t) && /Drive > Battery: set it to Unrestricted/.test(a.t) && /restart the phone/.test(a.t) && !/Export now/.test(a.t), a.t);
  assert.deepStrictEqual(env.nights.slice(1).map(x => x[1] + ' ' + x[2]), ['briefing 2026-03-05', 'waiting 2026-03-06', 'no-export 2026-03-06']);
});
test('Apps Script: the waiting note follows the usual export time once there is history', () => {
  const env = appsScript(), c = env.ctx; c.setup();
  vm.runInContext("HB_CONFIG.waitingNoteHours = 2;", c);
  ['2026-03-03T09:00:00Z', '2026-03-04T09:10:00Z', '2026-03-05T08:50:00Z'].forEach((t, k) =>
    env.nights.push(['', 'briefing', t.slice(0, 10), 'GO', '', '', '', '', '', '', 'yes', 'f' + k, t, '', '', '', '']));
  env.props.lastExportDay = '2026-03-05';
  env.now = Date.UTC(2026, 2, 7, 10, 55); c.checkForExport(); const n = env.sent.length;
  env.now = Date.UTC(2026, 2, 7, 10, 59); c.checkForExport(); assert.strictEqual(env.sent.length, n, 'before 11:00');
  env.now = Date.UTC(2026, 2, 7, 11, 2); c.checkForExport();
  assert.strictEqual(env.sent.length, n + 1); assert(/usually arrives around 9:00 AM/.test(env.sent[n].t), env.sent[n].t);
});
test('Apps Script: the weekly summary still comes on its day when no export does', () => {
  const day1 = Date.UTC(2026, 2, 5, 9, 0);
  const env = appsScript({ db: exportAt(day1), now: day1 + 30 * 60e3 }), c = env.ctx;
  vm.runInContext("HB_CONFIG.weeklySummaryDay = 'Fri';", c);
  env.lastUpdated = day1; c.setup(); const n = env.sent.length;
  env.now = Date.UTC(2026, 2, 6, 15, 5); c.checkForExport(); c.checkForExport();
  assert.deepStrictEqual(env.sent.slice(n).map(m => m.s.split(' · ')[0]), [env.sent[n].s.split(' · ')[0], 'firstlight: no export today']);
  assert(/^Week to /.test(env.sent[n].s), env.sent[n].s);
  env.addFile('Health Connect (1).zip', Date.UTC(2026, 2, 6, 15, 36), exportAt(Date.UTC(2026, 2, 6, 9, 0))); env.now = Date.UTC(2026, 2, 6, 15, 40);
  c.checkForExport(); assert.strictEqual(env.sent.filter(m => /^Week to/.test(m.s)).length, 1, 'not sent twice');
});
test('Apps Script: running setup again does not resend the briefing', () => {
  const env = appsScript(), c = env.ctx;
  c.setup(); const n = env.sent.length; c.setup();
  assert.deepStrictEqual(env.sent.slice(n).map(m => m.s), ['firstlight: Setup check']);
  assert(/already running/.test(env.sent[n].t) && /sendNow/.test(env.sent[n].t), env.sent[n].t);
  assert.strictEqual(env.nights.length, 2, 'one log row');
});
test('Apps Script: upgrading from 1.1 does not resend the morning email', () => {
  const env = appsScript(), c = env.ctx;
  c.setup(); const n = env.sent.length;
  delete env.props.lastFingerprint; delete env.props.exportsSeen;   // as a 1.1 install would have it
  c.checkForExport(); assert.strictEqual(env.sent.length, n);
});
test('Apps Script: one no-verdict note a day, then the briefing when the night arrives', () => {
  const day = Date.UTC(2026, 2, 6, 6, 0);   // before last night was written
  const env = appsScript({ db: exportAt(Date.UTC(2026, 2, 5, 9)), now: day }), c = env.ctx;
  env.lastUpdated = Date.UTC(2026, 2, 5, 9); c.setup(); const n = env.sent.length;
  env.addFile('a.zip', day - 60e3, exportAt(day - 2 * 3600e3)); c.checkForExport();
  assert(/^No verdict yet/.test(env.sent[n].s), env.sent[n].s);
  env.addFile('b.zip', day + 60e3, exportAt(day)); env.now = day + 5 * 60e3; c.checkForExport();
  assert.strictEqual(env.sent.length, n + 1, 'second note the same day is not sent');
  env.addFile('c.zip', day + 4 * 3600e3, exportAt(day + 4 * 3600e3)); env.now = day + 4.1 * 3600e3; c.checkForExport();
  assert(/^(GO|EASY|REST) · /.test(env.sent[n + 1].s), env.sent[n + 1].s);
});
test('Apps Script: calm mode skips a quiet GO morning but logs it', () => {
  const env = appsScript({ db: exportAt(Date.UTC(2026, 2, 6, 9, 0)) }), c = env.ctx;
  vm.runInContext('HB_CONFIG.calmMode = true;', c); c.setup(); const n = env.sent.length;   // setup always sends
  env.addFile('Health Connect (1).zip', env.lastUpdated + 3600e3, exportAt(Date.UTC(2026, 2, 6, 10, 0))); env.now += 3600e3; c.checkForExport();
  const row = env.nights[env.nights.length - 1];
  assert.strictEqual(row[3], 'GO', 'fixture morning is GO'); assert.strictEqual(row[10], 'no'); assert.strictEqual(env.sent.length, n);
});
test('Apps Script: keepExportFiles trashes older confirmed exports, never the newest or last-touched', () => {
  const env = appsScript(), c = env.ctx;
  const old = env.addFile('old.zip', Date.UTC(2026, 2, 4, 9), exportAt(Date.UTC(2026, 2, 4, 9)));
  const mid = env.addFile('mid.zip', Date.UTC(2026, 2, 5, 9), exportAt(Date.UTC(2026, 2, 5, 9)));
  vm.runInContext('HB_CONFIG.keepExportFiles = 1;', c); c.setup();
  assert(old.trashed && mid.trashed && !env.files[0].trashed);
});
test('Apps Script: the doctor summary page opens from the web app', () => {
  const env = appsScript(), c = env.ctx; c.setup();
  const page = c.doGet({ parameter: { report: '90' } });
  assert(/HEALTH SUMMARY/.test(page.html) && /Data quality/.test(page.html));
});

console.log('\n' + passed + ' tests passed');
