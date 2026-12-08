# Setting up firstlight

About 15 minutes, once. You need:

- An **Android phone with Health Connect**, fed by your watch or ring's app (Samsung Health,
  Fitbit, Google Fit and others write to it).
- A **Google account**. Everything runs in it, free; nothing is sent anywhere else.
- A computer with a browser for steps 2 to 5. After that, it runs without one.

## 1. Phone: export Health Connect to Google Drive every day

1. Open **Settings → Health Connect** (on some phones: Settings → Security & privacy →
   Privacy → Health Connect).
2. Check under **App permissions** that your watch or ring's app is allowed to write
   sleep, heart rate and steps.
3. Open **Manage data → Export and import → Scheduled export**. Choose **Google Drive**,
   a folder named **HealthConnect** (or any name; see step 3), and **daily**.

If your phone has no Scheduled export option, its Health Connect version doesn't offer it
yet, and this project can't get your data automatically.

The first export may run as soon as you turn it on. Later exports run once a day.

## 2. Create the script

1. Go to [script.google.com](https://script.google.com), click **New project**, and name it
   **firstlight**.
2. Click the **gear icon** (Project Settings) and tick **Show "appsscript.json" manifest
   file in editor**.
3. Back in the editor, open `appsscript.json`, replace everything with the contents of
   [`dist/appsscript.json`](../dist/appsscript.json), and save.
4. Open `Code.gs`, replace everything with the contents of [`dist/Code.gs`](../dist/Code.gs),
   and save. (On GitHub, the **Copy raw file** button copies it in one click.)

## 3. Settings (optional)

The top of `Code.gs` holds every setting. Most people change nothing. The common ones:

| Setting | Default | Change it if |
|---|---|---|
| `folderName` | `HealthConnect` | You exported to a differently named Drive folder |
| `recipient` | empty (your own address) | You want the email sent elsewhere |
| `checkEveryMinutes` | `15` | You want it sooner or less often |

## 4. Run setup and approve

1. Choose **setup** in the function menu and click **Run**.
2. Approve the permissions. Google shows **"Google hasn't verified this app"** for any
   script you made yourself: click **Advanced → Go to firstlight (unsafe) → Allow**.
3. The log ends with **Setup done**, and a **Health tags** sheet appears in your folder.

| Permission | Used for |
|---|---|
| Drive | Reading the export, creating the tags sheet |
| Sheets | Recording button taps |
| Send email as you | Sending the briefing |
| Triggers | The regular check for a new export |
| Your email address | Knowing where to send it |

## 5. Turn on the buttons

1. **Deploy → New deployment**, then the gear next to "Select type" → **Web app**.
2. **Execute as: Me**, **Who has access: Only myself**, then **Deploy**.

"Only myself" means Google asks for your sign-in before a button page opens, so nobody
else can log tags for you.

## 6. Test

Choose **sendNow** and click **Run**. The briefing for your latest export arrives within a
minute. Tap a button in it to check the confirmation page opens.

From then on, each new export produces one email within about 15 minutes.

## Updating
Replace the contents of `Code.gs` with the new `dist/Code.gs` (keep your settings block),
save, then **Deploy → Manage deployments → edit → Version: New version → Deploy**.

## Turning it off
In the script's **Triggers** page (clock icon), delete the `checkForExport` trigger.

## Troubleshooting

| What you see | What to do |
|---|---|
| `No Drive folder named "HealthConnect" found` | Set `folderName` to your export folder's name and run setup again |
| "No verdict today" emails | Your sleep ended after the export ran; move the export later on the phone |
| "No export today" email | Check the phone's Scheduled export is still on |
| "Heart-rate data looks stale" | Check your watch is syncing to its app |
| Export over 40 MB warning | Health Connect keeps all history. Removing permissions for apps you don't use, or deleting their old data in Health Connect, keeps it smaller |
