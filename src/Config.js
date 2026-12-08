/**
 * ============================================================
 *  SETTINGS - the only part most people need to look at.
 * ============================================================
 * Change a value, press Ctrl+S, and the next briefing uses it.
 */

var HB_CONFIG = {
  // Name of the Google Drive folder your phone exports Health Connect to.
  folderName: 'HealthConnect',
  // Where the briefing is sent. Leave empty to send it to your own Google address.
  recipient: '',
  // Name of the sheet that stores button taps (created by setup).
  tagsSheetName: 'Health tags',
  // How often to look for a new export, in minutes (1, 5, 10, 15 or 30).
  checkEveryMinutes: 15,
  // If no export has arrived by this hour (local time, 0-23), send one reminder.
  noExportAlertLocalHour: 15,
  // Warn when the unzipped export passes this size (Google may refuse files near 50 MB).
  sizeWarningMB: 40
};

/**
 * The briefing rules. The defaults were tuned on one person's two months of data;
 * see docs/HOW-IT-WORKS.md before changing them.
 */
var HB_SETTINGS = {
  mergeGapHours: 3,          // records closer than this are one night
  minInBedHours: 3,          // shorter sessions are naps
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
  bigDayFactor: 1.5,
  rampFactor: 1.4,
  travelDays: 5,
  trendBpm: 3,
  secondNumberBpm: 3,
  weighInDays: 7,
  flags: {
    alcohol7: 3, alcohol30: 8, sick30: 5, sickBouts30: 2,
    excludedShare: 1 / 3, spikes14: 3
  }
};

if (typeof module !== 'undefined') module.exports = { HB_CONFIG: HB_CONFIG, HB_SETTINGS: HB_SETTINGS };
