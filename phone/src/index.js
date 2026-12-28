// niv-read: Niv for iPhone. One Worker serves the reader page (static assets
// in ../public), the article extractor and the speech endpoint.
//   GET  /                     home page (paste a link)
//   GET  /read?url=<link>      the reader page (the page itself calls the API)
//   GET  /api/article?url=     JSON article or {error}
//   POST /api/tts {text, voice, rate}   audio/mpeg, or JSON {error} with 4xx/5xx
// No accounts, no tracking, nothing stored except Cloudflare's edge cache.
import { extractArticle, FetchError } from "./extract.js";
import { synthesize, pickVoice, rateFor, TtsError, MAX_TEXT } from "./tts.js";

const CACHE_VERSION = 4; // bump when extraction changes

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer"
};

const PAGE_HEADERS = {
  ...SECURITY_HEADERS,
  "Content-Security-Policy": "default-src 'self'; img-src * data: blob:; media-src 'self' blob: data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()"
};

const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS, ...extra }
});

// The link may arrive URL-encoded (from the Shortcut) or raw (pasted by hand,
// "?url=https://a.com/x?b=1&c=2"): take everything after "url=" when it
// looks raw, so the link's own "&" parts are kept.
export function linkFromRequest(requestUrl) {
  const url = new URL(requestUrl);
  const raw = url.search.match(/[?&]url=(.*)$/s)?.[1] || "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return firstLink(url.searchParams.get("url") || "");
}

// The Share menu can hand over a whole message ("Look at this https://a.com/x 🙏")
// instead of a bare link: keep only the first http(s) link in it.
export function firstLink(text) {
  const found = String(text).match(/https?:\/\/[^\s<>"'“”‘’]+/i)?.[0];
  return found ? found.replace(/[).,!?;:]+$/, "") : String(text).trim();
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function handleArticle(request, ctx) {
  const link = linkFromRequest(request.url);
  if (!link) return json({ error: "bad-url", message: "Add ?url= with a link." }, 400);
  const cache = caches.default;
  const key = new Request(`https://niv-read.cache/article?v=${CACHE_VERSION}&u=${await sha256Hex(link)}`);
  const hit = await cache.match(key);
  if (hit) return hit;
  try {
    const article = await extractArticle(link);
    if (article.error) return json(article, 422, { "Cache-Control": "public, max-age=300" });
    const response = json(article, 200, { "Cache-Control": "public, max-age=900" });
    ctx.waitUntil(cache.put(key, response.clone()));
    return response;
  } catch (error) {
    if (error instanceof FetchError) {
      const status = error.code === "bad-url" || error.code === "blocked" ? 400 : 502;
      return json({ error: error.code, message: error.message }, status);
    }
    return json({ error: "server-error", message: "Something went wrong reading that page." }, 500);
  }
}

async function handleTts(request, ctx) {
  // Only this site's own page (or a tool with no Origin, like curl) may use the voices.
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return json({ error: "forbidden" }, 403);
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad-request", message: "Send JSON {text, voice, rate}." }, 400); }
  const text = String(body?.text || "").replace(/\s+/g, " ").trim();
  if (!text) return json({ error: "no-text" }, 400);
  if (text.length > MAX_TEXT) return json({ error: "too-long", message: `At most ${MAX_TEXT} characters per call.` }, 413);
  const { voice, language } = pickVoice(text, body?.voice || "auto");
  const rate = rateFor(body?.rate);

  const cache = caches.default;
  const key = new Request(`https://niv-read.cache/tts?k=${await sha256Hex(`${voice}|${rate}|${text}`)}`);
  const hit = await cache.match(key);
  if (hit) return hit;

  // Microsoft's Hebrew voices are slow (6-18 s) and drop about half the
  // connections after ~3 s, so Hebrew sends two requests at once and keeps the
  // first that works. Tries that failed fast are retried: a reader is waiting.
  let audio, lastError;
  const started = Date.now();
  const log = [];
  const parallel = language === "he-IL" ? 2 : 1;
  const once = async () => {
    const t0 = Date.now();
    try { const a = await synthesize(text, { voice, language, rate, timeoutMs: 22000 }); log.push(`ok:${Date.now() - t0}`); return a; }
    catch (error) { lastError = error; log.push(`${error.code || "err"}:${Date.now() - t0}`); throw error; }
  };
  for (let round = 0; round < 3 && !audio; round++) {
    if (round && Date.now() - started > 12000) break;
    try { audio = await Promise.any(Array.from({ length: parallel }, once)); } catch { /* all failed */ }
  }
  if (!audio) {
    const code = lastError instanceof TtsError ? lastError.code : "voice-failed";
    return json({ error: code, message: lastError?.message || "The voice service failed.", fallback: "speechSynthesis", tries: log.join(",") }, 503);
  }
  const response = new Response(audio, {
    headers: {
      "Content-Type": "audio/mpeg",
      "Content-Length": String(audio.byteLength),
      "Cache-Control": "public, max-age=86400",
      "X-Niv-Voice": voice,
      "X-Niv-Tries": log.join(","),
      ...SECURITY_HEADERS
    }
  });
  ctx.waitUntil(cache.put(key, response.clone()));
  return response;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/api/article" && request.method === "GET") return handleArticle(request, ctx);
    if (path === "/api/tts") {
      if (request.method !== "POST") return json({ error: "method" }, 405, { Allow: "POST" });
      return handleTts(request, ctx);
    }
    if (path.startsWith("/api/")) return json({ error: "not-found" }, 404);
    if (path === "/read" || path === "/read/") {
      // The same page as home; app.js sees ?url= and opens the article.
      const page = await env.ASSETS.fetch(new Request(new URL("/", url), request));
      const response = new Response(page.body, page);
      for (const [k, v] of Object.entries(PAGE_HEADERS)) response.headers.set(k, v);
      return response;
    }
    return env.ASSETS.fetch(request);
  }
};
