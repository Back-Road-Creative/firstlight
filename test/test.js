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
const END_COL = { sleep_session_record_table: 'end_time', sleep_stages_table: 'stage_end_time', heart_rate_record_series_table: 'epoch_millis',
  oxygen_saturation_record_table: 'time', weight_record_table: 'time', body_fat_record_table: 'time', exercise_session_record_table: 'end_time',
  steps_record_table: 'end_time', distance_record_table: 'end_time', active_calories_burned_record_table: 'end_time' };
const cutoff = ms => ({ select(t, cols) {
  const tc = END_COL[t], rows = r.select(t, tc ? cols.concat([tc]) : cols);
  return tc ? rows.filter(x => x[x.length - 1] <= ms).map(x => x.slice(0, cols.length)) : rows;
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
test('no verdict when last night is missing from the export', () => {
  const b = brief([], EXP + 30 * 3600e3, cutoff(EXP)); assert.strictEqual(b.verdict, null); assert(/^No verdict today · /.test(b.subject));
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

function appsScript(o) {
  o = o || {};
  execFileSync('node', [path.join(root, 'tools', 'build.js')]);
  const dbStr = buf.toString('latin1');
  const env = { sent: [], props: {}, triggers: [], sheets: 0, lastUpdated: Date.UTC(2026, 2, 6, 9, 0), url: o.url === undefined ? URL : o.url, failFiles: false,
    rows: [['Logged at (UTC)', 'Night of (morning date)', 'Tag']] };
  const zipFile = { getId: () => 'zip1', getName: () => 'Health Connect.zip', getLastUpdated: () => new Date(env.lastUpdated), getBlob: () => ({ setContentType() {} }) };
  const folder = { getId: () => 'folder1', getName: () => 'HealthConnect', getFiles: () => {
    if (env.failFiles) throw new Error('Drive is unavailable');
    let d = false; return { hasNext: () => !d, next: () => { d = true; return zipFile; } }; } };
  const sheet = { getLastRow: () => env.rows.length, appendRow: x => env.rows.push(x), setName() {}, setFrozenRows() {},
    getRange: (a, b, n, m) => ({ getValues: () => env.rows.slice(a - 1, a - 1 + n).map(x => x.slice(b - 1, b - 1 + m)), setNumberFormat() {}, setValues() {} }),
    getParent: () => ({ getSpreadsheetTimeZone: () => 'UTC' }) };
  // Pin the clock to the export's morning: maybeAlertNoExport_ reads Date.now(), so with the real
  // clock this suite failed every afternoon (UTC) with a 'no export today' email.
  env.now = o.now === undefined ? env.lastUpdated + 30 * 60 * 1000 : o.now;
  class FixedDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(env.now); }
    static now() { return env.now; }
  }
  const ctx = { console, Date: FixedDate, Logger: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in env.props ? env.props[k] : null), setProperty: (k, v) => { env.props[k] = String(v); } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    DriveApp: { getFoldersByName: () => { let d = false; return { hasNext: () => !d, next: () => { d = true; return folder; } }; }, getFolderById: () => folder, getFileById: () => ({ moveTo() {}, isTrashed: () => false }) },
    Utilities: { unzip: () => [{ getName: () => 'health_connect_export.db', getDataAsString: cs => { assert.strictEqual(cs, 'ISO-8859-1'); return dbStr; } }], formatDate: d => d.toISOString().slice(0, 10) },
    SpreadsheetApp: { create: () => { env.sheets++; return { getId: () => 'sheet1', getSheets: () => [sheet] }; }, openById: () => ({ getSheetByName: () => sheet }) },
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
  ['2026-03-02', '2026-03-04', '2026-03-06'].forEach(d => c.logTag('Alcohol', d));
  env.lastUpdated += 1000; c.checkForExport();
  assert.strictEqual(env.sent.length, n + 1); assert(/! 3 alcohol nights/.test(env.sent[n].t));
  vm.runInContext("HB_CONFIG.recipient = 'other@example.com';", c); env.lastUpdated += 1000; c.checkForExport();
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
  env.lastUpdated += 1000; c.checkForExport();
  assert.strictEqual(env.sent.filter(m => /^Week to/.test(m.s)).length, 1);
});
test('Apps Script: an unexpected failure is emailed, at most once a day', () => {
  const env = appsScript(), c = env.ctx;
  c.setup(); const n = env.sent.length;
  env.failFiles = true; c.checkForExport(); c.checkForExport();
  assert.strictEqual(env.sent.length, n + 1); env.sent.splice(0, n); assert.strictEqual(env.sent[0].s, 'firstlight: something went wrong'); assert(/Drive is unavailable/.test(env.sent[0].t));
});

console.log('\n' + passed + ' tests passed');
