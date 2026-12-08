/**
 * Google Apps Script glue.
 *
 *   setup()           run once by hand: creates the tags sheet and the 15-minute timer.
 *   checkForExport()  runs every 15 minutes: when a new export is in Drive, sends the email.
 *   doGet()           the page behind the email buttons (shows a Confirm button; logs nothing on its own).
 *   logTag()          called by that page's Confirm button.
 *
 * The briefing itself comes from Engine.js and is deterministic. This file only moves
 * files, stores a few markers, and sends mail.
 */

var CONFIG = HB_CONFIG;

var ALLOWED_TAGS = ['Good', 'OK', 'Rough', 'Sick', 'Alcohol', 'Late meal', 'Stress', 'Travel'];

/* ---------------- setup ---------------- */

function setup() {
  var props = PropertiesService.getScriptProperties();
  var folder = findFolder_();
  if (!folder) throw new Error('No Drive folder named "' + CONFIG.folderName + '" found.');
  props.setProperty('folderId', folder.getId());

  var sheetId = props.getProperty('tagsSheetId');
  if (!sheetId || !fileExists_(sheetId)) {
    var ss = SpreadsheetApp.create(CONFIG.tagsSheetName);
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
  ScriptApp.newTrigger('checkForExport').timeBased().everyMinutes(CONFIG.checkEveryMinutes).create();
  Logger.log('Setup done. Folder %s, tags sheet %s. Checking every %s minutes.',
    folder.getId(), props.getProperty('tagsSheetId'), CONFIG.checkEveryMinutes);
}

/** Send today's briefing now, even if it was already sent. For testing. */
function sendNow() { checkForExport(true); }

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

    var briefing;
    try {
      briefing = briefingFor_(file);
    } catch (err) {
      mail_('Health: briefing failed', 'The briefing could not be built from the export "' + file.getName() +
        '".\n\nError: ' + (err && err.stack || err) + '\n\nNo verdict was guessed.');
      props.setProperty('lastExportKey', key);
      return;
    }
    mail_(briefing.subject, briefing.text, briefing.html);
    props.setProperty('lastExportKey', key);
    props.setProperty('lastBriefingDay', briefing.day);
    if (briefing.offsetSec != null) props.setProperty('lastOffsetSec', String(briefing.offsetSec));
  } finally {
    lock.releaseLock();
  }
}

function briefingFor_(file) {
  var zip = file.getBlob();
  zip.setContentType('application/zip');
  var parts = Utilities.unzip(zip);
  var db = null;
  for (var i = 0; i < parts.length; i++) if (/\.db$/i.test(parts[i].getName())) db = parts[i];
  if (!db) throw new Error('No .db file inside the export.');
  // One character per byte: about a tenth of the memory of getBytes().
  var raw = db.getDataAsString('ISO-8859-1');
  var sizeMB = raw.length / 1048576;
  var reader = new SqliteReader(raw);
  var tags = readTags_();
  var b = buildBriefing(reader, tags, {
    exportTimeMs: file.getLastUpdated().getTime(),
    webAppUrl: ScriptApp.getService().getUrl() || ''
  });
  if (sizeMB > CONFIG.sizeWarningMB) {
    var warn = '\n\nNote: the export is ' + sizeMB.toFixed(0) + ' MB and growing. Above about 50 MB Google may refuse it. ' +
      'Ask Claude about trimming old data in Health Connect.';
    b.text += warn; b.html += '<p style="color:#9a6700">' + warn.trim() + '</p>';
  }
  return b;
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
  if (local.getUTCHours() < CONFIG.noExportAlertLocalHour) return;
  if (lastDay >= today || props.getProperty('lastNoExportAlert') === today) return;
  mail_('Health: no export today', 'No new Health Connect export has arrived in Drive today.\n\n' +
    'Check on the phone: Health Connect > Export and import > Scheduled export.');
  props.setProperty('lastNoExportAlert', today);
}

/* ---------------- tags (buttons) ---------------- */

function doGet(e) {
  var p = (e && e.parameter) || {};
  var tag = String(p.tag || ''), date = String(p.date || '');
  if (ALLOWED_TAGS.indexOf(tag) < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return page_('<p>This link isn\'t valid.</p>');
  }
  var prev = shiftDate_(date, -1);
  var body =
    '<h2>Log "' + esc_(tag) + '"</h2>' +
    '<p>For which night?</p>' +
    '<label><input type="radio" name="d" value="' + date + '" checked> Last night (morning of ' + date + ')</label><br>' +
    '<label><input type="radio" name="d" value="' + prev + '"> The night before (morning of ' + prev + ')</label><br>' +
    '<label><input type="radio" name="d" value="other"> Other: <input type="date" id="other" value="' + date + '"></label>' +
    '<p><button id="ok" onclick="go(\'' + esc_(tag) + '\')">Confirm</button> ' +
    '<button id="undo" onclick="go(\'Undo:' + esc_(tag) + '\')">Remove this tag</button></p>' +
    '<p id="msg"></p>' +
    '<script>' +
    'function pick(){var r=document.querySelector("input[name=d]:checked").value;return r==="other"?document.getElementById("other").value:r;}' +
    'function go(t){var d=pick();document.getElementById("ok").disabled=true;document.getElementById("undo").disabled=true;' +
    'document.getElementById("msg").textContent="Saving...";' +
    'google.script.run.withSuccessHandler(function(m){document.getElementById("msg").textContent=m;})' +
    '.withFailureHandler(function(err){document.getElementById("msg").textContent="Failed: "+err.message;document.getElementById("ok").disabled=false;document.getElementById("undo").disabled=false;})' +
    '.logTag(t,d);}' +
    '</script>';
  return page_(body);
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
  var me = CONFIG.recipient || Session.getEffectiveUser().getEmail();
  var opts = { name: 'firstlight' };
  if (html) opts.htmlBody = html;
  MailApp.sendEmail(me, subject, text, opts);
}

function findFolder_() {
  var it = DriveApp.getFoldersByName(CONFIG.folderName);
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

function esc_(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

function page_(body) {
  return HtmlService.createHtmlOutput(
    '<div style="font-family:Arial,sans-serif;font-size:17px;max-width:480px;margin:20px auto;line-height:1.6">' + body +
    '<style>button{font-size:17px;padding:8px 16px;margin:6px 6px 0 0}input[type=radio]{transform:scale(1.3);margin-right:8px}</style></div>')
    .setTitle('firstlight')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
