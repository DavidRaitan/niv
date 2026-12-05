// POST { code, messages, max_tokens } -> { response }
// Only Niv (a Chrome extension) may call it, and only with a valid access code.
const MODEL = "@cf/google/gemma-4-26b-a4b-it";
const FALLBACK = "@cf/zai-org/glm-4.7-flash";
// Every AI call on the account goes through this AI Gateway, which has a $20/day
// spend limit (set in the Cloudflare dashboard). Past it, calls get a 429.
const GATEWAY = { gateway: { id: "ai-budget" } };

const reply = (body, status = 200, origin = "*") => new Response(JSON.stringify(body), {
  status,
  headers: {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  }
});

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = !origin || origin.startsWith("chrome-extension://") ? origin || "*" : "null";
    if (request.method === "OPTIONS") return reply({}, 204, allowed);
    if (request.method !== "POST" || allowed === "null") return reply({ error: "not allowed" }, 403, allowed);

    const body = await request.json().catch(() => null);
    const codes = String(env.NIV_CODES || "").split(",").map(code => code.trim()).filter(Boolean);
    if (!body || !codes.includes(String(body.code || "").trim())) return reply({ error: "bad code" }, 401, allowed);

    const messages = (Array.isArray(body.messages) ? body.messages : [])
      .filter(m => m && /^(system|user|assistant)$/.test(m.role))
      .slice(-10)
      .map(m => ({ role: m.role, content: String(m.content || "").slice(0, m.role === "system" ? 30000 : 4000) }));
    if (!messages.length) return reply({ error: "no question" }, 400, allowed);
    const max_tokens = Math.min(Number(body.max_tokens) || 700, 800);

    try {
      const result = await env.AI.run(MODEL, { messages, max_tokens }, GATEWAY);
      return reply({ response: result.response ?? result.choices?.[0]?.message?.content }, 200, allowed);
    } catch (error) {
      if (/neuron|limit|quota|429/i.test(String(error))) return reply({ error: "daily limit" }, 429, allowed);
      try {
        const shorter = messages.map(m => (m.role === "system" ? { ...m, content: m.content.slice(0, 14000) } : m));
        const result = await env.AI.run(FALLBACK, { messages: shorter, max_tokens }, GATEWAY);
        return reply({ response: result.response ?? result.choices?.[0]?.message?.content }, 200, allowed);
      } catch (second) {
        return reply({ error: String(second.message || second).slice(0, 200) }, 502, allowed);
      }
    }
  }
};
