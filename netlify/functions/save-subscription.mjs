// Stores a browser's push subscription so the server can notify it later.
import { getStore } from "@netlify/blobs";

const cors = {
  "content-type": "application/json",
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "POST, OPTIONS"
};
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: cors });
const keyFor = (endpoint) => Buffer.from(endpoint).toString("base64").replace(/[^a-z0-9]/gi, "").slice(-60);

export default async (req) => {
  if (req.method === "OPTIONS") return new Response("", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let body = {};
  try { body = await req.json(); } catch (e) {}
  const sub = body.sub;
  if (!sub || !sub.endpoint) return json({ error: "missing subscription" }, 400);
  try {
    const store = getStore("push-subs");
    await store.setJSON(keyFor(sub.endpoint), {
      sub,
      user: body.user || null,
      prefs: body.prefs || null,
      lastWorkoutTs: +body.lastWorkoutTs || 0,
      ts: Date.now()
    });
    return json({ ok: true });
  } catch (e) {
    return json({ error: String(e.message || e) }, 500);
  }
};
