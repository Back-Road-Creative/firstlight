/**
 * Email layout. renderEmail(view) -> { subject, text, html }.
 *
 * Engine.js decides what to say and passes a plain "view" object; this file only lays it
 * out. HTML uses tables and inline styles, no images and no web fonts, so it shows the
 * same in Gmail on a phone without loading anything. The plain-text version follows the
 * same order.
 */

var FL_VERDICT_COLOR = { GO: '#1a7f37', EASY: '#9a6700', REST: '#c62828' };
var FL_LEVEL_COLOR = { ok: '#1a7f37', warn: '#bf8700', bad: '#cf222e', none: '#8c959f' };
var FL_FONT = '-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif';
var FL_GREY = '#57606a';

function renderEmail(v) {
  if (v.kind === 'daily') return renderDaily_(v);
  if (v.kind === 'weekly') return renderWeekly_(v);
  if (v.kind === 'report') return renderReport_(v);
  return renderSimple_(v);
}

/* ---------- shared pieces ---------- */

function flEsc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function flTagUrl(base, tag, iso) { return base + '?' + (tag ? 'tag=' + encodeURIComponent(tag) + '&' : '') + 'date=' + iso; }
function flIso(d) { var t = new Date(d * 86400000); return t.getUTCFullYear() + '-' + (t.getUTCMonth() < 9 ? '0' : '') + (t.getUTCMonth() + 1) + '-' + (t.getUTCDate() < 10 ? '0' : '') + t.getUTCDate(); }
function flShort(d) { var t = new Date(d * 86400000); return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][t.getUTCMonth()] + ' ' + t.getUTCDate(); }
function flPad(s, n) { s = String(s); while (s.length < n) s += ' '; return s; }
function flLpad(s, n) { s = String(s); while (s.length < n) s = ' ' + s; return s; }

function flWrap(preheader, rows) {
  return '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="margin:0;padding:0;background:#f6f8fa">' +
    '<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">' + flEsc(preheader) +
    new Array(40).join('&#8199;&#65279;') + '</div>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f6f8fa"><tr><td align="center" style="padding:12px 6px">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border:1px solid #d0d7de;border-radius:10px;font-family:' + FL_FONT + ';color:#1f2328">' +
    rows.join('') + '</table></td></tr></table></body></html>';
}
function flRow(inner, pad) { return '<tr><td style="padding:' + (pad || '6px 20px') + '">' + inner + '</td></tr>'; }
function flCaps(t) { return '<div style="font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:' + FL_GREY + ';margin:0 0 6px">' + flEsc(t) + '</div>'; }
function flBand(color, big, small, right) {
  return '<tr><td style="background:' + color + ';color:#ffffff;padding:16px 20px;border-radius:9px 9px 0 0">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' +
    '<td style="font-size:30px;font-weight:800;letter-spacing:1px;color:#ffffff;line-height:1.1">' + flEsc(big) + '</td>' +
    '<td align="right" valign="top" style="font-size:13px;color:#ffffff;white-space:nowrap">' + flEsc(right) + '</td></tr>' +
    (small ? '<tr><td colspan="2" style="font-size:17px;color:#ffffff;padding-top:4px">' + flEsc(small) + '</td></tr>' : '') +
    '</table></td></tr>';
}
function flDot(level) { return '<span style="display:inline-block;width:9px;height:9px;border-radius:5px;background:' + FL_LEVEL_COLOR[level] + ';margin-right:5px"></span>'; }
function flKeyValue(rows, size) {
  return '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="font-size:' + (size || 13) + 'px;color:' + FL_GREY + ';width:100%">' +
    rows.map(function (r) { return '<tr><td style="padding:2px 12px 2px 0;white-space:nowrap;vertical-align:top">' + flEsc(r[0]) + '</td><td style="padding:2px 0;color:#1f2328">' + flEsc(r[1]) + '</td></tr>'; }).join('') + '</table>';
}
function flFooter(lines, version) {
  return flRow('<div style="border-top:1px solid #d0d7de;padding-top:10px;font-size:12px;color:' + FL_GREY + ';line-height:1.5">' +
    lines.map(flEsc).join('<br>') + (version ? '<br>firstlight ' + flEsc(version) : '') + '</div>', '10px 20px 16px');
}
function flPill(href, label, color) {
  return '<a href="' + flEsc(href) + '" style="display:inline-block;margin:3px 6px 3px 0;padding:6px 12px;border:1px solid ' + (color || '#d0d7de') +
    ';border-radius:14px;color:#1f2328;text-decoration:none;font-size:13px;white-space:nowrap">' + flEsc(label) + '</a>';
}

/* ---------- the morning email ---------- */

function renderDaily_(v) {
  var H = [], T = [];
  H.push(flBand(FL_VERDICT_COLOR[v.verdict], v.verdict, v.headline, v.dateLabel));
  H.push(flRow('<div style="font-size:15px;line-height:1.4">' + flEsc(v.action) + '</div>', '14px 20px 4px'));
  T.push(v.verdict + ' · ' + v.headline + ' · ' + v.dateLabel);
  T.push(v.action, '');
  if (v.alerts && v.alerts.length) {
    H.push(flRow(v.alerts.map(function (a) { return '<div style="border-left:4px solid #bf8700;background:#fff8c5;padding:8px 12px;margin:4px 0;font-size:14px;color:#1f2328">' + flEsc(a) + '</div>'; }).join(''), '6px 20px 2px'));
    v.alerts.forEach(function (a) { T.push('!! ' + a); });
    T.push('');
  }

  // tiles
  var tiles = v.tiles.map(function (t) {
    return '<td width="33%" valign="top" style="background:#f6f8fa;border-radius:8px;padding:10px 10px 9px">' +
      '<div style="font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:' + FL_GREY + '">' + flEsc(t.label) + '</div>' +
      '<div style="font-size:26px;font-weight:800;line-height:1.25;color:#1f2328">' + flEsc(t.value) + '<span style="font-size:13px;font-weight:normal;color:' + FL_GREY + '"> ' + flEsc(t.unit) + '</span></div>' +
      '<div style="font-size:14px;color:#1f2328;white-space:nowrap">' + flDot(t.level) + flEsc(t.status) + '</div>' +
      '<div style="font-size:12px;color:' + FL_GREY + ';padding-top:2px">' + flEsc(t.ref) + '</div></td>';
  });
  H.push(flRow('<table role="presentation" width="100%" cellpadding="0" cellspacing="6" border="0" style="border-collapse:separate"><tr>' + tiles.join('') + '</tr></table>', '8px 14px'));
  v.tiles.forEach(function (t) { T.push('  ' + flPad(t.label, 14) + flPad(t.value + ' ' + t.unit, 9) + flPad(t.status, 13) + t.ref); });
  T.push('');

  // last 7 nights
  if (v.week.length > 1) {
    var cell = 'text-align:center;padding:2px 1px;font-size:12px;';
    var head = '<td></td>', hrs = '<td style="font-size:12px;color:' + FL_GREY + ';padding-right:6px">Heart</td>',
      bars = '<td style="font-size:12px;color:' + FL_GREY + ';padding-right:6px;vertical-align:bottom">Sleep</td>', hours = '<td></td>';
    v.week.forEach(function (n) {
      var b = n.today ? 'font-weight:bold;color:#1f2328;' : 'color:' + FL_GREY + ';';
      head += '<td style="' + cell + b + '">' + flEsc(n.dow) + '</td>';
      hrs += '<td style="' + cell + 'font-weight:' + (n.today ? 'bold' : 'normal') + ';color:' + (n.hrLevel === 'none' ? FL_GREY : FL_LEVEL_COLOR[n.hrLevel] === FL_LEVEL_COLOR.ok ? '#1f2328' : FL_LEVEL_COLOR[n.hrLevel]) + '">' + (n.hr == null ? '-' : n.hr) + '</td>';
      var h = Math.max(3, Math.round(Math.min(n.asleep, 10) / 10 * 40));
      bars += '<td style="' + cell + 'height:42px;vertical-align:bottom"><div style="height:' + h + 'px;width:20px;margin:0 auto;border-radius:3px 3px 0 0;background:' + FL_LEVEL_COLOR[n.sleepLevel] + '"></div></td>';
      hours += '<td style="' + cell + b + '">' + n.asleep.toFixed(1) + '</td>';
    });
    var tagged = v.week.some(function (n) { return n.tags.length; });
    var tagsRow = tagged ? '<tr><td></td>' + v.week.map(function (n) { return '<td style="' + cell + 'color:' + FL_GREY + ';font-size:10px">' + flEsc(n.tags.map(function (t) { return t.charAt(0); }).join('')) + '</td>'; }).join('') + '</tr>' : '';
    H.push(flRow(flCaps('Last ' + v.week.length + ' nights') + '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">' +
      '<tr>' + head + '</tr><tr>' + hrs + '</tr><tr>' + bars + '</tr><tr>' + hours + '</tr>' + tagsRow + '</table>' +
      '<div style="font-size:11px;color:' + FL_GREY + ';padding-top:4px">Heart in bpm, red when high. Sleep in hours: green ' + 'enough, amber a bit short, red short.' + (tagged ? ' Letters are your tags.' : '') + '</div>', '10px 20px 4px'));
    T.push('Last ' + v.week.length + ' nights  ' + v.week.map(function (n) { return flLpad(n.dow, 5); }).join(''));
    T.push('  Heart        ' + v.week.map(function (n) { return flLpad(n.hr == null ? '-' : n.hr, 5); }).join(''));
    T.push('  Sleep (h)    ' + v.week.map(function (n) { return flLpad(n.asleep.toFixed(1), 5); }).join(''));
  }
  if (v.tonight) {
    H.push(flRow('<div style="font-size:15px">Tonight: asleep by <b>' + flEsc(v.tonight) + '</b></div>', '10px 20px 4px'));
    T.push('Tonight: asleep by ' + v.tonight);
  }
  T.push('');

  // red flags
  if (v.flags.length) {
    var fh = v.flags.map(function (f) {
      var dates = '';
      if (f.days.length) dates = '<div style="padding-top:4px">' + f.days.map(function (d) {
        return v.url ? flPill(flTagUrl(v.url, f.pick ? '' : null, flIso(d)), flShort(d), '#cf222e') : '<span style="margin-right:8px">' + flEsc(flShort(d)) + '</span>';
      }).join('') + '</div>';
      return f.info
        ? '<div style="font-size:13px;color:' + FL_GREY + ';padding:2px 0 2px 16px">' + flEsc(f.text) + '.</div>'
        : '<div style="border-left:4px solid #cf222e;background:#fff5f5;padding:8px 12px;margin:4px 0;font-size:14px"><b style="color:#a40e26">&#9873; ' + flEsc(f.text) + '.</b>' + dates + '</div>';
    });
    H.push(flRow(fh.join(''), '8px 20px 4px'));
    v.flags.forEach(function (f) {
      T.push((f.info ? '    ' : '! ') + f.text + '.' + (f.days.length ? ' ' + f.days.map(flShort).join(', ') : ''));
      if (f.pick && v.url) f.days.forEach(function (d) { T.push('    Tag ' + flShort(d) + ': ' + flTagUrl(v.url, '', flIso(d))); });
    });
    T.push('');
  }
  if (v.notes.length) {
    H.push(flRow(v.notes.map(function (n) { return '<div style="font-size:13px;color:' + FL_GREY + ';padding:1px 0">&bull; ' + flEsc(n) + '</div>'; }).join(''), '4px 20px'));
    v.notes.forEach(function (n) { T.push('- ' + n); });
    T.push('');
  }

  // buttons
  if (v.url) {
    var line = function (label, tags) {
      return '<tr><td style="font-size:13px;color:' + FL_GREY + ';padding:4px 10px 4px 0;white-space:nowrap;vertical-align:middle">' + label + '</td><td>' +
        tags.map(function (t) { return flPill(flTagUrl(v.url, t, v.iso), t); }).join('') + '</td></tr>';
    };
    H.push(flRow('<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid #d0d7de;padding-top:8px;width:100%">' +
      line('How do you feel?', FEEL_TAGS_R) + line('Last night?', CAUSE_TAGS_R) + '</table>', '10px 20px 4px'));
    T.push('How do you feel today?');
    FEEL_TAGS_R.forEach(function (t) { T.push('  ' + t + ': ' + flTagUrl(v.url, t, v.iso)); });
    T.push('Anything behind last night?');
    CAUSE_TAGS_R.forEach(function (t) { T.push('  ' + t + ': ' + flTagUrl(v.url, t, v.iso)); });
    T.push('');
  }

  // details
  H.push(flRow(flCaps('Details') + flKeyValue(v.details), '10px 20px 4px'));
  T.push('Details');
  v.details.forEach(function (d) { T.push('  ' + flPad(d[0], 20) + d[1]); });
  T.push('');
  var foot = ['Rule: ' + v.rule + '.', 'Compares you with your own history. Not medical advice.'];
  H.push(flFooter(foot, v.version));
  T.push(foot.join(' ') + (v.version ? ' firstlight ' + v.version : ''));

  return { subject: v.subject, text: T.join('\n') + '\n', html: flWrap(v.action, H) };
}
var FEEL_TAGS_R = ['Good', 'OK', 'Rough'];
var CAUSE_TAGS_R = ['Sick', 'Alcohol', 'Late meal', 'Stress', 'Travel'];

/* ---------- the weekly summary ---------- */

function renderWeekly_(v) {
  var H = [], T = [];
  H.push(flBand('#24292f', v.title.toUpperCase(), v.range, ''));
  T.push(v.title + ' · ' + v.range, '');

  var chips = ['GO', 'EASY', 'REST'].map(function (k) {
    return '<td width="33%" style="background:' + FL_VERDICT_COLOR[k] + ';color:#ffffff;border-radius:8px;padding:8px 10px;text-align:center">' +
      '<div style="font-size:24px;font-weight:800;color:#ffffff">' + v.counts[k] + '</div><div style="font-size:12px;letter-spacing:1px;color:#ffffff">' + k + '</div></td>';
  });
  H.push(flRow('<table role="presentation" width="100%" cellpadding="0" cellspacing="6" border="0" style="border-collapse:separate"><tr>' + chips.join('') + '</tr></table>', '12px 14px 4px'));
  T.push('Verdicts: ' + v.counts.GO + ' GO, ' + v.counts.EASY + ' EASY, ' + v.counts.REST + ' REST');

  if (v.days.length) {
    var cell = 'text-align:center;padding:2px 1px;font-size:12px;';
    H.push(flRow('<table role="presentation" cellpadding="0" cellspacing="2" border="0" width="100%"><tr>' + v.days.map(function (d) {
      return '<td style="' + cell + 'color:' + FL_GREY + '">' + flEsc(d.dow) + '</td>';
    }).join('') + '</tr><tr>' + v.days.map(function (d) {
      return '<td style="' + cell + 'background:' + FL_VERDICT_COLOR[d.verdict] + ';color:#ffffff;border-radius:4px;font-weight:bold">' + d.verdict.charAt(0) + '</td>';
    }).join('') + '</tr><tr>' + v.days.map(function (d) { return '<td style="' + cell + 'color:' + FL_GREY + '">' + d.asleep.toFixed(1) + 'h</td>'; }).join('') + '</tr></table>', '2px 20px 8px'));
    T.push('  ' + v.days.map(function (d) { return flLpad(d.dow + ' ' + d.verdict.charAt(0), 6); }).join(''));
  }
  T.push('');

  var th = 'font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:' + FL_GREY + ';padding:0 0 4px;text-align:right';
  var td = 'font-size:13px;padding:3px 0 3px 8px;text-align:right;border-top:1px solid #eaeef2';
  H.push(flRow('<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr><td style="' + th + ';text-align:left">Averages</td><td style="' + th + '">This week</td><td style="' + th + '">Last week</td><td style="' + th + '">Change</td></tr>' +
    v.rows.map(function (r) {
      return '<tr><td style="' + td + ';text-align:left;padding-left:0;color:' + FL_GREY + '">' + flEsc(r[0]) + '</td><td style="' + td + ';font-weight:bold">' + flEsc(r[1]) + '</td><td style="' + td + ';color:' + FL_GREY + '">' + flEsc(r[2]) + '</td><td style="' + td + ';color:' + FL_GREY + '">' + flEsc(r[3]) + '</td></tr>';
    }).join('') + '</table>', '8px 20px'));
  T.push(flPad('', 24) + flLpad('This week', 14) + flLpad('Last week', 14) + flLpad('Change', 10));
  v.rows.forEach(function (r) { T.push(flPad(r[0], 24) + flLpad(r[1], 14) + flLpad(r[2], 14) + flLpad(r[3], 10)); });
  T.push('');

  function section(title, rows) {
    if (!rows.length) return;
    H.push(flRow(flCaps(title) + flKeyValue(rows, 14), '10px 20px 4px'));
    T.push(title); rows.forEach(function (r) { T.push('  ' + flPad(r[0], 26) + r[1]); }); T.push('');
  }
  section('Sleep habits', v.habits);
  section('Activity', v.activity || []);
  section('Body', v.body);
  section('What your data shows (90 days)', v.effects);
  if (v.accuracy) section('Did the verdicts match how you felt? (30 days)', v.accuracy);
  section('firstlight and your data', v.system || []);
  if (v.reportUrl) {
    H.push(flRow(flPill(v.reportUrl, 'Doctor summary (90 days)') + '<span style="font-size:12px;color:' + FL_GREY + '"> one page to print or show</span>', '6px 20px'));
    T.push('Doctor summary (90 days): ' + v.reportUrl, '');
  }

  if (v.feel) {
    var fc = 'font-size:13px;padding:3px 8px;text-align:center;border-top:1px solid #eaeef2';
    H.push(flRow(flCaps('How you felt vs the verdict (30 days)') + '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td></td>' +
      ['Good', 'OK', 'Rough'].map(function (f) { return '<td style="' + fc + ';border-top:0;color:' + FL_GREY + '">' + f + '</td>'; }).join('') + '</tr>' +
      ['GO', 'EASY', 'REST'].map(function (k) {
        return '<tr><td style="' + fc + ';text-align:left;padding-left:0;font-weight:bold;color:' + FL_VERDICT_COLOR[k] + '">' + k + '</td>' +
          ['Good', 'OK', 'Rough'].map(function (f) { return '<td style="' + fc + '">' + (v.feel[k][f] || '·') + '</td>'; }).join('') + '</tr>';
      }).join('') + '</table><div style="font-size:12px;color:' + FL_GREY + ';padding-top:4px">If GO mornings often feel Rough, the thresholds may be too loose for you.</div>', '10px 20px 4px'));
    T.push('How you felt vs the verdict (30 days)        Good  OK  Rough');
    ['GO', 'EASY', 'REST'].forEach(function (k) { T.push('  ' + flPad(k, 43) + flLpad(v.feel[k].Good, 4) + flLpad(v.feel[k].OK, 4) + flLpad(v.feel[k].Rough, 7)); });
    T.push('');
  } else {
    H.push(flRow('<div style="font-size:13px;color:' + FL_GREY + '">Tap Good, OK or Rough in the morning emails, and this summary will show how the verdicts match how you felt.</div>', '6px 20px'));
    T.push('Tap Good, OK or Rough in the morning emails to see how the verdicts match how you felt.', '');
  }
  var foot = ['Weekly summary. Compares you with your own history. Not medical advice.'];
  H.push(flFooter(foot, v.version));
  T.push(foot[0] + (v.version ? ' firstlight ' + v.version : ''));
  return { subject: v.subject, text: T.join('\n') + '\n', html: flWrap(v.counts.GO + ' GO, ' + v.counts.EASY + ' EASY, ' + v.counts.REST + ' REST this week', H) };
}

/* ---------- the doctor summary page ---------- */

function renderReport_(v) {
  var H = [], T = [];
  H.push(flBand('#24292f', v.title.toUpperCase(), v.range, ''));
  T.push(v.title + ' · ' + v.range, '');
  var heads = ['Two weeks', 'Nights', 'Sleeping HR', 'Asleep (h)', 'Blood oxygen', 'Daytime resting HR', 'Steps a day', 'Effort min a week'];
  var th = 'font-size:11px;font-weight:bold;color:' + FL_GREY + ';padding:0 6px 4px 0;text-align:left;vertical-align:bottom';
  var td = 'font-size:12px;padding:3px 6px 3px 0;border-top:1px solid #eaeef2;white-space:nowrap';
  H.push(flRow('<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>' + heads.map(function (h) { return '<td style="' + th + '">' + flEsc(h) + '</td>'; }).join('') + '</tr>' +
    v.periods.map(function (r) { return '<tr>' + r.map(function (c) { return '<td style="' + td + '">' + flEsc(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</table>', '10px 20px'));
  T.push(heads.join(' | '));
  v.periods.forEach(function (r) { T.push(r.join(' | ')); });
  T.push('');
  function section(title, rows) {
    if (!rows.length) return;
    H.push(flRow(flCaps(title) + flKeyValue(rows, 13), '10px 20px 4px'));
    T.push(title); rows.forEach(function (r) { T.push('  ' + flPad(r[0], 24) + r[1]); }); T.push('');
  }
  section('Patterns flagged now', v.flags.length ? v.flags.map(function (f, k) { return [String(k + 1), f]; }) : [['-', 'none']]);
  section('Tagged by the user', v.tags.length ? v.tags : [['-', 'no tags']]);
  section('Data quality', v.quality);
  H.push(flFooter(v.notes.concat(['Generated by firstlight from Health Connect data. Not medical advice.']), v.version));
  T.push(v.notes.join('\n'), 'Generated by firstlight from Health Connect data. Not medical advice.' + (v.version ? ' firstlight ' + v.version : ''));
  return { subject: v.subject, text: T.join('\n') + '\n', html: flWrap(v.title + ' ' + v.range, H) };
}

/* ---------- no-verdict and other short emails ---------- */

function renderSimple_(v) {
  var H = [flBand('#57606a', v.title, '', v.dateLabel)];
  H.push(flRow(v.lines.map(function (l) { return '<div style="font-size:15px;line-height:1.45;padding:4px 0">' + flEsc(l) + '</div>'; }).join(''), '14px 20px 8px'));
  H.push(flFooter(['Not medical advice.'], v.version));
  return { subject: v.subject, text: v.title + ' · ' + v.dateLabel + '\n\n' + v.lines.join('\n') + '\n' + (v.version ? '\nfirstlight ' + v.version + '\n' : ''), html: flWrap(v.lines[0] || v.title, H) };
}

if (typeof module !== 'undefined') module.exports = { renderEmail: renderEmail };
