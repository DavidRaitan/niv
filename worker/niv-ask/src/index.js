// POST { code, messages, max_tokens } -> { response, model, truncated }
// Only Niv (a Chrome extension) may call it, and only with a valid access code.
const MODEL = "@cf/google/gemma-4-26b-a4b-it";
const FALLBACK = "@cf/zai-org/glm-4.7-flash";
// Every AI call on the account goes through this AI Gateway, which has a $20/day
// spend limit (set in the Cloudflare dashboard). Past it, calls get a 429.
const GATEWAY = { gateway: { id: "ai-budget" } };
// Both models think before answering by default, and the thinking counts toward
// max_tokens: with 700 tokens they often spent all of it thinking and returned
// an empty answer (measured 2026-12-06). Ask needs a direct answer, so thinking is off.
const NO_THINKING = { chat_template_kwargs: { enable_thinking: false } };
const CONTINUE = "Continue exactly where you stopped. Do not repeat anything.";

const HEADERS = origin => ({
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
});
const reply = (body, status = 200, origin = "*") =>
  new Response(JSON.stringify(body), { status, headers: HEADERS(origin) });

function answerOf(result) {
  const choice = result?.choices?.[0];
  const text = choice?.message?.content ?? result?.response ?? "";
  return { text: typeof text === "string" ? text.trim() : "", cut: choice?.finish_reason === "length" };
}

// One model: answer, and if it ran out of room mid-answer, ask it once to go on.
async function ask(env, model, messages, max_tokens) {
  const first = answerOf(await env.AI.run(model, { messages, max_tokens, ...NO_THINKING }, GATEWAY));
  if (!first.text) throw new Error(`${model} returned no answer`);
  if (!first.cut) return { text: first.text, truncated: false };
  const more = answerOf(await env.AI.run(model, {
    messages: [...messages, { role: "assistant", content: first.text }, { role: "user", content: CONTINUE }],
    max_tokens: 600,
    ...NO_THINKING
  }, GATEWAY).catch(() => null));
  const joiner = /\s$/.test(first.text) || /^[\s.,;:!?)]/.test(more.text) ? "" : " ";
  return { text: first.text + (more.text ? joiner + more.text : ""), truncated: !more.text || more.cut };
}

async function answer(env, messages, max_tokens) {
  try {
    return { ...(await ask(env, MODEL, messages, max_tokens)), model: MODEL };
  } catch (error) {
    if (/neuron|limit|quota|429/i.test(String(error))) return { error: "daily limit", status: 429 };
    try {
      const shorter = messages.map(m => (m.role === "system" ? { ...m, content: m.content.slice(0, 14000) } : m));
      return { ...(await ask(env, FALLBACK, shorter, max_tokens)), model: FALLBACK };
    } catch (second) {
      if (/neuron|limit|quota|429/i.test(String(second))) return { error: "daily limit", status: 429 };
      return { error: String(second.message || second).slice(0, 200), status: 502 };
    }
  }
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const allowed = !origin || origin.startsWith("chrome-extension://") ? origin || "*" : "null";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS(allowed) });
    if (request.method !== "POST" || allowed === "null") return reply({ error: "not allowed" }, 403, allowed);

    const body = await request.json().catch(() => null);
    const codes = String(env.NIV_CODES || "").split(",").map(code => code.trim()).filter(Boolean);
    if (!body || !codes.includes(String(body.code || "").trim())) return reply({ error: "bad code" }, 401, allowed);

    const messages = (Array.isArray(body.messages) ? body.messages : [])
      .filter(m => m && /^(system|user|assistant)$/.test(m.role))
      .slice(-10)
      .map(m => ({ role: m.role, content: String(m.content || "").slice(0, m.role === "system" ? 30000 : 4000) }));
    if (!messages.length) return reply({ error: "no question" }, 400, allowed);
    const max_tokens = Math.max(256, Math.min(Number(body.max_tokens) || 1200, 2000));

    // The answer can take 10-40 s. Chrome stops an extension's background
    // worker when a fetch response takes over 30 s, so the response starts at
    // once and a space is sent every 5 s until the JSON is ready (JSON allows
    // leading spaces). Errors found later are in the body: { error, status }.
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    writer.write(encoder.encode(" ")).catch(() => {});
    const beat = setInterval(() => writer.write(encoder.encode(" ")).catch(() => {}), 5000);
    ctx.waitUntil((async () => {
      let result;
      try {
        result = await answer(env, messages, max_tokens);
      } catch (error) {
        result = { error: String(error.message || error).slice(0, 200), status: 502 };
      }
      clearInterval(beat);
      const out = result.error ? result : { response: result.text, model: result.model, truncated: result.truncated };
      await writer.write(encoder.encode(JSON.stringify(out))).catch(() => {});
      await writer.close().catch(() => {});
    })());
    return new Response(readable, { status: 200, headers: HEADERS(allowed) });
  }
};
