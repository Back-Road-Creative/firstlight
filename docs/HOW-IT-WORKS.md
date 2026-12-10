# How firstlight decides

Every number below is a setting in the `HB_SETTINGS` block of `Config.gs`.
The same export and the same tags always produce the same email: the script never reads
the clock, has no randomness, and calls no AI service.

## 1. Nights
- Sleep records that overlap or sit less than **3 hours** apart are merged into one night.
  Some apps write one night as two or three records.
- A night counts if it has at least **3 hours in bed**. Shorter sessions (10 minutes or
  more) are **naps**: they count toward the sleep debt of the night that follows.
- **Asleep** is light + deep + REM time, counted once where records overlap. **Awake** is
  the rest of the time in bed. A night with no stage data counts all of it as asleep.
- A **wake-up** is an awake stretch of **5 minutes** or more between periods of sleep.
  The details list the count and the longest one.

## 2. Sleeping heart rate and your normal
- **Sleeping heart rate** is the average of readings taken while asleep.
- **Your normal** is the median of your previous **30** nights, leaving out nights you
  tagged Sick (that night and the next) or Alcohol.
- **Your spread** is how much your sleeping heart rate usually varies from night to night:
  1.4826 × the median absolute deviation, held between **4 and 6 bpm**.
- Fewer than **7** usable nights: no heart-rate verdict yet.

| Last night vs your normal | State |
|---|---|
| 2 × spread or more above | STRAINED |
| 1.5 × to 2 × spread above | ELEVATED |
| Otherwise | NORMAL |

## 3. The verdict (first match wins)

| # | Condition | Verdict |
|---|---|---|
| 1 | STRAINED and a second signal | REST |
| 2 | STRAINED alone, or ELEVATED | EASY |
| 3 | Under 6 h asleep, or 4 h or more of sleep debt over 3 nights | EASY |
| 4 | Otherwise | GO |

A night where the watch recorded heart rate over less than **70%** of it can't give REST:
rule 1 becomes EASY, and the email says the reading is less certain. (Gaps of up to 15
minutes between readings count as covered, so watches that sample less often still pass.)

Second signals: the night before was also raised; blood oxygen 2 or more points below
your usual; time awake at least twice your usual (and 2 h or more); a Sick tag for today
or yesterday.

**Sleep debt** is the net shortfall below 7.5 h over the last 3 nights, naps included,
so a long night pays it back. Yesterday's activity never changes the verdict: resting is not penalized.

## 4. Which export, and when there is no verdict
- **A new export is new data, not a new file date.** Each zip in the export folder is
  read once per Drive version and fingerprinted: the row count and the newest write time
  (`last_modified_time`) of sleep, heart rate, steps, calories and blood oxygen. When the
  fingerprint is the one already briefed on, nothing is sent, even if Drive marked the
  file modified. With several zips, the one with the newest data is used.
- Only a real export counts toward the 3 PM "no export today" reminder.
- **A late export:** about two hours after the time your exports usually arrive (learned
  from the log; noon until there is enough history), one short email says firstlight is
  running and waiting. At 3 PM, if there is still nothing, one reminder lists what to check
  on the phone. Both add a row to the log, so the sheet shows firstlight ran.
- **No verdict yet:** when last night's sleep is missing (the latest night ended more
  than 20 hours before the export), the email says which of three things happened:
  - *the export's newest data is over 12 hours old*: nothing new reached Health Connect.
    Either the export didn't really run or the watch app stopped writing to Health Connect;
  - *the watch recorded almost no heart rate between 1 and 5 AM*: probably not worn;
  - *otherwise*: other data is current, so sleep simply hasn't been written yet. A later
    export brings the briefing. If that export was made before you usually wake, the
    note says so: exports running at night miss the night just ended.

  One such note a day at most. When the night arrives in a later export, the briefing
  follows as usual.
- **The log:** every email (and every skipped one) adds a row to the **Nights** tab of the
  tags sheet: verdict, rule, the numbers, the export file and time, how old its newest
  data was. The next morning uses it for two lines only: *"Yesterday had no briefing: it
  would have been EASY"*, and *"Yesterday revised: GO to EASY after data that arrived
  late"*. It also gives the usual export time for the waiting note and, in the weekly
  summary, the export count and timing; a forced rerun of the same export is counted once.
  The verdict itself never reads the log.

## 5. The morning email, top to bottom
1. **The band:** the verdict in its colour (GO green, EASY amber, REST red), a few words
   on why, and the date. The subject line carries the same answer, plus last night's
   sleep and heart state, so the inbox list alone is enough.
2. **What to do today**, in one line, then any **data alerts** in yellow: heart rate more
   than 18 hours behind at export time, or heart rate over less than 70% of the night.
3. **Three tiles**, each a big number, a coloured dot and one word:
   - *Heart*: sleeping heart rate; normal, raised or high against your usual.
   - *Sleep*: hours asleep; short (under 6 h), a bit short (under 7.5 h) or enough;
     deep and REM time below it.
   - *3-night debt*: low (under 2 h), building, or high (4 h or more).
4. **Last 7 nights:** heart rate (red when high) and a sleep bar per night, so a blip
   and a trend look different. Letters under a night are your tags.
5. **Tonight's target:** your usual time of falling asleep (last 14 nights), moved
   earlier by your sleep debt, up to 1 hour.
6. **Red flags** (section 6), then short notes only when they apply: big day yesterday
   (1.5 × your usual steps, or a logged workout), steps or effort this week above your
   usual range, a time zone change in the last 5 days, your normal moving 3 bpm or more
   in a month, 1.5 h or more awake in bed (with the standard advice to get up after about
   20 minutes awake), recovery after a Sick tag ("Day 3 after being sick: heart rate +4
   vs normal, down from +12"; then "Back to your normal"), and on a raised night that you
   haven't tagged, **possible reasons in your data**: short sleep the night before, a
   bedtime 1.5 h or more later than usual, a high-effort day, effort within 3 hours of
   bedtime, a time-zone change, a broken night. These are candidates, not causes.
7. **The buttons.**
8. **Details**, for reference: time in bed, when you fell asleep and got up, wake-ups,
   naps, blood oxygen, heart-rate coverage of the night, the **night-time dip** (how far
   your sleeping heart rate sits below the day before, against your usual range), daytime
   resting heart rate (the lowest 30-minute average between nights), yesterday's steps and
   which app counted them, effort minutes, active calories and distance, how much your
   bedtime varied, and the heart-rate thresholds. None of these change the verdict.

   Distance and active calories are shown only when the app that wrote them also counted
   at least 80% of the day's steps: a phone left on a desk records a fraction of the day.

### Effort minutes
Off until you set `age` (or `maxHeartRate`) in `Config.gs`. Then, from heart-rate reserve:
resting rate is the median of your daytime resting heart rate over 30 days; maximum is
your setting, else the higher of **208 − 0.7 × age** (typically within about ±10 bpm for
one person) and your highest sustained reading. **Moderate** is from 40% of the way from
resting to maximum, **vigorous** from 60%; vigorous minutes count double, as in the WHO
guideline of 150 to 300 moderate minutes a week. Awake time only; Sick-tagged days are left
out. Needs heart rate about once a minute; with sparser readings it stays off and says why.
A raised heart rate from heat, stress or illness also counts, so read it as effort, not
exercise.

## 6. Red flags
Leaving tagged nights out of your normal must not hide a pattern, so the tags are
counted too:
- 3 or more Alcohol nights in 7 days, or 8 in 30;
- 5 or more Sick nights in 30 days, or 2 separate bouts;
- more than a third of the last 30 nights excluded;
- 3 or more untagged STRAINED nights in 14 days;
- **a slow rise:** your normal 5 bpm or more above your lowest 30-night normal of the last
  half-year, at each of the last 3 weekly checks. A rolling normal absorbs a slow rise, so
  this compares with a fixed point, and lists what happened in between (time-zone change,
  sick or alcohol nights);
- **a small night-time dip:** heart rate falling less than 10% from day to night on 10 of
  the last 14 nights. In studies a small dip goes with higher heart risk.

Each flag names its nights. With the buttons deployed, a spike's date opens a page to tag
what caused it, which takes that night out of your normal.

## 7. The weekly summary
On the morning set by `weeklySummaryDay` (Monday by default), with that morning's first
real export (even one without last night), a second email covers the 7 nights ending that
morning against the 7 before:
- the verdict for each night; averages for sleep, deep + REM, sleeping and daytime resting
  heart rate, night-time dip, wake-ups, steps, active calories, distance, workouts and naps;
- your usual bedtime and wake time, how much they varied and whether that is steadier
  than last week (regular sleep timing goes with better long-term health in large studies);
- **activity:** effort minutes against the WHO range, active days (20+ effort minutes),
  the step range, and a reminder that strength training doesn't show in watch data;
- your normal, its change over 30 days and your lowest this half-year; weight (with a
  7-day average when you weigh in often) and body fat;
- **what your data shows over 90 days:** what each tag did to your heart rate; and, with
  effort minutes on and at least 8 nights on each side, your sleeping heart rate after
  hard days and after effort within 3 hours of bed. Patterns, not proof of cause;
- how your Good, OK and Rough mornings line up with the verdicts. In the **first weekly
  summary of each month**, a short accuracy check: how often GO felt Good or OK, how often
  EASY or REST felt Rough or OK, and a suggested setting change when they disagree (needs
  10 answers in 30 days);
- **firstlight and your data:** when exports arrived and how often last night was in
  them, how old the data was, on how many days the 15-minute check ran, the export's size
  and headroom before Google's 50 MB limit, and how many export files are in the folder;
- a link to the **doctor summary**.

## 8. The doctor summary
A page from the web app (`?report=90`, linked in the weekly summary): the last 90 days in
two-week blocks (nights recorded, sleeping heart rate, sleep, blood oxygen, daytime
resting heart rate, steps, effort), the red flags that apply now, your tags with dates,
and how complete the data was. Made to print or show a clinician in a minute. Like the
buttons, it opens only for you.

## 9. Calm mode and old export files
- `calmMode: true` sends the morning email only on EASY or REST, a red flag, a data alert
  or a missing night. The weekly summary always comes, so silence means "GO, and
  everything is working". Every morning is still logged.
- Health Connect may write each export as a new file. `keepExportFiles: 3` moves all but
  the newest 3 confirmed exports to Drive's trash (kept there 30 days). It never deletes,
  never touches files it hasn't read, and never trashes the file with the newest data or
  the one Drive changed last (Health Connect may be writing to it). Off by default.

## 10. What it cannot do
- Health Connect exports from most apps carry no heart rate variability, skin temperature
  or breathing rate, so this can't match the early illness warnings of rings and bands
  that measure them.
- One export a day: if you sleep past the export, the briefing waits for the next export.
- A script that has stopped completely can't email to say so. A late export brings a
  "waiting" note around midday and a reminder at 3 PM, so a morning with neither is the
  sign; so is a missing weekly summary, which now comes on its day even without an export.
- The thresholds were tuned on one person's two months of data. Your tags and the
  "How do you feel?" answers are there so you can check them against yours.
- It compares you with your own history. It is not medical advice and not a medical
  device. A persistently raised heart rate, fever or breathing trouble is for a doctor.
