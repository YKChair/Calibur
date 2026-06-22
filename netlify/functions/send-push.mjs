// Sends a push to every stored subscription. Call manually for testing:
//   /.netlify/functions/send-push?title=Calibur&body=Time%20to%20train
// Prunes dead subscriptions automatically.
import { getStore } from "@netlify/blobs";
import webpush from "web-push";

const cors = { "content-type": "application/json", "access-control-allow-origin": "*" };
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: cors });

export async function broadcast(title, body, url = "/") {
  const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) throw new Error("VAPID keys not set");
  webpush.setVapidDetails("mailto:" + (process.env.VAPID_SUBJECT || "admin@calibur.app"), pub, priv);
  const store = getStore("push-subs");
  const { blobs } = await store.list();
  const payload = JSON.stringify({ title, body, url });
  let sent = 0, removed = 0;
  for (const b of blobs) {
    const rec = await store.get(b.key, { type: "json" });
    if (!rec || !rec.sub) continue;
    try { await webpush.sendNotification(rec.sub, payload); sent++; }
    catch (e) { if (e.statusCode === 404 || e.statusCode === 410) { await store.delete(b.key); removed++; } }
  }
  return { sent, removed, total: blobs.length };
}

export default async (req) => {
  try {
    const u = new URL(req.url);
    const title = u.searchParams.get("title") || "Calibur";
    const body = u.searchParams.get("body") || "Time to train. 💪";
    const res = await broadcast(title, body);
    return json({ ok: true, ...res });
  } catch (e) {
    return json({ error: String(e.message || e) }, 500);
  }
};
