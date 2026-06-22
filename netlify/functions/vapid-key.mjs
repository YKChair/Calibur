// Returns the public VAPID key so the browser can subscribe to push.
export default async () => new Response(
  JSON.stringify({ key: process.env.VAPID_PUBLIC_KEY || "" }),
  { headers: { "content-type": "application/json", "access-control-allow-origin": "*" } }
);
