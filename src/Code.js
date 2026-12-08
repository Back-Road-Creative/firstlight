/**
 * Google Apps Script glue.
 *
 *   setup()           run once by hand: creates the tags sheet and the timer, then emails a
 *                     setup check and your first briefing.
 *   checkForExport()  runs every 15 minutes: when a new export is in Drive, sends the email
 *                     (plus the weekly summary on the chosen day).
 *   doGet()           the page behind the email buttons (shows a Confirm button; logs nothing on its own).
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

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'checkForExport') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkForExport').timeBased().everyMinutes(C.checkEveryMinutes).create();
  Logger.log('Setup done. Folder %s, tags sheet %s. Checking every %s minutes.', folder.getId(), props.getProperty('tagsSheetId'), C.checkEveryMinutes);

  sendSetupCheck_(folder);
  checkForExport(true);
}

/** Send today's briefing now, even if it was already sent. For testing. */
function sendNow() { checkForExport(true); }

/** One email listing what setup found, so a problem shows on day one, not as a missing email later. */
function sendSetupCheck_(folder) {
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
  var text = title + '\n\n' + rows.map(function (r) { return mark[r[1]] + ' ' + r[0] + ': ' + r[2]; }).join('\n') +
    '\n\n' + (bad ? 'Fix the ✗ lines, then run setup again.' : 'Your first briefing follows in a separate email.') + '\n';
  var html = '<div style="font-family:Arial,sans-serif;max-width:560px;color:#1f2328"><h2 style="margin:0 0 10px">firstlight: ' + esc_(title) + '</h2>' +
    '<table style="font-size:14px;border-collapse:collapse">' + rows.map(function (r) {
      return '<tr><td style="padding:4px 8px 4px 0;color:' + col[r[1]] + ';font-weight:bold">' + mark[r[1]] + '</td><td style="padding:4px 12px 4px 0;white-space:nowrap">' + esc_(r[0]) +
        '</td><td style="padding:4px 0;color:#57606a">' + esc_(r[2]) + '</td></tr>';
    }).join('') + '</table><p style="font-size:14px">' + (bad ? 'Fix the ✗ lines, then run setup again.' : 'Your first briefing follows in a separate email.') +
    (warn && !bad ? ' The ! lines are optional or will fill in over time.' : '') + '</p>' +
    '<p style="font-size:12px;color:#57606a">firstlight ' + esc_(version_()) + '</p></div>';
  mail_('firstlight: ' + title, text, html);
}

/* ---------------- the 15-minute check ---------------- */

function checkForExport(force) {
  force = force === true;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;            // a previous run is still going
  var props = PropertiesService.getScriptProperties();
  try {
    var file = latestExport_();
    if (!file) { maybeAlertNoExport_(props); return; }
    var key = file.getId() + '@' + file.getLastUpdated().getTime();
    if (!force && props.getProperty('lastExportKey') === key) { maybeAlertNoExport_(props); return; }

    var briefing, weekly = null;
    try {
      var r = readerFor_(file), tags = readTags_();
      briefing = buildBriefing(r.reader, tags, {
        exportTimeMs: file.getLastUpdated().getTime(), webAppUrl: webAppUrl_(), version: version_(),
        extraNotes: r.sizeMB > cfg_().sizeWarningMB ? ['The export is ' + r.sizeMB.toFixed(0) + ' MB and growing; Google may refuse it near 50 MB. See Troubleshooting in the setup guide.'] : []
      });
      var wd = cfg_().weeklySummaryDay;
      if (wd && briefing.verdict && dowOfIso_(briefing.day) === wd && (force || props.getProperty('lastWeeklyDay') !== briefing.day))
        weekly = buildWeekly(r.reader, tags, { version: version_() });
    } catch (err) {
      mail_('firstlight: briefing failed', 'The briefing could not be built from the export "' + file.getName() +
        '".\n\nError: ' + (err && err.stack || err) + '\n\nNo verdict was guessed.');
      props.setProperty('lastExportKey', key);
      return;
    }
    mail_(briefing.subject, briefing.text, briefing.html);
    props.setProperty('lastExportKey', key);
    props.setProperty('lastBriefingDay', briefing.day);
    if (briefing.offsetSec != null) props.setProperty('lastOffsetSec', String(briefing.offsetSec));
    if (weekly) { mail_(weekly.subject, weekly.text, weekly.html); props.setProperty('lastWeeklyDay', briefing.day); }
  } catch (err) {
    // Anything unexpected (Drive, quota, a missing Config.gs): say so once a day rather than fail silently.
    var today = new Date().toISOString().slice(0, 10);
    if (props.getProperty('lastErrorDay') !== today) {
      props.setProperty('lastErrorDay', today);
      try { mail_('firstlight: something went wrong', 'firstlight could not check for a new export.\n\nError: ' + (err && err.stack || err) +
        '\n\nIt will keep trying every ' + (typeof HB_CONFIG !== 'undefined' ? HB_CONFIG.checkEveryMinutes : 15) + ' minutes; this email is sent at most once a day.'); } catch (e2) {}
    }
    if (force) throw err;
  } finally {
    lock.releaseLock();
  }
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
  var folder = getFolder_();
  var files = folder.getFiles(), best = null;
  while (files.hasNext()) {
    var f = files.next();
    if (!/\.zip$/i.test(f.getName())) continue;
    if (!best || f.getLastUpdated().getTime() > best.getLastUpdated().getTime()) best = f;
  }
  return best;
}

/** Once a day, if no new export has produced a briefing by mid-afternoon local time. */
function maybeAlertNoExport_(props) {
  var off = props.getProperty('lastOffsetSec');
  var lastDay = props.getProperty('lastBriefingDay');
  if (off == null || !lastDay) return;          // nothing sent yet: no baseline to compare
  var local = new Date(Date.now() + Number(off) * 1000);
  var today = Utilities.formatDate(local, 'UTC', 'yyyy-MM-dd');
  if (local.getUTCHours() < cfg_().noExportAlertLocalHour) return;
  if (lastDay >= today || props.getProperty('lastNoExportAlert') === today) return;
  mail_('firstlight: no export today', 'No new Health Connect export has arrived in Drive today.\n\n' +
    'Check on the phone: Health Connect > Export and import > Scheduled export.');
  props.setProperty('lastNoExportAlert', today);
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
