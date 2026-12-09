# Setting up firstlight

About 10 minutes, once. You need:

- An **Android phone with Health Connect**, fed by your watch or ring's app (Samsung Health,
  Fitbit, Google Fit and others write to it).
- A **Google account**. Everything runs in it, free; nothing is sent anywhere else.
- A computer with a browser for steps 2 to 5. After that, it runs without one.

## 1. Phone: export Health Connect to Google Drive every day

1. Open Health Connect:
   - most Android phones: **Settings → Health Connect** (or Settings → Security & privacy →
     Privacy → Health Connect);
   - Samsung Galaxy phones: usually **Settings → Apps → Health Connect**, or from the
     Samsung Health app: **⋮ → Settings → Health Connect**.
2. Check under **App permissions** that your watch or ring's app is allowed to write
   sleep, heart rate and steps (and blood oxygen, if it offers it).
3. Open **Manage data → Export and import → Scheduled export**. Choose **Google Drive**,
   a folder named **HealthConnect** (or any name; see step 2), and **daily**.

If your phone has no Scheduled export option, its Health Connect version doesn't offer it
yet, and this project can't get your data automatically.

The first export may run as soon as you turn it on. Later exports run once a day.

## 2. Create the script

Download `Code.gs`, `Config.gs` and `appsscript.json` from the
[latest release](https://github.com/Back-Road-Creative/firstlight/releases/latest)
(or the `dist/` folder). They are plain text and open in any text editor.

1. Go to [script.google.com](https://script.google.com), click **New project**, and name it
   **firstlight**.
2. Click the **gear icon** (Project Settings) and tick **Show "appsscript.json" manifest
   file in editor**.
3. Back in the editor, open `appsscript.json`, replace everything with the contents of
   `appsscript.json`, and save.
4. Open `Code.gs`, replace everything with the contents of `Code.gs`, and save.
5. Click **+** next to Files → **Script**, name it **Config**, replace its contents with
   `Config.gs`, and save.

`Config.gs` holds the settings. Most people change nothing. The common ones:

| Setting | Default | Change it if |
|---|---|---|
| `folderName` | `HealthConnect` | You exported to a differently named Drive folder |
| `recipient` | empty (your own address) | You want the emails sent elsewhere |
| `weeklySummaryDay` | `Mon` | You want the weekly summary another day, or `''` for none |
| `units` | `imperial` | You want kg and km: set `metric` |

## 3. Turn on the buttons

1. **Deploy → New deployment**, then the gear next to "Select type" → **Web app**.
2. **Execute as: Me**, **Who has access: Only myself**, then **Deploy**. Approve the
   permissions if asked (see the next step for the warning you'll see).

"Only myself" means Google asks for your sign-in before a button page opens, so nobody
else can log tags for you.

## 4. Run setup

1. Choose **setup** in the function menu and click **Run**.
2. Approve the permissions. Google shows **"Google hasn't verified this app"** for any
   script you made yourself, because Google only reviews apps published to other people:
   click **Advanced → Go to firstlight (unsafe) → Allow**.
3. Within a minute you get two emails:
   - **firstlight: Setup check**, listing what it found: the folder, the export and its
     age, how many nights it read, which signals your watch provides, and whether the
     buttons are deployed. Fix any ✗ line and run setup again.
   - **your first briefing.** Tap a button in it to check the confirmation page opens.

| Permission | Used for |
|---|---|
| Drive | Reading the export, creating the tags sheet |
| Sheets | Recording button taps |
| Send email as you | Sending the briefing |
| Triggers | The regular check for a new export |
| Your email address | Knowing where to send it |

From then on, each new export produces one email within about 15 minutes, and the weekly
summary arrives with Monday's. Running setup again is safe: it never makes a second timer
or a second tags sheet.

## Updating
1. Replace the contents of `Code.gs` with the new one. Leave `Config.gs` alone: your
   settings are there. The version is at the bottom of every email.
2. Save, then **Deploy → Manage deployments → edit → Version: New version → Deploy**.

**From 1.1.x:** after replacing `Code.gs`, add the new settings to `Config.gs` if you want
them (copy the lines from the new `Config.gs`; anything missing uses its default):
`calmMode`, `keepExportFiles`, and in the second block `age` and `maxHeartRate` (effort
minutes stay off without one of them). Then run **setup** once: it adds the **Nights** tab
to your tags sheet. Your first check after updating won't resend that morning's email.

**From 1.0.x:** settings moved out of `Code.gs` into their own file. Note any settings you
changed, replace `Code.gs`, add `Config.gs` as in step 2.5, put your changes back into it,
then run **setup** once.

## Turning it off
In the script's **Triggers** page (clock icon), delete the `checkForExport` trigger.

## Troubleshooting

| What you see | What to do |
|---|---|
| `No Drive folder named "HealthConnect" found` | Set `folderName` in `Config.gs` to your export folder's name and run setup again |
| `Config.gs is missing` | Add the `Config` script file (step 2.5) |
| "firstlight: something went wrong" email | The error is in the email. It is sent at most once a day while the problem lasts. Apps Script also lists failed runs under **Executions** |
| Buttons open a page saying the script can't be found | Deploy the web app (step 3). If they still fail, copy the web app URL from **Deploy → Manage deployments** into `webAppUrl` in `Config.gs` |
| "No verdict yet": *newest data is over 12 hours old* | Nothing new reached Health Connect. Open your watch's app and check it can still write to Health Connect; if it looks stuck, restart the phone |
| "No verdict yet": *sleep hasn't reached Health Connect yet* | Your watch app writes sleep after you wake, sometimes hours later. Wait for the next export, or tap **Export now** in Health Connect |
| "No verdict yet": *watch probably not worn* | No heart rate between 1 and 5 AM |
| "No export today" email | Check the phone's Scheduled export is still on. A stalled export has been fixed by restarting the phone |
| Yellow "Heart rate is N hours behind" | Check your watch is syncing to its app |
| Several `Health Connect (1).zip`, `(2)`... files | Health Connect sometimes writes a new file. firstlight uses the one with the newest data. Set `keepExportFiles` to tidy old ones |
| Export over 40 MB warning | Health Connect keeps all history. Removing permissions for apps you don't use, or deleting their old data in Health Connect, keeps it smaller |
