#!/usr/bin/env node
// Redraw docs/sample-email.png and docs/sample-weekly.png from the synthetic export.
// Needs Playwright with Chromium (not a dependency of the script itself).
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const { SqliteReader } = require('../src/SqliteReader.js');
const E = require('../src/Engine.js');
const S = require('../src/Config.js').HB_SETTINGS;
const r = new SqliteReader(fs.readFileSync(path.join(root, 'test', 'fixture', 'health_connect_export.db')));
const version = require('../package.json').version, URL = 'https://script.google.com/macros/s/EXAMPLE/exec';
// The Feb 20 morning, with the spike threshold lowered so the sample shows a red flag.
const exp = Date.UTC(2026, 1, 20, 9, 0);
const ends = { sleep_session_record_table: 'end_time', sleep_stages_table: 'stage_end_time', heart_rate_record_series_table: 'epoch_millis',
  oxygen_saturation_record_table: 'time', weight_record_table: 'time', body_fat_record_table: 'time', exercise_session_record_table: 'end_time',
  steps_record_table: 'end_time', distance_record_table: 'end_time', active_calories_burned_record_table: 'end_time' };
const cut = { select(t, c) { const e = ends[t], rows = r.select(t, e ? c.concat([e]) : c); return e ? rows.filter(x => x[x.length - 1] <= exp).map(x => x.slice(0, c.length)) : rows; } };
S.flags.spikes14 = 1;
const daily = E.buildBriefing(cut, [{ date: '2026-02-17', tag: 'Late meal' }], { exportTimeMs: exp, webAppUrl: URL, version });
S.flags.spikes14 = 3;
const weekly = E.buildWeekly(r, [{ date: '2026-03-02', tag: 'Good' }, { date: '2026-03-03', tag: 'Good' }, { date: '2026-03-04', tag: 'OK' }, { date: '2026-02-26', tag: 'Alcohol' }], { version });
(async () => {
  const { chromium } = require('playwright');
  const b = await chromium.launch();
  for (const [name, html] of [['sample-email', daily.html], ['sample-weekly', weekly.html]]) {
    const p = await b.newPage({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 2 });
    await p.setContent(html);
    await p.screenshot({ path: path.join(root, 'docs', name + '.png'), fullPage: true });
  }
  await b.close();
  console.log('wrote docs/sample-email.png and docs/sample-weekly.png');
})();
