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
  // If no export has arrived by this hour (local time, 0-23), send one reminder.
  noExportAlertLocalHour: 15,
  // Warn when the unzipped export passes this size (Google may refuse files near 50 MB).
  sizeWarningMB: 40,
  // Day the weekly summary arrives, with that morning's briefing: 'Sun' to 'Sat', or '' for none.
  weeklySummaryDay: 'Mon',
  // The web app address for the email buttons. Leave empty: firstlight finds it.
  webAppUrl: ''
};

/**
 * The briefing rules. The defaults were tuned on one person's two months of data;
 * see docs/HOW-IT-WORKS.md before changing them.
 */
var HB_SETTINGS = {
  units: 'imperial',         // 'imperial' (lb, miles) or 'metric' (kg, km)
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
  staleHours: 36,
  spo2DropPoints: 2,         // blood oxygen this far below usual is a second signal
  restingWindowMinutes: 30,  // daytime resting heart rate: the lowest average over this long
  bigDayFactor: 1.5,
  rampFactor: 1.4,
  travelDays: 5,
  trendBpm: 3,
  secondNumberBpm: 3,
  flags: {
    alcohol7: 3, alcohol30: 8, sick30: 5, sickBouts30: 2,
    excludedShare: 1 / 3, spikes14: 3
  }
};

if (typeof module !== 'undefined') module.exports = { HB_CONFIG: HB_CONFIG, HB_SETTINGS: HB_SETTINGS };
