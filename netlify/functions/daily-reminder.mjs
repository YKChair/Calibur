// Scheduled daily reminder — sends each device the right nudge based on its saved prefs:
//  - streak at risk (no workout in 3+ days)  → highest priority
//  - progress photo (on the user's chosen weekday)
//  - daily check-in
// Adjust the cron in `config` below (UTC). Runs once per day.
import { getStore } from "@netlify/blobs";
import webpush from "web-push";

const DAY = 86400000;

export default async () => {
  const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return resp({ error: "VAPID keys not set" }, 500);
  webpush.setVapidDetails("mailto:" + (process.env.VAPID_SUBJECT || "admin@calibur.app"), pub, priv);

  const store = getStore("push-subs");
  const { blobs } = await store.list();
  const dow = new Date().getUTCDay();   // 0 = Sunday
  let sent = 0, removed = 0, skipped = 0;

  for (const b of blobs) {
    const rec = await store.get(b.key, { type: "json" });
    if (!rec || !rec.sub) continue;
    const p = rec.prefs || { dailyReminder: true, streakRisk: true, progressPhoto: true, photoDay: 0 };

    let title = "Calibur", body = null;
    if (p.streakRisk && rec.lastWorkoutTs && (Date.now() - rec.lastWorkoutTs) >= 3 * DAY) {
      body = "🔥 Your workout streak is about to end — log a workout today to keep it alive.";
    } else if (p.progressPhoto && dow === (p.photoDay ?? 0)) {
      body = "📸 Progress photo day — snap one to track how far you've come.";
    } else if (p.dailyReminder) {
      body = "💪 Time to train — clear today's quests and keep the momentum.";
    }
    if (!body) { skipped++; continue; }

    try {
      await webpush.sendNotification(rec.sub, JSON.stringify({ title, body, url: "/" }));
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) { await store.delete(b.key); removed++; }
    }
  }
  return resp({ ok: true, sent, removed, skipped, total: blobs.length });
};

function resp(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
}

// Runs daily at 14:00 UTC. Change as you like (min hour day month weekday, UTC).
export const config = { schedule: "0 14 * * *" };
