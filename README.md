# firstlight

firstlight emails you each morning with a verdict for the day: **REST**, **EASY**
or **GO**. It compares last night's sleeping heart rate and sleep with your own normal,
from your Android phone's daily Health Connect export, and names the rule that decided it.
It runs as a Google Apps Script in your own Google account, at no cost.

![A sample briefing email, made from the synthetic test data](docs/sample-email.png)

## What the email gives you

- **A verdict and its reason**, with the exact rule that fired.
- **Recovery:** sleeping heart rate against your normal and the lines where it counts as
  raised or strained.
- **Sleep:** time asleep rather than time in bed, net sleep debt, and a bedtime for tonight.
- **Red flags** when tagged sick or alcohol nights, or unexplained spikes, pile up.
- **One-tap buttons:** how you feel (Good, OK, Rough) and what was behind the night
  (Sick, Alcohol, Late meal, Stress, Travel). Sick and Alcohol nights are left out of your
  normal and counted for the red flags.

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

About 15 minutes, once: [docs/SETUP.md](docs/SETUP.md). In short: turn on Health Connect's
daily export to Drive, paste two files into a new Apps Script project, run `setup`, and
deploy the web app for the buttons.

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
npm test                 # builds dist/Code.gs and runs every test on the synthetic export
python3 tools/make_fixture.py   # rebuilds test/fixture/ (byte-identical on every run)
```

| Path | Contents |
|---|---|
| `src/Config.js` | Every setting; first in the one-file build |
| `src/SqliteReader.js` | Read-only SQLite reader in plain JavaScript |
| `src/Engine.js` | The briefing rules: export + tags → email |
| `src/Code.js` | Apps Script glue: Drive check, email, button pages |
| `dist/Code.gs` | One-file build to paste into Apps Script |
| `test/` | Tests, the synthetic export, and an email snapshot |
| `tools/` | Fixture generator, Health Connect table layouts, build script |

The test data is synthetic. Never commit a real export: `.gitignore` blocks `.zip` and
`.db` files other than the fixture.

## License

MIT. See [LICENSE](LICENSE).
