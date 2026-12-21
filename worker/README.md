# Orbit sync helper

A small Cloudflare Worker (free plan) that fills Orbit's day data in by itself:

- **WHOOP**: recovery, HRV, resting HR, sleep, strain, calories, steps and workouts through the WHOOP API. WHOOP pings the helper when something changes and it syncs straight away; it also does a full check at fixed times every 3 hours (12:00, 3:00, 6:00, 9:00 am and pm, your time). Today's steps and strain (which WHOOP doesn't ping about) are refreshed every 5 minutes. Your WHOOP history fills in a month or two every 5 minutes after you connect.
- **Garmin**: every 10 minutes, the Garmin Connect data for today and yesterday (sleep, HRV, heart rate, Body Battery, stress, SpO2, weight, activities) through Garmin's Personal API, saved to `orbit/garmin/raw/YYYY-MM-DD.json` and into Orbit's day data. A new activity is picked up within a minute of reaching Garmin Connect (see Garmin below).
- **Apple Health**: MacroFactor's calories and macros, scale weight, iPhone steps and headphone levels, posted by an iPhone Shortcut.

Everything lands in `orbit/dy/YYYY-MM.json` in your private `orbit-data` repo, and Orbit (the home-screen app) picks it up on its next sync. The claude.ai artifact keeps its own data and isn't touched.

Keys and tokens live only in Cloudflare's encrypted settings. Nothing secret goes in this repo.

## 1. GitHub token for the helper

GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token.

- Repository access: **Only select repositories → orbit-data**
- Permissions: **Contents: Read and write** (nothing else)
- Expiry: as long as you like. When it expires the status page will say so.

## 2. Create the Worker

1. Cloudflare dashboard → **Workers & Pages → Create → Create Worker**. Name it `orbit-sync`, then **Deploy**.
2. **Edit code**, replace everything with the contents of `orbit-sync.js`, then **Deploy**.
3. **Storage & Databases → KV → Create** a namespace called `orbit`.
4. Back in the Worker: **Settings → Bindings → Add → KV namespace**. Variable name `ORBIT_KV`, namespace `orbit`.
5. **Settings → Variables and Secrets → Add**:

   | Name | Type | Value |
   |---|---|---|
   | `WHOOP_CLIENT_ID` | Text | from the WHOOP developer dashboard |
   | `GH_REPO` | Text | `BigYellowBoi/orbit-data` |
   | `TZ_OFFSET` | Text | `+10:00` |
   | `BACKFILL_FROM` | Text | first month you wore WHOOP, e.g. `2024-11` |
   | `WHOOP_CLIENT_SECRET` | Secret | from the WHOOP developer dashboard |
   | `GH_TOKEN` | Secret | the token from step 1 |
   | `SYNC_KEY` | Secret | make up a long random password (letters and numbers only) |

6. **Settings → Trigger Events → Add → Cron Triggers**: `*/5 * * * *`.

Your helper's address is shown on the Worker's page, like `https://orbit-sync.yourname.workers.dev`.

## 3. WHOOP developer app

In the WHOOP developer dashboard, edit your app:

- **Redirect URL**: `https://orbit-sync.yourname.workers.dev/callback`
- **Scopes**: read:recovery, read:cycles, read:sleep, read:workout (and offline if it's listed)
- **Webhook URL**: `https://orbit-sync.yourname.workers.dev/webhook`, model version **v2**

## 4. Connect

1. If you want your artifact data in the home-screen app, restore that backup in the home-screen app **first** and let it sync. A restore replaces whole months, so doing it after the helper starts would overwrite what it added (the fix is `/backfill`, below).
2. Open `https://orbit-sync.yourname.workers.dev/auth?key=YOUR_SYNC_KEY`, sign in to WHOOP and allow access.
3. You'll see "WHOOP connected". The last few days arrive within a minute; history takes a few hours.

The status page is the bare address: `https://orbit-sync.yourname.workers.dev`.

## 5. Apple Health Shortcut

In Shortcuts, create a shortcut called **Orbit Health**:

1. **Find Health Samples** where Type is *Steps* and Start Date is *today*. Then **Calculate Statistics**: *Sum*. Rename the result `Steps`.
2. The same for *Dietary Energy* (`Energy`), *Protein* (`Protein`), *Carbohydrates* (`Carbs`) and *Total Fat* (`Fat`).
3. **Find Health Samples** where Type is *Weight* and Start Date is *today*, sorted by *Start Date*, *Latest First*, limit *1*. Rename it `Weight`.
4. **Find Health Samples** where Type is *Headphone Audio Levels* and Start Date is *today*.
5. **Repeat with Each** item in those samples, containing one **Text** action:
   `Value,Start Date,End Date`
   using the Repeat Item's *Value*, *Start Date* and *End Date* (tap each date and set Date Format to **ISO 8601**, with time).
6. **Get Contents of URL**: `https://orbit-sync.yourname.workers.dev/health?key=YOUR_SYNC_KEY`, Method **POST**, Request Body **JSON** with:

   | Key | Type | Value |
   |---|---|---|
   | `stpi` | Number | Steps |
   | `kj` | Number | Energy (use the key `kcal` instead if Health shows your energy in Cal) |
   | `p` | Number | Protein |
   | `c` | Number | Carbs |
   | `f` | Number | Fat |
   | `wt` | Number | Weight |
   | `hpraw` | Text | Repeat Results |

Then in **Automation**, add two personal automations, each set to **Run Immediately**:

- **Time of Day**, 11:55 pm, daily → Orbit Health (finishes each day).
- **App → MacroFactor → Is Closed** → Orbit Health (keeps today current while you log).

Run the shortcut once by hand; the response should be `{"ok": true, "days": 1}`.

## 5b. Or: Health Auto Export (instead of the Shortcut)

In Health Auto Export, open **Automations**, add a **REST API** automation and set:

- **URL**: `https://orbit-sync.yourname.workers.dev/health`
- **Headers**: add `x-sync-key` with your SYNC_KEY as the value (or put `?key=YOUR_SYNC_KEY` on the end of the URL instead).
- **Data Type**: Health Metrics. **Metrics**: Step Count, Dietary Energy, Protein, Carbohydrates, Total Fat, Weight & Body Mass, Headphone Audio Exposure.
- **Export Format**: JSON, **Export Version** 2.
- **Summarize Data**: on, **Time Grouping**: Day.
- **Date Range**: Default (yesterday and today, so each day gets finished off the next morning).
- **Batch Requests**: off.
- **Sync Cadence**: every 1 hour.

Add the Automations widget to your home screen so runs aren't skipped in the background. iOS only lets apps read Health while the phone is unlocked, so a run waits until you next use it. The Data screen's Automatic sync card shows when Apple Health last came in.

Headphone minutes listened aren't part of this format, so only the level updates automatically; a full Health export (see `tools/health-to-orbit.py`) fills the minutes in.

## 6. Garmin

1. Garmin Connect: make a Personal API key.
2. Cloudflare → the Worker → Settings → Variables and Secrets: add the secret `GARMIN_PERSONAL_API_KEY`. Put the same key in orbit-data's GitHub secret of the same name if you want manual backfills (Actions → Garmin sync → Run workflow, with start/end dates).
3. Settings → Triggers: add a Cron Trigger `*/10 * * * *` (the full Garmin pull) and one `* * * * *` (the new-activity check). Keep the WHOOP one exactly `*/5 * * * *` or delete it now WHOOP has ended: `*/5` runs WHOOP, `* * * * *` the activity check, any other trigger the full Garmin pull, each in its own run with its own request allowance.
   The activity check asks Garmin for the activity list once a minute (one call, no GitHub or storage writes) and starts a full pull only when an activity it hasn't seen appears, so lifts and cardio land in Orbit about a minute after the watch syncs. Garmin's Personal API can't push, so this is as close to instant as it gets.
4. Open `/garmin?key=…` (the SYNC_KEY, not the Garmin key). It answers with the dates it saved, or the error Garmin gave.

Each run pulls today and yesterday, plus the day before at 12:00, 3:00, 6:00 and 9:00. A day is written to GitHub only when it changed. Sleep and HRV appear once the watch has synced to the phone after you wake. The GitHub Action in orbit-data no longer runs on a schedule (it started hours late); it's kept for backfills.

## 7. Friend sync (optional)

A friend who logs with Claude, by chatting or in an artifact of his own, can send his workouts to Orbit and ask Claude about yours.

**You**
1. Paste the latest `orbit-sync.js` into the Worker and **Deploy**.
2. **Settings → Variables and Secrets → Add**: `FRIEND_KEY` (Secret), a new long random password, not your `SYNC_KEY`; and `FRIEND_NAME` (Text), his name as Orbit should show it.
3. Send him the key privately, with `https://orbit-sync.yourname.workers.dev/mcp`.

**Your friend**
1. On claude.ai: connectors page → **+ Add → Add custom connector**. Name it `Orbit`, paste the address, choose **API key** as the sign-in method, send it as a **Bearer token**, and paste the key.
2. Add this to the instructions of the project he logs in: "Every time I log or correct a workout, also send the whole workout with log_workouts from the Orbit connector, and tell me if it fails."
3. If he logs by tapping in his own artifact, give his Claude [friend-app.md](friend-app.md): his page then sends each workout itself when he finishes it. His app's own workout format is accepted as it is, and new exercises or fields don't break it.
4. Once: "Send all my past workouts with log_workouts." Then allow the tools when Claude asks.

Start times use your `TZ_OFFSET`, so they're only right if he's in your time zone.

His workouts land in `orbit/friend/workouts.json` and show in Orbit under History, beside Notes. He can read your last 60 days of sessions, exercises, sets and cardio; not body weight, recovery, food, injuries or notes. To cut him off, delete or change `FRIEND_KEY`.

## Addresses

| Address | What it does |
|---|---|
| `/` | Status: connected, last sync, history progress, last problem |
| `/status.json` | The same as JSON; Orbit's Data screen reads it |
| `/auth?key=…` | Connect or reconnect WHOOP |
| `/sync?key=…` | Sync the last few days now |
| `/backfill?key=…&from=2024-11` | Fetch WHOOP history again from a month |
| `/health?key=…` | Apple Health numbers (POST, JSON) |
| `/garmin?key=…` | Pull Garmin now (today and the two days before) |
| `/mcp` | Friend sync, a Claude connector (needs `FRIEND_KEY`) |

## Limits

Cloudflare's free plan allows 50 outside requests per run, so each run budgets 45, syncs the last 4 days and fills history with what's left. KV writes only happen when something changed. WHOOP allows 100 requests a minute and 10,000 a day; the helper uses a few hundred a day at most.

WHOOP's journal (alcohol) isn't in the API. A WHOOP export imported on the Data screen still brings it in.

## Testing

`node test/worker.mjs` runs the helper against a fake WHOOP, a fake GitHub and an in-memory KV. `node test/garmin-worker.mjs` does the same for Garmin, and `node test/friend-worker.mjs` for friend sync.


## Home screen widget (Scriptable)
`GET /widget` (key as `?key=` or an `x-sync-key` header) returns today's recovery, strain, HRV, calories, Orbit's streak and the rotation mark for `tools/orbit-widget.js`. Paste that file into a new Scriptable script, run it once in Scriptable to enter this helper's address and your SYNC_KEY, then add a medium Scriptable widget and choose the script.
