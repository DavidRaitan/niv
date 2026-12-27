// Article extraction for Niv for iPhone: fetch a page safely, run Mozilla
// Readability on it (linkedom stands in for the browser DOM), and return a
// clean, sanitized article plus plain reading blocks.
import { parseHTML } from "linkedom";
import { Readability, isProbablyReaderable } from "@mozilla/readability";

const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 12000;
const MAX_REDIRECTS = 5;
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

export class FetchError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}

// ---- Which addresses may be fetched ----
function ipv4Private(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || a >= 224;
}
export function isBlockedHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".internal") || host.endsWith(".lan") || host.endsWith(".home.arpa")) return true;
  if (ipv4Private(host)) return true;
  // Any bare number form ("2130706433", "0x7f.1") is refused outright.
  if (/^[0-9.]+$/.test(host) && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  if (/^0x/i.test(host)) return true;
  if (host.includes(":")) { // IPv6
    if (host === "::" || host === "::1") return true;
    if (/^(fc|fd|fe8|fe9|fea|feb|ff)/.test(host)) return true;
    const mapped = host.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped && ipv4Private(mapped[1])) return true;
    if (/^::ffff:/.test(host)) return true;
  }
  return false;
}

export function checkUrl(raw) {
  let url;
  try { url = new URL(String(raw || "").trim()); } catch { throw new FetchError("bad-url", "That is not a link."); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new FetchError("bad-url", "Only http and https links can be read.");
  if (url.username || url.password) throw new FetchError("bad-url", "Links with a password cannot be read.");
  if (url.port && !["80", "443", "8080", "8443"].includes(url.port)) throw new FetchError("blocked", "That address cannot be read.");
  if (isBlockedHost(url.hostname)) throw new FetchError("blocked", "That address cannot be read.");
  url.hash = "";
  return url;
}

// ---- Fetch with redirects checked at every hop, a time limit and a size limit ----
export async function fetchPage(rawUrl) {
  let url = checkUrl(rawUrl);
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; ; hop++) {
    let response;
    try {
      response = await fetch(url.toString(), {
        redirect: "manual",
        signal,
        headers: {
          "User-Agent": USER_AGENT,
          "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
          "Accept-Language": "en-US,en;q=0.9,he;q=0.8,es;q=0.7"
        }
      });
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") throw new FetchError("timeout", "The page took too long to load.");
      throw new FetchError("fetch-failed", "Could not open that page.");
    }
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
      if (hop >= MAX_REDIRECTS) throw new FetchError("fetch-failed", "Too many redirects.");
      url = checkUrl(new URL(response.headers.get("location"), url).toString());
      continue;
    }
    if ([401, 403, 419, 429, 451, 503].includes(response.status)) throw new FetchError("site-refused", `This site didn't let Niv open the page (${response.status}).`);
    if (response.status === 404 || response.status === 410) throw new FetchError("not-found", "That page doesn't exist (404).");
    if (!response.ok) throw new FetchError("fetch-failed", `The site answered ${response.status}.`);
    const type = (response.headers.get("content-type") || "").toLowerCase();
    if (type && !type.includes("html") && !type.includes("xml") && !type.startsWith("text/")) {
      throw new FetchError("not-html", "That link is not a web page.");
    }
    const declared = Number(response.headers.get("content-length") || 0);
    if (declared > MAX_BYTES) throw new FetchError("too-big", "That page is too big.");
    const bytes = await readLimited(response, signal);
    return { url, html: decode(bytes, type) };
  }
}

async function readLimited(response) {
  const reader = response.body.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    let step;
    try { step = await reader.read(); } catch { throw new FetchError("timeout", "The page took too long to load."); }
    if (step.done) break;
    total += step.value.byteLength;
    if (total > MAX_BYTES) { try { reader.cancel(); } catch { /* ignore */ } throw new FetchError("too-big", "That page is too big."); }
    parts.push(step.value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.byteLength; }
  return out;
}

function decode(bytes, contentType) {
  let charset = (contentType.match(/charset=["']?([\w-]+)/i) || [])[1];
  if (!charset) {
    const head = new TextDecoder("latin1").decode(bytes.slice(0, 4096));
    charset = (head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1];
  }
  try { return new TextDecoder(charset || "utf-8").decode(bytes); } catch { return new TextDecoder("utf-8").decode(bytes); }
}

// ---- Language ----
export function detectLanguage(text) {
  const sample = String(text || "").slice(0, 20000);
  const hebrew = (sample.match(/[\u0590-\u05FF]/g) || []).length;
  const latin = (sample.match(/[A-Za-z\u00C0-\u024F]/g) || []).length;
  if (hebrew > latin * 0.5 && hebrew > 20) return "he";
  const spanish = (sample.match(/\b(el|la|los|las|que|de|del|y|en|por|para|una|con|es|se|no)\b/gi) || []).length;
  const english = (sample.match(/\b(the|and|of|to|in|is|that|for|it|with|was|on|as|are|this)\b/gi) || []).length;
  if (/[ñ¿¡áéíóú]/i.test(sample) && spanish > english) return "es";
  return "en";
}

// ---- Sanitize ----
const DROP = "script,style,noscript,iframe,frame,frameset,object,embed,applet,form,input,button,select,textarea,link,meta,base,svg,canvas,video,audio,template,dialog";
const KEEP_ATTRS = new Set(["href", "src", "alt", "title", "colspan", "rowspan", "dir", "lang", "width", "height"]);

function absolute(value, base) {
  try {
    const url = new URL(value, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch { return null; }
}
function bestFromSrcset(srcset) {
  let best = null, bestW = -1;
  for (const part of String(srcset).split(",")) {
    const [u, d] = part.trim().split(/\s+/);
    if (!u) continue;
    const w = parseFloat(d) || 1;
    if (w > bestW) { best = u; bestW = w; }
  }
  return best;
}

export function sanitize(root, base) {
  for (const el of [...root.querySelectorAll(DROP)]) el.remove();
  for (const el of [...root.querySelectorAll("*")]) {
    const tag = el.tagName.toLowerCase();
    if (tag === "img") {
      const src = el.getAttribute("src");
      const lazy = el.getAttribute("data-src") || el.getAttribute("data-lazy-src") || el.getAttribute("data-original");
      const set = el.getAttribute("srcset") || el.getAttribute("data-srcset");
      let pick = (!src || src.startsWith("data:")) ? (lazy || (set && bestFromSrcset(set))) : src;
      pick = pick ? absolute(pick, base) : null;
      if (!pick) { el.remove(); continue; }
      el.setAttribute("src", pick);
    }
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (!KEEP_ATTRS.has(name)) { el.removeAttribute(attr.name); continue; }
      if (name === "href") {
        const href = absolute(attr.value, base);
        if (href) el.setAttribute("href", href); else el.removeAttribute("href");
      }
    }
    if (tag === "a" && el.getAttribute("href")) { el.setAttribute("rel", "noopener noreferrer nofollow"); el.setAttribute("target", "_blank"); }
    if (tag === "img") { el.setAttribute("loading", "lazy"); el.setAttribute("decoding", "async"); el.setAttribute("referrerpolicy", "no-referrer"); }
  }
}

// ---- Blocks: what the page shows and reads ----
const clean = text => String(text || "").replace(/[\u00AD\u200B\u200E\u200F\u24D8\u24BE]/g, "").replace(/\(\s*(האזנה|listen)\s*\)/gi, "").replace(/\s+/g, " ").trim();

const JUNK = /^(comments?|תגובות|share|שתפו|advertisement|פרסומת|related( articles)?|read more|קראו עוד|כתבות נוספות|more stories|sign up|subscribe)$/i;

export function toBlocks(root) {
  const blocks = [];
  const walk = node => {
    for (const el of node.children || []) {
      const tag = el.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) { const t = clean(el.textContent); if (t) blocks.push({ type: "h", text: t }); continue; }
      if (tag === "p") {
        for (const img of el.querySelectorAll("img")) pushImage(img);
        const t = clean(el.textContent); if (t) blocks.push({ type: "p", text: t });
        continue;
      }
      if (tag === "li") {
        if (el.querySelector("p,ul,ol,h1,h2,h3,h4,blockquote")) { walk(el); continue; }
        const t = clean(el.textContent); if (t) blocks.push({ type: "li", text: t });
        continue;
      }
      if (tag === "blockquote") {
        const t = clean(el.textContent); if (t) blocks.push({ type: "quote", text: t });
        continue;
      }
      if (tag === "img") { pushImage(el); continue; }
      if (tag === "pre") { const t = clean(el.textContent); if (t) blocks.push({ type: "p", text: t }); continue; }
      if (tag === "figure") {
        for (const img of el.querySelectorAll("img")) pushImage(img);
        const cap = el.querySelector("figcaption");
        if (cap) { const t = clean(cap.textContent); if (t) blocks.push({ type: "caption", text: t }); }
        continue;
      }
      if (tag === "table") continue; // tables read badly aloud; they stay in html
      if (el.children.length) {
        walk(el);
      } else {
        const t = clean(el.textContent);
        if (t && t.length > 1 && ["div", "section", "article", "span", "main"].includes(tag)) blocks.push({ type: "p", text: t });
      }
    }
  };
  const seenImages = new Set();
  function pushImage(img) {
    const src = img.getAttribute("src");
    if (!src || seenImages.has(src)) return;
    const w = Number(img.getAttribute("width") || 0), h = Number(img.getAttribute("height") || 0);
    if ((w && w < 48) || (h && h < 48)) return; // icons and tracking pixels
    seenImages.add(src);
    blocks.push({ type: "img", src, alt: clean(img.getAttribute("alt")) });
  }
  walk(root);
  // Drop exact repeats next to each other (some sites repeat the deck), site
  // furniture words, and headings left with nothing under them.
  const kept = blocks.filter((b, i) => !(i && b.text && blocks[i - 1].text === b.text) && !(b.text && JUNK.test(b.text)));
  return kept.filter((b, i) => b.type !== "h" || (kept[i + 1] && kept[i + 1].type !== "h"));
}

const PRE_CLEAN = [
  "sup.reference", "sup.noprint", ".mw-editsection", ".mw-jump-link", ".hatnote", ".dablink", ".navbox", ".vertical-navbox",
  ".metadata", ".noprint", ".mw-references-wrap", "ol.references", ".reflist", ".refbegin", ".footnotes", ".footnote-ref",
  ".sidebar", ".shortdescription", ".ambox", ".sistersitebox", "#toc", ".toc", "[role=navigation]", "[aria-hidden=true]",
  ".share", ".social", ".newsletter", ".related", ".advert", ".ad", "[class*=sponsor]"
].join(",");

// ---- Whole job ----
export async function extractArticle(rawUrl) {
  const { url, html } = await fetchPage(rawUrl);
  return extractFromHtml(html, url);
}

export function extractFromHtml(html, url) {
  const base = String(url);
  const { document } = parseHTML(html);
  const readerable = (() => { try { return isProbablyReaderable(document, { minContentLength: 120, minScore: 20 }); } catch { return true; } })();
  const docLang = (document.documentElement?.getAttribute("lang") || "").toLowerCase();
  const docDir = (document.documentElement?.getAttribute("dir") || "").toLowerCase();
  // Things that are never the article and read badly aloud: footnote markers
  // and lists, edit links, "this article is about…" notes, nav boxes.
  for (const el of [...document.querySelectorAll(PRE_CLEAN)]) el.remove();
  let article;
  try { article = new Readability(document, { charThreshold: 400, keepClasses: false }).parse(); } catch { article = null; }
  const text = clean(article?.textContent);
  if (!article || text.length < 400 || (!readerable && text.length < 1500)) return { error: "no-article" };

  const { document: out } = parseHTML(`<!doctype html><html><body><div id="niv-root">${article.content || ""}</div></body></html>`);
  const root = out.getElementById("niv-root");
  sanitize(root, base);
  const blocks = toBlocks(root);
  const words = blocks.filter(b => b.text && b.type !== "caption").reduce((n, b) => n + b.text.split(" ").length, 0);
  if (words < 80 || (!readerable && words < 400)) return { error: "no-article" };

  const lang = detectLanguage(text) || docLang.slice(0, 2);
  const dir = lang === "he" ? "rtl" : (docDir === "rtl" && lang !== "en" && lang !== "es" ? "rtl" : "ltr");
  const title = clean(article.title) || clean(document.querySelector("title")?.textContent) || url.hostname;
  // Readability often keeps the headline as the first block: don't show/read it twice.
  if (blocks[0]?.type === "h" && blocks[0].text === title) blocks.shift();
  const first = blocks.find(b => b.type === "p");
  if (first && first.text.startsWith(title) && first.text.length > title.length + 20) first.text = first.text.slice(title.length).trim();
  return {
    url: base,
    title,
    byline: clean(article.byline) || null,
    siteName: clean(article.siteName) || new URL(base).hostname.replace(/^www\./, ""),
    lang,
    dir,
    excerpt: clean(article.excerpt) || null,
    words,
    html: root.innerHTML,
    blocks
  };
}
