/**
 * Google Apps Script glue.
 *
 *   setup()           run once by hand: creates the tags sheet and the timer, then emails a
 *                     setup check and your first briefing.
 *   checkForExport()  runs every 15 minutes: when a new export is in Drive, sends the email
 *                     (plus the weekly summary on the chosen day). An export counts as new
 *                     only when its contents are new, not when Drive marks a file modified.
 *   doGet()           the page behind the email buttons (shows a Confirm button; logs nothing on its
 *                     own), and the doctor summary (?report=90).
 *   logTag()          called by that page's Confirm button.
 *   sendNow()         sends today's briefing again, for testing.
 *
 * The emails themselves come from Engine.js and Render.js and are deterministic. This file
 * only moves files, stores a few markers, and sends mail.
 */

var ALLOWED_TAGS = ['Good', 'OK', 'Rough', 'Sick', 'Alcohol', 'Late meal', 'Stress', 'Travel'];

function cfg_() {
  if (typeof HB_CONFIG === 'undefined') throw new Error('Config.gs is missing. Add it from the firstlight download, next to Code.gs.');
  return HB_CONFIG;
}
function version_() { return typeof FIRSTLIGHT_VERSION !== 'undefined' ? FIRSTLIGHT_VERSION : ''; }

/* ---------------- setup ---------------- */

function setup() {
  var C = cfg_(), props = PropertiesService.getScriptProperties();
  var folder = findFolder_();
  if (!folder) throw new Error('No Drive folder named "' + C.folderName + '" found. Set folderName in Config.gs.');
  props.setProperty('folderId', folder.getId());

  var sheetId = props.getProperty('tagsSheetId');
  if (!sheetId || !fileExists_(sheetId)) {
    var ss = SpreadsheetApp.create(C.tagsSheetName);
    var sh = ss.getSheets()[0];
    sh.setName('Tags');
    sh.getRange('A:C').setNumberFormat('@');   // keep dates as plain text
    sh.getRange(1, 1, 1, 3).setValues([['Logged at (UTC)', 'Night of (morning date)', 'Tag']]);
    sh.setFrozenRows(1);
    DriveApp.getFileById(ss.getId()).moveTo(folder);
    props.setProperty('tagsSheetId', ss.getId());
  }
  logSheet_();

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'checkForExport') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkForExport').timeBased().everyMinutes(C.checkEveryMinutes).create();
  Logger.log('Setup done. Folder %s, tags sheet %s. Checking every %s minutes.', folder.getId(), props.getProperty('tagsSheetId'), C.checkEveryMinutes);

  var running = !!(props.getProperty('lastFingerprint') || props.getProperty('lastExportKey'));   // set up before: don't resend
  sendSetupCheck_(folder, running);
  checkForExport(!running);
}

/** Send today's briefing now, even if it was already sent. For testing. */
function sendNow() { checkForExport(true); }

/** One email listing what setup found, so a problem shows on day one, not as a missing email later. */
function sendSetupCheck_(folder, running) {
  var rows = [['Drive folder', 'ok', folder.getName()]], info = null, file = latestExport_();
  if (!file) rows.push(['Export', 'bad', 'no .zip in the folder yet: turn on Scheduled export on the phone']);
  else {
    var ageH = (Date.now() - file.getLastUpdated().getTime()) / 3600000;
    rows.push(['Export', ageH > 30 ? 'warn' : 'ok', file.getName() + ', updated ' + (ageH < 1 ? 'under an hour' : Math.round(ageH) + ' hours') + ' ago']);
    try { info = inspectExport(readerFor_(file).reader); rows = rows.concat(info.checks); }
    catch (err) { rows.push(['Reading the export', 'bad', String(err && err.message || err)]); }
  }
  var url = webAppUrl_();
  rows.push(['Email buttons', url ? 'ok' : 'warn', url ? 'web app found' : 'not deployed yet: Deploy > New deployment > Web app, then run setup again']);
  rows.push(['Tags sheet', 'ok', cfg_().tagsSheetName]);
  rows.push(['Checks for new exports', 'ok', 'every ' + cfg_().checkEveryMinutes + ' minutes']);
  var weekly = cfg_().weeklySummaryDay;
  rows.push(['Weekly summary', 'ok', weekly ? 'on ' + weekly + ' mornings' : 'off']);
  var bad = rows.filter(function (r) { return r[1] === 'bad'; }).length, warn = rows.filter(function (r) { return r[1] === 'warn'; }).length;
  var title = bad ? 'Setup needs attention' : 'Setup check';
  var mark = { ok: '✓', warn: '!', bad: '✗' }, col = { ok: '#1a7f37', warn: '#bf8700', bad: '#cf222e' };
  var next = running ? 'firstlight was already running, so the export it has briefed on is not sent again. Your next briefing follows the next new export (sendNow resends today\'s).'
    : 'Your first briefing follows in a separate email.';
  var text = title + '\n\n' + rows.map(function (r) { return mark[r[1]] + ' ' + r[0] + ': ' + r[2]; }).join('\n') +
    '\n\n' + (bad ? 'Fix the ✗ lines, then run setup again.' : next) + '\n';
  var html = '<div style="font-family:Arial,sans-serif;max-width:560px;color:#1f2328"><h2 style="margin:0 0 10px">firstlight: ' + esc_(title) + '</h2>' +
    '<table style="font-size:14px;border-collapse:collapse">' + rows.map(function (r) {
      return '<tr><td style="padding:4px 8px 4px 0;color:' + col[r[1]] + ';font-weight:bold">' + mark[r[1]] + '</td><td style="padding:4px 12px 4px 0;white-space:nowrap">' + esc_(r[0]) +
        '</td><td style="padding:4px 0;color:#57606a">' + esc_(r[2]) + '</td></tr>';
    }).join('') + '</table><p style="font-size:14px">' + (bad ? 'Fix the ✗ lines, then run setup again.' : esc_(next)) +
    (warn && !bad ? ' The ! lines are optional or will fill in over time.' : '') + '</p>' +
    '<p style="font-size:12px;color:#57606a">firstlight ' + esc_(version_()) + '</p></div>';
  mail_('firstlight: ' + title, text, html);
}

/* ---------------- the 15-minute check ---------------- */

/**
 * Every zip directly in the export folder is read once per Drive version, and its contents
 * fingerprinted (row counts and the newest write time of the main tables). The export used is
 * the one with the newest data. When that export's fingerprint is the one already briefed on,
 * nothing is sent: an old file that Drive marked as modified is not a new export.
 */
function checkForExport(force) {
  force = force === true;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;            // a previous run is still going
  var props = PropertiesService.getScriptProperties();
  try {
    countCheck_(props);
    var found = findExports_(props), best = found.best;
    if (!best) { noExport_(props, found); return; }
    var key = best.key, fp = best.info.fp;
    if (!props.getProperty('lastFingerprint') && props.getProperty('lastExportKey') === key) props.setProperty('lastFingerprint', fp);   // upgrading from 1.1: already briefed
    if (!force && props.getProperty('lastFingerprint') === fp) { tidyExports_(found); noExport_(props, found); return; }

    var briefing, weekly = null, r, log = [];
    try {
      r = found.readers[key] || readerFor_(best.file);
      var tags = readTags_(); log = readLog_();
      briefing = buildBriefing(r.reader, tags, {
        exportTimeMs: best.file.getLastUpdated().getTime(), webAppUrl: webAppUrl_(), version: version_(), log: log,
        extraNotes: r.sizeMB > cfg_().sizeWarningMB ? ['The export is ' + r.sizeMB.toFixed(0) + ' MB and growing; Google may refuse it near 50 MB. See Troubleshooting in the setup guide.'] : []
      });
      if (briefing.offsetSec != null) props.setProperty('lastOffsetSec', String(briefing.offsetSec));
      var wd = cfg_().weeklySummaryDay, localToday = localToday_(props);
      if (wd && dowOfIso_(localToday) === wd && (force || props.getProperty('lastWeeklyDay') !== localToday))
        weekly = buildWeekly(r.reader, tags, { version: version_(), log: log, webAppUrl: webAppUrl_(), health: health_(props, found, r, log) });
    } catch (err) {
      mail_('firstlight: briefing failed', 'The briefing could not be built from the export "' + best.file.getName() +
        '".\n\nError: ' + (err && err.stack || err) + '\n\nNo verdict was guessed.');
      props.setProperty('lastFingerprint', fp); props.setProperty('lastExportKey', key);
      return;
    }
    var today = localToday_(props), send = true;
    if (briefing.kind === 'no-verdict' && !force && props.getProperty('lastNoVerdictDay') === today) send = false;   // one such note a day
    if (briefing.kind === 'briefing' && briefing.quiet && cfg_().calmMode && !force) send = false;
    if (send) mail_(briefing.subject, briefing.text, briefing.html);
    props.setProperty('lastFingerprint', fp);
    props.setProperty('lastExportKey', key);
    props.setProperty('lastExportDay', today);
    if (briefing.kind === 'no-verdict') props.setProperty('lastNoVerdictDay', today);
    if (briefing.verdict) props.setProperty('lastBriefingDay', briefing.day);
    appendLog_(briefing, best, r, send);
    if (weekly) { mail_(weekly.subject, weekly.text, weekly.html); props.setProperty('lastWeeklyDay', today); }
    tidyExports_(found);
  } catch (err) {
    // Anything unexpected (Drive, quota, a missing Config.gs): say so once a day rather than fail silently.
    var day = new Date().toISOString().slice(0, 10);
    if (props.getProperty('lastErrorDay') !== day) {
      props.setProperty('lastErrorDay', day);
      try { mail_('firstlight: something went wrong', 'firstlight could not check for a new export.\n\nError: ' + (err && err.stack || err) +
        '\n\nIt will keep trying every ' + (typeof HB_CONFIG !== 'undefined' ? HB_CONFIG.checkEveryMinutes : 15) + ' minutes; this email is sent at most once a day.'); } catch (e2) {}
    }
    if (force) throw err;
  } finally {
    lock.releaseLock();
  }
}

/** Reads each new Drive version of each zip once; returns all of them and the one with the newest data. */
function findExports_(props) {
  var seen = {};
  try { seen = JSON.parse(props.getProperty('exportsSeen') || '{}'); } catch (e) { seen = {}; }
  var files = exportFiles_(), list = [], readers = {};
  files.forEach(function (f) {
    var key = f.getId() + '@' + f.getLastUpdated().getTime();
    if (!seen[key]) {
      try {
        var r = readerFor_(f), fr = exportFreshness(r.reader);
        seen[key] = { fp: fr.fingerprint, newest: fr.newestMs, mb: Math.round(r.sizeMB * 10) / 10, t: f.getLastUpdated().getTime() };
        readers[key] = r;
      } catch (err) { seen[key] = { bad: String(err && err.message || err), t: f.getLastUpdated().getTime() }; }
    }
    if (!seen[key].bad) list.push({ file: f, key: key, info: seen[key] });
  });
  var keys = Object.keys(seen).sort(function (a, b) { return seen[b].t - seen[a].t; });
  keys.slice(30).forEach(function (k) { delete seen[k]; });
  props.setProperty('exportsSeen', JSON.stringify(seen));
  list.sort(function (a, b) { return (b.info.newest || 0) - (a.info.newest || 0) || b.info.t - a.info.t; });
  var bestReader = list.length ? readers[list[0].key] : null;
  return { best: list[0] || null, list: list, readers: list.length && bestReader ? (function () { var o = {}; o[list[0].key] = bestReader; return o; })() : {}, files: files };
}

function exportFiles_() {
  var it = getFolder_().getFiles(), out = [];
  while (it.hasNext()) { var f = it.next(); if (/\.zip$/i.test(f.getName())) out.push(f); }
  return out;
}

function readerFor_(file) {
  var zip = file.getBlob();
  zip.setContentType('application/zip');
  var parts = Utilities.unzip(zip);
  var db = null;
  for (var i = 0; i < parts.length; i++) if (/\.db$/i.test(parts[i].getName())) db = parts[i];
  if (!db) throw new Error('No .db file inside the export.');
  // One character per byte: about a tenth of the memory of getBytes().
  var raw = db.getDataAsString('ISO-8859-1');
  return { reader: new SqliteReader(raw), sizeMB: raw.length / 1048576 };
}

function latestExport_() {
  var props = PropertiesService.getScriptProperties();
  try { var f = findExports_(props); if (f.best) return f.best.file; } catch (e) {}
  var files = exportFiles_(), best = null;
  files.forEach(function (x) { if (!best || x.getLastUpdated().getTime() > best.getLastUpdated().getTime()) best = x; });
  return best;
}

/** With keepExportFiles set, moves older confirmed exports to Drive's trash. Never the newest data, never deletes. */
function tidyExports_(found) {
  var keep = cfg_().keepExportFiles;
  if (!keep || keep < 1 || found.list.length <= keep) return;
  // The file Drive changed last may be the one Health Connect is writing to: keep it too.
  var lastTouched = found.list.reduce(function (m, x) { return !m || x.info.t > m.info.t ? x : m; }, null);
  found.list.slice(Math.max(keep, 1)).forEach(function (x) {
    if (x === lastTouched) return;
    try { x.file.setTrashed(true); } catch (e) {}
  });
}

/** The local date, from the time zone of the latest night briefed on. */
function localToday_(props) {
  var off = Number(props.getProperty('lastOffsetSec') || 0);
  return new Date(Date.now() + off * 1000).toISOString().slice(0, 10);
}

/** Counts the days firstlight ran, for the weekly summary's heartbeat line. */
function countCheck_(props) {
  var days = {};
  try { days = JSON.parse(props.getProperty('checkDays') || '{}'); } catch (e) { days = {}; }
  var today = localToday_(props);
  days[today] = (days[today] || 0) + 1;
  Object.keys(days).sort().slice(0, -14).forEach(function (k) { delete days[k]; });
  props.setProperty('checkDays', JSON.stringify(days));
}

function health_(props, found, r, log) {
  var days = {};
  try { days = JSON.parse(props.getProperty('checkDays') || '{}'); } catch (e) {}
  var today = localToday_(props), n = 0;
  for (var k = 0; k < 7; k++) if (days[shiftDate_(today, -k)]) n++;
  var sizes = log.filter(function (x) { return x.exportMB && x.exportMs; }), growth = null;
  if (sizes.length >= 2) {
    var a = sizes[0], b = sizes[sizes.length - 1], dd = (b.exportMs - a.exportMs) / 86400000;
    if (dd >= 3) growth = (b.exportMB - a.exportMB) / dd;
  }
  var mb = 0; found.list.forEach(function (x) { mb += x.file.getSize ? x.file.getSize() / 1048576 : 0; });
  return { checkDays: n, sizeMB: r.sizeMB, growthMBPerDay: growth, files: found.list.length, filesMB: mb || null };
}

/* ---------------- the Nights log ---------------- */

var LOG_HEAD = ['Logged at (UTC)', 'Kind', 'Night of', 'Verdict', 'Rule', 'Sleeping HR', 'Normal', 'Asleep (h)', 'Debt (h)',
  'HR coverage (%)', 'Emailed', 'Export file', 'Export time (UTC)', 'Newest data (UTC)', 'Data age (h)', 'Export (MB)', 'Version'];

function logSheet_() {
  var ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('tagsSheetId'));
  var sh = ss.getSheetByName('Nights');
  if (!sh) {
    sh = ss.insertSheet('Nights');
    sh.getRange(1, 1, 1000, LOG_HEAD.length).setNumberFormat('@');   // plain text: dates stay as written
    sh.getRange(1, 1, 1, LOG_HEAD.length).setValues([LOG_HEAD]);
    sh.setFrozenRows(1);
  }
  return sh;
}

/** One row per email (or skipped email): what was decided and how fresh the export was. The verdict never reads this back. */
function appendLog_(b, best, r, sent) {
  try {
    var exportMs = best.file.getLastUpdated().getTime(), iso = function (ms) { return ms == null ? '' : new Date(ms).toISOString().replace('.000Z', 'Z'); };
    var round = function (x, n) { return x == null ? '' : Math.round(x * n) / n; };
    logSheet_().appendRow([new Date().toISOString(), b.kind === 'no-verdict' ? 'no-verdict (' + b.noVerdict + ')' : b.kind, b.verdict ? b.day : '', b.verdict || '', b.rule || '',
      round(b.hr, 10), round(b.normal, 10), round(b.asleep, 100), round(b.debt, 100), b.coverage == null ? '' : Math.round(100 * b.coverage),
      sent ? 'yes' : 'no', best.file.getName(), iso(exportMs), iso(b.newestMs), b.newestMs == null ? '' : round(Math.max(0, exportMs - b.newestMs) / 3600000, 10),
      round(r.sizeMB, 10), version_()]);
  } catch (e) { /* the log must never stop the email */ }
}

/** The last 120 log rows, oldest first, as plain objects for the engine. */
function readLog_() {
  try {
    var sh = logSheet_(), n = sh.getLastRow();
    if (n < 2) return [];
    var from = Math.max(2, n - 119);
    return sh.getRange(from, 1, n - from + 1, LOG_HEAD.length).getValues().map(function (x) {
      var exp = x[12] ? new Date(x[12]).getTime() : null;
      return { kind: String(x[1]).split(' ')[0], night: x[2] instanceof Date ? x[2].toISOString().slice(0, 10) : String(x[2]), verdict: String(x[3]),
        file: String(x[11]), exportMs: isNaN(exp) ? null : exp, ageH: x[14] === '' ? null : Number(x[14]), exportMB: x[15] === '' ? null : Number(x[15]) };
    });
  } catch (e) { return []; }
}

var PHONE_STEPS_ = 'On the phone:\n' +
  '1. Open Settings and search for Health Connect. Under Export and import (Backup and restore on some phones), check that Scheduled export is on, set to Daily, and saving to your export folder.\n' +
  '2. Settings > Apps > Drive > Battery: set it to Unrestricted, so the upload is not held back.\n' +
  '3. If the export still does not come, restart the phone; that has started a stalled export before.';

/**
 * No new export yet. Before the reminder hour, one short note that firstlight is running and
 * waiting (a quiet inbox otherwise looks the same as a broken script); at the reminder hour,
 * one reminder with what to check on the phone. Each is logged as a row in the Nights sheet.
 * On the weekly day the summary is sent at the reminder hour from the newest export.
 */
function noExport_(props, found) {
  var off = props.getProperty('lastOffsetSec');
  var lastExport = props.getProperty('lastExportDay') || props.getProperty('lastBriefingDay');   // a real export, even one without last night
  if (off == null || !lastExport) return;       // nothing sent yet: no baseline to compare
  off = Number(off);
  var C = cfg_(), local = new Date(Date.now() + off * 1000);
  var today = Utilities.formatDate(local, 'UTC', 'yyyy-MM-dd'), minNow = local.getUTCHours() * 60 + local.getUTCMinutes();
  var alertMin = C.noExportAlertLocalHour * 60;
  if (minNow >= alertMin) maybeWeeklyWithoutExport_(props, found, today);
  if (lastExport >= today) return;
  var lastMs = Number(String(props.getProperty('lastExportKey') || '').split('@')[1]) || null;
  var lastText = lastMs ? 'The last one arrived ' + dayLabel(epochDay(lastMs, off)) + ' at ' + clock(minutesOfDay(lastMs, off)) + '.' : '';
  var log = readLog_();
  if (minNow >= alertMin) {
    if (props.getProperty('lastNoExportAlert') === today) return;
    mail_('firstlight: no export today', 'No new Health Connect export has reached Drive today. ' + lastText +
      ' (A file that Drive marks as changed but that holds no new data does not count.)\n\n' + PHONE_STEPS_ +
      '\n\nfirstlight keeps checking every ' + C.checkEveryMinutes + ' minutes and sends the briefing when the export arrives.');
    props.setProperty('lastNoExportAlert', today);
    appendStatusLog_('no-export', today);
    return;
  }
  if (!C.waitingNoteHours || props.getProperty('lastWaitingNote') === today) return;
  var usual = usualExportMinute(log, off, isoToDay(today));
  var at = usual != null ? usual + C.waitingNoteHours * 60 : (C.waitingNoteLocalHour == null ? 12 : C.waitingNoteLocalHour) * 60;
  if (minNow < at) return;
  mail_('firstlight: waiting for today\'s export', 'Today\'s Health Connect export hasn\'t reached Drive yet' +
    (usual != null ? ' (it usually arrives around ' + clock(usual) + ')' : '') + '. ' + lastText + '\n\n' +
    'firstlight is running: it checked at ' + clock(minNow) + ' and checks every ' + C.checkEveryMinutes + ' minutes. Your briefing follows within ' +
    C.checkEveryMinutes + ' minutes of the export arriving. If nothing has come by ' + clock(alertMin) + ', you will get a reminder with what to check on the phone.');
  props.setProperty('lastWaitingNote', today);
  appendStatusLog_('waiting', today);
}

/** The weekly summary on its day even when no new export came, built from the newest export. */
function maybeWeeklyWithoutExport_(props, found, today) {
  var wd = cfg_().weeklySummaryDay;
  if (!wd || dowOfIso_(today) !== wd || props.getProperty('lastWeeklyDay') === today || !found || !found.best) return;
  var r = found.readers[found.best.key] || readerFor_(found.best.file), log = readLog_();
  var weekly = buildWeekly(r.reader, readTags_(), { version: version_(), log: log, webAppUrl: webAppUrl_(), health: health_(props, found, r, log) });
  mail_(weekly.subject, weekly.text, weekly.html);
  props.setProperty('lastWeeklyDay', today);   // errors go to the 15-minute check's once-a-day email
}

/** One Nights-log row for a morning without a briefing, so the sheet shows firstlight ran. */
function appendStatusLog_(kind, today) {
  try {
    logSheet_().appendRow([new Date().toISOString(), kind, today, '', '', '', '', '', '', '', 'yes', '', '', '', '', '', version_()]);   // no export columns: none arrived
  } catch (e) { /* the log must never stop the email */ }
}

/**
 * The button address. Run from the editor, Apps Script reports the test address (/dev);
 * the deployed one (/exec) is saved the first time any button page opens through it.
 */
function webAppUrl_() {
  if (cfg_().webAppUrl) return cfg_().webAppUrl;
  var live = '';
  try { live = ScriptApp.getService().getUrl() || ''; } catch (e) {}
  if (/\/exec$/.test(live)) return live;
  return PropertiesService.getScriptProperties().getProperty('execUrl') || live;
}

/* ---------------- tags (buttons) ---------------- */

function doGet(e) {
  try { var u = ScriptApp.getService().getUrl() || ''; if (/\/exec$/.test(u)) PropertiesService.getScriptProperties().setProperty('execUrl', u); } catch (err) {}
  var p = (e && e.parameter) || {};
  if (p.report) {
    var f = latestExport_();
    if (!f) return page_('<p>No export found yet.</p>');
    var rep = buildReport(readerFor_(f).reader, readTags_(), { version: version_() });
    return HtmlService.createHtmlOutput(rep.html).setTitle('firstlight: ' + rep.subject).addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  var tag = String(p.tag || ''), date = String(p.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (tag && ALLOWED_TAGS.indexOf(tag) < 0)) return page_('<p>This link isn\'t valid.</p>');
  var script =
    '<script>' +
    'function pick(){var r=document.querySelector("input[name=d]:checked");if(!r)return "' + date + '";return r.value==="other"?document.getElementById("other").value:r.value;}' +
    'function busy(b){var x=document.querySelectorAll("button");for(var i=0;i<x.length;i++)x[i].disabled=b;}' +
    'function go(t){var d=pick();busy(true);document.getElementById("msg").textContent="Saving...";' +
    'google.script.run.withSuccessHandler(function(m){document.getElementById("msg").textContent=m;})' +
    '.withFailureHandler(function(err){document.getElementById("msg").textContent="Failed: "+err.message;busy(false);})' +
    '.logTag(t,d);}' +
    '</script>';
  if (!tag) {   // from a red flag's date: choose what caused it
    return page_('<h2>What was behind the night of ' + esc_(date) + '?</h2><p>' +
      ['Sick', 'Alcohol', 'Late meal', 'Stress', 'Travel'].map(function (t) { return '<button onclick="go(\'' + esc_(t) + '\')">' + esc_(t) + '</button>'; }).join(' ') +
      '</p><p style="font-size:14px;color:#57606a">Tagged nights are kept out of your normal.</p><p id="msg"></p>' + script);
  }
  var prev = shiftDate_(date, -1);
  return page_(
    '<h2>Log "' + esc_(tag) + '"</h2>' +
    '<p>For which night?</p>' +
    '<label><input type="radio" name="d" value="' + date + '" checked> Last night (morning of ' + date + ')</label><br>' +
    '<label><input type="radio" name="d" value="' + prev + '"> The night before (morning of ' + prev + ')</label><br>' +
    '<label><input type="radio" name="d" value="other"> Other: <input type="date" id="other" value="' + date + '"></label>' +
    '<p><button onclick="go(\'' + esc_(tag) + '\')">Confirm</button> ' +
    '<button onclick="go(\'Undo:' + esc_(tag) + '\')">Remove this tag</button></p>' +
    '<p id="msg"></p>' + script);
}

/** Called by the Confirm / Remove buttons. Appends one row; never edits old rows. */
function logTag(tag, date) {
  tag = String(tag); date = String(date);
  var base = tag.indexOf('Undo:') === 0 ? tag.slice(5) : tag;
  if (ALLOWED_TAGS.indexOf(base) < 0) throw new Error('Unknown tag');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Bad date');
  var sh = tagsSheet_();
  sh.appendRow([new Date().toISOString(), date, tag]);
  return (tag === base ? 'Logged "' + base + '" for the morning of ' : 'Removed "' + base + '" for the morning of ') + date + '. You can close this page.';
}

function readTags_() {
  var sh = tagsSheet_();
  var n = sh.getLastRow();
  if (n < 2) return [];
  var tz = sh.getParent().getSpreadsheetTimeZone();
  return sh.getRange(2, 1, n - 1, 3).getValues().map(function (r) {
    var d = r[1] instanceof Date ? Utilities.formatDate(r[1], tz, 'yyyy-MM-dd') : String(r[1]).trim();
    return { date: d, tag: String(r[2]).trim() };
  }).filter(function (t) { return /^\d{4}-\d{2}-\d{2}$/.test(t.date) && t.tag; });
}

/* ---------------- helpers ---------------- */

function mail_(subject, text, html) {
  var me = cfg_().recipient || Session.getEffectiveUser().getEmail();
  var opts = { name: 'firstlight' };
  if (html) opts.htmlBody = html;
  MailApp.sendEmail(me, subject, text, opts);
}

function findFolder_() {
  var it = DriveApp.getFoldersByName(cfg_().folderName);
  return it.hasNext() ? it.next() : null;
}

function getFolder_() {
  var id = PropertiesService.getScriptProperties().getProperty('folderId');
  return id ? DriveApp.getFolderById(id) : findFolder_();
}

function tagsSheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('tagsSheetId');
  if (!id) throw new Error('Run setup() first.');
  return SpreadsheetApp.openById(id).getSheetByName('Tags');
}

function fileExists_(id) { try { return !DriveApp.getFileById(id).isTrashed(); } catch (e) { return false; } }

function shiftDate_(iso, days) {
  var p = iso.split('-');
  var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]) + days * 86400000);
  return Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
}
function dowOfIso_(iso) { var p = iso.split('-'); return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay()]; }

function esc_(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

function page_(body) {
  return HtmlService.createHtmlOutput(
    '<div style="font-family:Arial,sans-serif;font-size:17px;max-width:480px;margin:20px auto;line-height:1.6">' + body +
    '<style>button{font-size:17px;padding:8px 16px;margin:6px 6px 0 0}input[type=radio]{transform:scale(1.3);margin-right:8px}</style></div>')
    .setTitle('firstlight')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
