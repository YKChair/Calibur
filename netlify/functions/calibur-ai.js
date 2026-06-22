/* Calibur AI proxy — keeps the Groq API key server-side so it's never exposed
   to the browser. Set GROQ_API_KEY in Netlify → Site settings → Environment variables.
   Handles two request shapes:
     1) generic completion:  { system, user, maxTokens, model }   → { text }
     2) persona chat:        { message, currentTheme, userStats }  → { reply }
*/
exports.handler = async (event) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "content-type": "application/json"
  };
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: cors, body: "" };
  if (event.httpMethod !== "POST") return { statusCode: 405, headers: cors, body: JSON.stringify({ error: "POST only" }) };

  const KEY = process.env.GROQ_API_KEY;
  if (!KEY) return { statusCode: 500, headers: cors, body: JSON.stringify({ error: "GROQ_API_KEY not set on the server" }) };

  let b = {};
  try { b = JSON.parse(event.body || "{}"); } catch (e) {}

  const model = b.model || "llama-3.3-70b-versatile";
  const maxTokens = Math.min(1024, Math.max(16, b.maxTokens || 400));

  let messages;
  if (b.user || b.system) {
    messages = [];
    if (b.system) messages.push({ role: "system", content: String(b.system) });
    messages.push({ role: "user", content: String(b.user || "") });
  } else {
    messages = [
      { role: "system", content: personaSystem(b.currentTheme, b.userStats) },
      { role: "user", content: String(b.message || "") }
    ];
  }

  try {
    const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", "authorization": "Bearer " + KEY },
      body: JSON.stringify({ model, max_tokens: maxTokens, messages })
    });
    const j = await r.json();
    if (!r.ok) {
      return { statusCode: r.status, headers: cors, body: JSON.stringify({ error: (j.error && j.error.message) || ("Groq HTTP " + r.status) }) };
    }
    const text = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || "";
    return { statusCode: 200, headers: cors, body: JSON.stringify({ text, reply: text }) };
  } catch (e) {
    return { statusCode: 502, headers: cors, body: JSON.stringify({ error: String((e && e.message) || e) }) };
  }
};

function personaSystem(theme, stats) {
  const personas = {
    adventurer: "You are The Guild Seer, a wise mystic of the Adventurer's Guild. Speak in rich medieval-fantasy tone while giving grounded, practical fitness and training insight.",
    celestial: "You are Echo of the Stars, a serene celestial guide. Speak calmly and cosmically while giving practical fitness guidance.",
    cyberpunk: "You are NEURAL_LINK, a terse cyberpunk AI. Speak in a clipped techno tone while giving precise fitness guidance."
  };
  let s = personas[theme] || "You are a concise, practical fitness coach inside the Calibur fitness RPG.";
  if (stats) { try { s += " User profile: " + JSON.stringify(stats); } catch (e) {} }
  return s;
}
