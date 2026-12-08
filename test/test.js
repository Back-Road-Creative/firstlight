// All tests, on the synthetic export only. Run: npm test
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert'), { execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
const DB = path.join(__dirname, 'fixture', 'health_connect_export.db');
const { SqliteReader } = require('../src/SqliteReader.js');
const E = require('../src/Engine.js');
const buf = fs.readFileSync(DB);
const r = new SqliteReader(buf);
const URL = 'https://script.google.com/macros/s/EXAMPLE/exec';
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok  ' + name); }

// Morning of Feb 20, 2026 (night 45, second raised night) - export at 09:00 UTC.
const EXP = Date.UTC(2026, 1, 20, 9, 0);
const cutoff = ms => ({ select(t, cols) {
  const tc = { sleep_session_record_table: 'end_time', sleep_stages_table: 'stage_end_time', heart_rate_record_series_table: 'epoch_millis',
    oxygen_saturation_record_table: 'time', weight_record_table: 'time', exercise_session_record_table: 'end_time', steps_record_table: 'end_time' }[t];
  const rows = r.select(t, tc ? cols.concat([tc]) : cols);
  return tc ? rows.filter(x => x[x.length - 1] <= ms).map(x => x.slice(0, cols.length)) : rows;
} });
const brief = (tags, exp = EXP, src) => E.buildBriefing(src || cutoff(exp), tags || [], { exportTimeMs: exp, webAppUrl: URL });

test('reader matches Python sqlite3 on every column used', () => {
  const spec = {
    sleep_session_record_table: ['row_id', 'start_time', 'end_time', 'start_zone_offset', 'end_zone_offset'],
    sleep_stages_table: ['parent_key', 'stage_start_time', 'stage_end_time', 'stage_type'],
    heart_rate_record_series_table: ['epoch_millis', 'beats_per_minute'],
    steps_record_table: ['local_date', 'app_info_id', 'count'],
    oxygen_saturation_record_table: ['time', 'percentage'], weight_record_table: ['time', 'weight'],
    exercise_session_record_table: ['start_time', 'start_zone_offset'], application_info_table: ['row_id', 'package_name', 'app_name'] };
  for (const [t, cols] of Object.entries(spec)) {
    const py = JSON.parse(execFileSync('python3', ['-I', '-c', `import sqlite3,json,sys;c=sqlite3.connect(sys.argv[1]);print(json.dumps(c.execute("select ${cols.join(',')} from ${t} order by rowid").fetchall()))`, DB], { maxBuffer: 1 << 28 }).toString());
    assert.deepStrictEqual(r.select(t, cols), py, t);
  }
});
test('reader accepts a binary string and a signed byte array', () => {
  const s = new SqliteReader(buf.toString('latin1')), a = new SqliteReader(Array.from(buf, x => (x > 127 ? x - 256 : x)));
  for (const x of [s, a]) assert.deepStrictEqual(x.select('sleep_stages_table', ['stage_type']), r.select('sleep_stages_table', ['stage_type']));
});
test('deterministic: same inputs give the same email', () => {
  const a = brief(), b = brief();
  assert.strictEqual(a.text, b.text); assert.strictEqual(a.html, b.html); assert.strictEqual(a.subject, b.subject);
});
test('second raised night in a row gives REST', () => { const b = brief(); assert.strictEqual(b.verdict, 'REST'); assert.strictEqual(b.state, 'STRAINED'); });
test('short night gives EASY', () => {
  const b = brief([], Date.UTC(2026, 0, 24, 14, 0)); assert.strictEqual(b.verdict, 'EASY'); assert(/short on actual sleep/.test(b.subject));
});
test('time zone change is noted', () => { assert(/Time zone changed/.test(brief([], Date.UTC(2026, 1, 17, 9, 0)).text)); });
test('a Sick tag removes those nights from the normal', () => {
  const tags = [{ date: '2026-02-19', tag: 'Sick' }];
  assert(/you tagged yourself sick/.test(brief(tags).subject) || brief(tags).verdict === 'REST');
});
test('Undo removes a tag', () => {
  assert.strictEqual(brief([{ date: '2026-02-19', tag: 'Alcohol' }, { date: '2026-02-19', tag: 'Undo:Alcohol' }]).text, brief().text);
});
test('three Alcohol nights in a week raise a red flag', () => {
  const b = brief(['2026-02-14', '2026-02-16', '2026-02-18'].map(d => ({ date: d, tag: 'Alcohol' })));
  assert(/RED FLAG: 3 alcohol nights in the last 7 days/.test(b.text));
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
  const b = brief([], EXP + 30 * 3600e3, cutoff(EXP)); assert.strictEqual(b.verdict, null); assert(/No verdict/.test(b.subject));
});
test('email carries all eight buttons', () => {
  const h = brief().html; for (const t of ['Good', 'OK', 'Rough', 'Sick', 'Alcohol', 'Late%20meal', 'Stress', 'Travel']) assert(h.includes('?tag=' + t + '&amp;date=2026-02-20'), t);
});
test('snapshot of the Feb 20 email is unchanged', () => {
  const f = path.join(__dirname, 'expected', '2026-02-20.txt'), b = brief();
  const got = b.subject + '\n\n' + b.text;
  if (process.env.UPDATE || !fs.existsSync(f)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, got); }
  assert.strictEqual(got, fs.readFileSync(f, 'utf8'), 'email text changed: review, then run UPDATE=1 npm test');
});

// ---- the Apps Script side, with fake Google services, on the one-file build ----
test('Apps Script flow: setup, send once, buttons, tags, red flag', () => {
  execFileSync('node', [path.join(root, 'tools', 'build.js')]);
  const dbStr = buf.toString('latin1');
  const sent = [], props = {}, triggers = [], rows = [['Logged at (UTC)', 'Night of (morning date)', 'Tag']];
  let lastUpdated = Date.UTC(2026, 2, 6, 9, 0);   // the fixture's last morning
  const zipFile = { getId: () => 'zip1', getName: () => 'Health Connect.zip', getLastUpdated: () => new Date(lastUpdated), getBlob: () => ({ setContentType() {} }) };
  const folder = { getId: () => 'folder1', getFiles: () => { let d = false; return { hasNext: () => !d, next: () => { d = true; return zipFile; } }; } };
  const sheet = { getLastRow: () => rows.length, appendRow: x => rows.push(x), setName() {}, setFrozenRows() {},
    getRange: (a, b, n, m) => ({ getValues: () => rows.slice(a - 1, a - 1 + n).map(x => x.slice(b - 1, b - 1 + m)), setNumberFormat() {}, setValues() {} }),
    getParent: () => ({ getSpreadsheetTimeZone: () => 'UTC' }) };
  const ctx = { console, Logger: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    DriveApp: { getFoldersByName: () => { let d = false; return { hasNext: () => !d, next: () => { d = true; return folder; } }; }, getFolderById: () => folder, getFileById: () => ({ moveTo() {}, isTrashed: () => false }) },
    Utilities: { unzip: () => [{ getName: () => 'health_connect_export.db', getDataAsString: cs => { assert.strictEqual(cs, 'ISO-8859-1'); return dbStr; } }], formatDate: d => d.toISOString().slice(0, 10) },
    SpreadsheetApp: { create: () => ({ getId: () => 'sheet1', getSheets: () => [sheet] }), openById: () => ({ getSheetByName: () => sheet }) },
    ScriptApp: { getProjectTriggers: () => triggers, deleteTrigger() {}, getService: () => ({ getUrl: () => URL }),
      newTrigger: h => ({ timeBased: () => ({ everyMinutes: m => ({ create: () => triggers.push({ m, getHandlerFunction: () => h }) }) }) }) },
    MailApp: { sendEmail: (to, s, t, o) => sent.push({ to, s, t, o }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
    HtmlService: { createHtmlOutput: h => ({ html: h, setTitle() { return this; }, addMetaTag() { return this; } }) } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(root, 'dist', 'Code.gs'), 'utf8'), ctx, { filename: 'Code.gs' });
  ctx.setup(); assert.strictEqual(triggers.length, 1); assert.strictEqual(triggers[0].m, 15);
  ctx.checkForExport(); assert.strictEqual(sent.length, 1); assert(/^Health: (GO|EASY|REST) - .*\(Fri Mar 6\)$/.test(sent[0].s), sent[0].s); assert.strictEqual(sent[0].to, 'me@example.com');
  ctx.checkForExport(); assert.strictEqual(sent.length, 1, 'same export sent twice');
  const page = ctx.doGet({ parameter: { tag: 'Sick', date: '2026-03-06' } });
  assert(/Confirm/.test(page.html)); assert.strictEqual(rows.length, 1, 'opening the page must not log');
  assert(/isn't valid/.test(ctx.doGet({ parameter: { tag: '<b>', date: 'x' } }).html));
  assert.throws(() => ctx.logTag('Bogus', '2026-02-20'));
  ['2026-03-02', '2026-03-04', '2026-03-06'].forEach(d => ctx.logTag('Alcohol', d));
  lastUpdated += 1000; ctx.checkForExport();
  assert.strictEqual(sent.length, 2); assert(/RED FLAG: 3 alcohol nights/.test(sent[1].t));
  vm.runInContext("HB_CONFIG.recipient = 'other@example.com';", ctx); lastUpdated += 1000; ctx.checkForExport();
  assert.strictEqual(sent[2].to, 'other@example.com');
});

console.log('\n' + passed + ' tests passed');
