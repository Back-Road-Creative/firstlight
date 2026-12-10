/**
 * ============================================================
 *  firstlight SETTINGS (Config.gs)
 * ============================================================
 * This file is yours: updates replace Code.gs only, so what you change here is kept.
 * Change a value, press Ctrl+S, and the next email uses it.
 */

var HB_CONFIG = {
  // Name of the Google Drive folder your phone exports Health Connect to.
  folderName: 'HealthConnect',
  // Where the emails are sent. Leave empty to send them to your own Google address.
  recipient: '',
  // Name of the sheet that stores button taps (created by setup).
  tagsSheetName: 'Health tags',
  // How often to look for a new export, in minutes (1, 5, 10, 15 or 30).
  checkEveryMinutes: 15,
  // When the export is late, a short note says firstlight is waiting: this many hours after
  // the time exports usually arrive (learned from the Nights log), or at waitingNoteLocalHour
  // until there is enough history. 0 turns the note off.
  waitingNoteHours: 2,
  waitingNoteLocalHour: 12,
  // If no export has arrived by this hour (local time, 0-23), send one reminder.
  noExportAlertLocalHour: 15,
  // Warn when the unzipped export passes this size (Google may refuse files near 50 MB).
  sizeWarningMB: 40,
  // Day the weekly summary arrives, with that morning's briefing (or by the reminder hour if
  // no export comes): 'Sun' to 'Sat', or '' for none.
  weeklySummaryDay: 'Mon',
  // The web app address for the email buttons. Leave empty: firstlight finds it.
  webAppUrl: '',
  // Calm mode: true sends the morning email only on EASY or REST, a red flag or a data
  // problem. The weekly summary always comes, so silence still means "working".
  calmMode: false,
  // Health Connect may write a new export file each day. 0 keeps them all; 3 moves all but
  // the newest 3 confirmed exports to Drive's trash (kept there 30 days). Never deletes.
  keepExportFiles: 0
};

/**
 * The briefing rules. The defaults were tuned on one person's two months of data;
 * see docs/HOW-IT-WORKS.md before changing them.
 */
var HB_SETTINGS = {
  units: 'imperial',         // 'imperial' (lb, miles) or 'metric' (kg, km)
  age: null,                 // your age in years: turns on effort minutes (maximum heart rate 208 - 0.7 x age)
  maxHeartRate: null,        // a measured maximum, if you know it; overrides the age formula
  mergeGapHours: 3,          // records closer than this are one night
  minInBedHours: 3,          // shorter sessions are naps
  napMinMinutes: 10,         // shorter ones are ignored
  wakeUpMinutes: 5,          // an awake stretch at least this long counts as a wake-up
  baselineNights: 30,
  minBaselineNights: 7,
  spreadFloorBpm: 4,         // the spread never goes below this
  spreadCeilingBpm: 6,       // or above this (untagged sick nights would widen it)
  elevatedSpreads: 1.5,      // ELEVATED from 1.5 x spread above normal
  strainedSpreads: 2.0,      // STRAINED from 2 x spread above normal
  shortSleepHours: 6.0,
  sleepNeedHours: 7.5,
  debtNights: 3,
  debtEasyHours: 4.0,
  maxDebtRepayHours: 1.0,
  lastNightMaxAgeHours: 20,  // night must end within this many hours before the export
  noVerdictStaleHours: 12,   // with last night missing: newest data older than this means sync stopped
  staleHours: 18,            // warn when the newest heart rate is older than this at export time
  minHrCoverage: 0.7,        // REST needs heart rate over this share of the night
  sourceCoverage: 0.8,       // show distance and calories only from an app that saw this share of the steps
  spo2DropPoints: 2,         // blood oxygen this far below usual is a second signal
  restingWindowMinutes: 30,  // daytime resting heart rate: the lowest average over this long
  bigDayFactor: 1.5,
  rampFactor: 1.4,
  travelDays: 5,
  trendBpm: 3,
  secondNumberBpm: 3,
  awakeNoteHours: 1.5,       // a note when this long awake in bed (and 1.5 x your usual)
  dipLowPct: 10,             // a night-time dip below this (percent from day to night) counts as small
  moderateHrr: 0.4,          // effort: moderate from 40% of heart-rate reserve
  vigorousHrr: 0.6,          // vigorous from 60%
  activeDayMinutes: 20,      // effort minutes that make an active day
  lateEffortHours: 3,        // effort this close to bedtime counts as late
  lateEffortMinutes: 15,
  patternMinNights: 8,       // a pattern needs at least this many nights on each side
  accuracyMinAnswers: 10,    // monthly accuracy check needs this many Good/OK/Rough answers
  flags: {
    alcohol7: 3, alcohol30: 8, sick30: 5, sickBouts30: 2,
    excludedShare: 1 / 3, spikes14: 3,
    anchorGapBpm: 5,         // normal this far above your lowest this half-year, for 3 weeks
    lowDip14: 10             // nights out of 14 with a small night-time dip
  }
};

if (typeof module !== 'undefined') module.exports = { HB_CONFIG: HB_CONFIG, HB_SETTINGS: HB_SETTINGS };
