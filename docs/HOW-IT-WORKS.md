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

Second signals: the night before was also raised; blood oxygen 2 or more points below
your usual; time awake at least twice your usual (and 2 h or more); a Sick tag for today
or yesterday.

**Sleep debt** is the net shortfall below 7.5 h over the last 3 nights, naps included,
so a long night pays it back. Yesterday's activity never changes the verdict: resting is not penalized.

## 4. The morning email, top to bottom
1. **The band:** the verdict in its colour (GO green, EASY amber, REST red), a few words
   on why, and the date. The subject line carries the same answer, plus last night's
   sleep and heart state, so the inbox list alone is enough.
2. **What to do today**, in one line.
3. **Three tiles**, each a big number, a coloured dot and one word:
   - *Heart*: sleeping heart rate; normal, raised or high against your usual.
   - *Sleep*: hours asleep; short (under 6 h), a bit short (under 7.5 h) or enough;
     deep and REM time below it.
   - *3-night debt*: low (under 2 h), building, or high (4 h or more).
4. **Last 7 nights:** heart rate (red when high) and a sleep bar per night, so a blip
   and a trend look different. Letters under a night are your tags.
5. **Tonight's target:** your usual time of falling asleep (last 14 nights), moved
   earlier by your sleep debt, up to 1 hour.
6. **Red flags** (section 5), then short notes only when they apply: big day yesterday
   (1.5 × your usual steps, or a logged workout), a week 40% above your 4-week average, a
   time zone change in the last 5 days, your normal moving 3 bpm or more in a month,
   stale heart-rate data.
7. **The buttons.**
8. **Details**, for reference: time in bed, when you fell asleep and got up, wake-ups,
   naps, blood oxygen, daytime resting heart rate (the lowest 30-minute average between
   nights), yesterday's steps, active calories and distance, how much your bedtime
   varied, and the heart-rate thresholds. None of these change the verdict.

## 5. Red flags
Leaving tagged nights out of your normal must not hide a pattern, so the tags are
counted too:
- 3 or more Alcohol nights in 7 days, or 8 in 30;
- 5 or more Sick nights in 30 days, or 2 separate bouts;
- more than a third of the last 30 nights excluded;
- 3 or more untagged STRAINED nights in 14 days.

Each flag names its nights. With the buttons deployed, a spike's date opens a page to tag
what caused it, which takes that night out of your normal.

## 6. The weekly summary
On the morning set by `weeklySummaryDay` (Monday by default), a second email covers the
7 nights ending that morning against the 7 before: the verdict for each night, averages
for sleep, deep + REM, sleeping and daytime resting heart rate, wake-ups, steps, active
calories, distance, workouts and naps; your usual bedtime and wake time and how much they
varied; your normal and its change over 30 days; latest weight and body fat; what each tag
did to your heart rate over 90 days; and, once you've tapped a few, how your Good, OK and
Rough mornings line up with the verdicts. That last table is the real check on whether the
thresholds suit you.

## 7. What it cannot do
- Health Connect exports from most apps carry no heart rate variability, skin temperature
  or breathing rate, so this can't match the early illness warnings of rings and bands
  that measure them.
- One export a day: if you sleep past the export, that day gets no verdict.
- The thresholds were tuned on one person's two months of data. Your tags and the
  "How do you feel?" answers are there so you can check them against yours.
- It compares you with your own history. It is not medical advice and not a medical
  device. A persistently raised heart rate, fever or breathing trouble is for a doctor.
