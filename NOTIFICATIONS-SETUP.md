# Calibur — Phone Push Notifications Setup

Calibur now supports **real push notifications** on Android and iPhone via Web Push.
The app code is done; you just need to create push keys and set them on Netlify, then deploy.

## What was added
- `manifest.webmanifest` + `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` — makes Calibur installable (a PWA). **Required for iPhone push.**
- `sw.js` — service worker that displays notifications and handles taps.
- Netlify functions:
  - `vapid-key` — gives the browser the public key to subscribe.
  - `save-subscription` — stores each device's subscription (uses Netlify Blobs).
  - `send-push` — sends a notification to everyone (also used for the in-app "Send a test").
  - `daily-reminder` — scheduled function that sends a daily reminder (default 14:00 UTC; edit the cron in the file).
- `package.json` — adds `web-push` and `@netlify/blobs` (Netlify installs these on deploy).
- In-app: **Settings → Notifications & Reminders** with a "Turn On Reminders" button.

## One-time setup (≈5 min)

### 1. Generate VAPID keys
On your computer with Node installed:
```
npx web-push generate-vapid-keys
```
You'll get a **Public Key** and a **Private Key**.

### 2. Add them to Netlify
In your Netlify site → **Site configuration → Environment variables**, add:
| Name | Value |
|------|-------|
| `VAPID_PUBLIC_KEY`  | (the public key) |
| `VAPID_PRIVATE_KEY` | (the private key) |
| `VAPID_SUBJECT`     | `mailto:you@youremail.com` |

(You should already have `GROQ_API_KEY` from the AI setup.)

### 3. Deploy
Push/upload the project. Netlify will install the npm packages and publish the functions automatically. Make sure **Netlify Blobs** is enabled (it is by default on current Netlify accounts).

## Using it
- **Android (Chrome):** Open the site → Settings → Notifications → **Turn On Reminders** → Allow. Done.
- **iPhone (Safari):** First tap **Share → Add to Home Screen**, then open Calibur from the home screen → Settings → Notifications → **Turn On Reminders** → Allow. (Apple requires the home-screen install; web push does not work in a normal Safari tab, and is unavailable for iOS users in the EU.)
- Tap **Send a Test Notification** to confirm it works.

## Reminder types (per-device toggles)
In **Settings → Notifications**, once reminders are on, the user can toggle each type:
- **Daily check-in** — a daily nudge to clear quests.
- **Workout rest timer** — a local notification when the rest timer ends (fires on-device; best when the app is backgrounded — phone JS timers may pause if the app is fully closed).
- **Streak at risk** — pushed when no workout has been logged for 3+ days.
- **Progress photo** — weekly, on a day the user picks (defaults to Sunday).

These prefs (and the last-workout time) are synced to the server with the push subscription, and the scheduled `daily-reminder` function picks the right message per device (streak-risk > photo day > daily check-in).

## Sending notifications
- **Automatic daily:** the `daily-reminder` scheduled function runs once a day (default 14:00 UTC) and sends each device the appropriate reminder based on its saved prefs. Change the time via `export const config = { schedule: "0 14 * * *" }` (UTC) in `netlify/functions/daily-reminder.mjs`. Note: the per-user weekday for the photo reminder is evaluated in UTC.
- **Manual / custom / test:** visit
  `https://YOURSITE.netlify.app/.netlify/functions/send-push?title=Calibur&body=Your%20message`
  (also powers the in-app "Send a test notification" button).

## Notes
- Subscriptions are stored in Netlify Blobs keyed per device; dead ones are pruned automatically when a send fails.
- Notifications only fire from the deployed Netlify site, not when opening the file locally.
