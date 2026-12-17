# firstlight

firstlight emails you each morning with a verdict for the day: **REST**, **EASY**
or **GO**. It compares last night's sleeping heart rate and sleep with your own normal,
from your Android phone's daily Health Connect export, and names the rule that decided it.
It runs as a Google Apps Script in your own Google account, at no cost.

<p>
<img src="docs/sample-email.png" width="360" alt="A sample morning email, made from the synthetic test data">
<img src="docs/sample-weekly.png" width="360" alt="A sample weekly summary, made from the synthetic test data">
</p>

## What the email gives you

Built to be read in two seconds: the answer is in the subject line and a coloured band,
and the rest is there when you want it.

- **A verdict and why**, in the band: GO, EASY or REST, plus one line on what to do.
- **Three tiles:** sleeping heart rate against your normal, hours asleep (with deep and
  REM), and sleep debt over three nights, each with a coloured dot and one word.
- **The last 7 nights** at a glance, so a blip and a trend look different.
- **Tonight's target** bedtime.
- **Red flags** when tagged sick or alcohol nights, or unexplained spikes, pile up. Each
  names its dates, and a tap tags what caused them.
- **One-tap buttons:** how you feel (Good, OK, Rough) and what was behind the night
  (Sick, Alcohol, Late meal, Stress, Travel). Sick and Alcohol nights are left out of your
  normal and counted for the red flags.
- **Details** for reference: wake-ups, blood oxygen, heart-rate coverage, the night-time
  dip, daytime resting heart rate, steps, effort minutes, naps and the rule that fired.
- **Honest about its data:** it recognises a real export by its contents, not the file
  date; says why there is no verdict (sync stopped, sleep not written yet, watch not worn);
  warns when heart rate is behind or covers only part of the night; and says openly when
  late data changed yesterday's verdict. When the export is late, a short note says it is
  waiting, so a quiet inbox never leaves you guessing.
- **Notes that explain:** possible reasons for a raised night, recovery after being sick,
  and red flags for a slow rise in your normal or a small night-time dip.
- **A weekly summary** on Mondays: the week's verdicts, this week against last, sleep
  timing, effort minutes against the WHO range, weight, what your tags and hard days did to
  your heart rate, how your mornings felt against the verdicts (with a monthly accuracy
  check), and whether firstlight and your exports are working.
- **A doctor summary:** 90 days on one page, from a link in the weekly summary.
- **Your own record:** a log of every morning in a sheet in your Drive.

Resting never lowers a verdict. The previous day's activity is shown as a note only.

## How it runs

```
watch → phone app → Health Connect → daily export to Google Drive
                                                │  checked every 15 minutes
                                       Google Apps Script (your account)
                                                │
                                      one email to you, buttons → a sheet in your Drive
```

- **Deterministic:** the same export and tags give the same email, word for word. No AI
  service is involved.
- **Private:** your data stays in your Google account. The script sends one email, to you.
- **Free:** it uses Apps Script's free quotas; there is no server to run.
- **No dependencies:** a small SQLite reader in plain JavaScript (`src/SqliteReader.js`)
  opens the export inside Apps Script.

## Setup

About 10 minutes, once: [docs/SETUP.md](docs/SETUP.md). In short: turn on Health Connect's
daily export to Drive, paste three files into a new Apps Script project, deploy the web
app for the buttons, and run `setup`. Setup emails a checklist of what it found, then
your first briefing. Updates replace `Code.gs` only; your settings stay in `Config.gs`.

The rules, thresholds and limits are in [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md).

## Requirements and limits

- Android with Health Connect's **Scheduled export** option. Phones without it can't feed
  this automatically.
- A wearable whose app writes sleep and heart rate to Health Connect.
- Health Connect exports from most apps don't include heart rate variability, skin
  temperature or breathing rate, so firstlight works from sleeping heart rate,
  sleep stages, blood oxygen and steps.
- The default thresholds were tuned on one person's data.
- Not medical advice and not a medical device.

## Development

```bash
npm test                 # builds dist/ and runs every test on the synthetic export
node tools/sample-images.js      # redraws docs/sample-*.png (needs Playwright)
python3 tools/make_fixture.py   # rebuilds test/fixture/ (same contents on every run)
```

| Path | Contents |
|---|---|
| `src/Config.js` | Every setting; built as `dist/Config.gs` |
| `src/SqliteReader.js` | Read-only SQLite reader in plain JavaScript |
| `src/Engine.js` | The rules: export + tags → what each email says |
| `src/Render.js` | The email layout, HTML and plain text |
| `src/Code.js` | Apps Script glue: Drive check, setup check, email, button pages |
| `dist/` | `Code.gs`, `Config.gs` and `appsscript.json`, to paste into Apps Script |
| `test/` | Tests, the synthetic export, and email snapshots |
| `tools/` | Fixture generator, Health Connect table layouts, build script |

The test data is synthetic. Never commit a real export: `.gitignore` blocks `.zip` and
`.db` files other than the fixture.

## License

MIT. See [LICENSE](LICENSE).
