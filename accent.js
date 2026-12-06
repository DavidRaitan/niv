// Niv's accent color (Settings → Color, storage key nivAccent) and how strong
// its soft uses look (Settings → Strength, storage key nivHoverStrength).
// One list of colors for every place Niv uses an accent: the player, the
// reading highlight, the read-from-here ▶, the panel, Settings, the update
// page and the PDF/file reader.
// Plum is the default (1.9). Graphite + Subtle is Niv's look before 1.8: it
// adds no CSS anywhere, so the pages keep their own colors.
// Each color has a light-mode value (white text on it, ≥ 4.5:1) and a lighter
// dark-mode tint (dark text on it, and readable as text on Niv's dark cards,
// ≥ 4.5:1). Strength changes only the soft, tinted uses (highlight, ▶,
// tinted rows); solid buttons and text keep the same colors at every strength.
// tests/accent.test.js checks the numbers.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivAccent = api;
  // Niv's own pages (popup, Settings, update, readers) color themselves.
  // On web pages this file only offers the palette to tts-player.js.
  if (typeof location !== "undefined" && location.protocol === "chrome-extension:" && typeof document !== "undefined") {
    api.applyToPage(document);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const ACCENTS = [
    { id: "graphite", label: "Graphite", light: "#464646", dark: "#9E9E9E" },
    { id: "plum", label: "Plum", light: "#6B3FA0", dark: "#B68BF3" },
    { id: "teal", label: "Ink Teal", light: "#0F766E", dark: "#55ADA4" },
    { id: "amber", label: "Amber", light: "#B45309", dark: "#EB8449" },
    { id: "pomegranate", label: "Pomegranate", light: "#BE123C", dark: "#FE737F" },
    { id: "moss", label: "Moss", light: "#4D7C0F", dark: "#7BAE4B" }
  ];
  const DEFAULT_ID = "plum";
  const CLASSIC_ID = "graphite"; // with Subtle: exactly Niv before 1.8
  const STRENGTHS = ["subtle", "medium", "strong"];
  const DEFAULT_STRENGTH = "subtle";
  const ON_LIGHT = "#FFFFFF"; // text on the light-mode color
  const ON_DARK = "#1C1C1E";  // text on the dark-mode tint
  const KEYS = ["nivAccent", "nivHoverStrength"];
  const CACHE_KEY = "nivAccent", STRENGTH_CACHE_KEY = "nivHoverStrength";

  // Soft uses per strength. Every step keeps page text readable on the
  // sentence highlight (black on white pages, light grey on dark pages ≥ 4.5:1)
  // and white text on the word highlight.
  const SOFT = {
    // chunk/word: sentence alpha and how much the word darkens; docs*: the Google
    // Docs overlay; grey*: the same for Graphite; row/edge: tinted rows.
    subtle: { chunk: 0.32, darken: 0, docsChunk: 0.32, docsWord: 0.3, grey: 0.35, greyDocs: 0.3, greyDocsWord: 0.42, row: "10%", edge: "22%" },
    medium: { chunk: 0.44, darken: 0.12, docsChunk: 0.44, docsWord: 0.4, grey: 0.46, greyDocs: 0.42, greyDocsWord: 0.52, row: "16%", edge: "34%" },
    strong: { chunk: 0.56, darken: 0.24, docsChunk: 0.56, docsWord: 0.5, grey: 0.56, greyDocs: 0.54, greyDocsWord: 0.62, row: "24%", edge: "48%" }
  };
  // Graphite's word highlight per strength (Subtle = the original).
  const GREY_WORD = { subtle: "rgba(55, 65, 81, 0.92)", medium: "rgba(45, 53, 67, 0.96)", strong: "rgba(31, 41, 55, 1)" };

  function find(id) {
    return ACCENTS.find(accent => accent.id === id) || ACCENTS.find(accent => accent.id === DEFAULT_ID);
  }

  function strength(value) {
    return STRENGTHS.includes(value) ? value : DEFAULT_STRENGTH;
  }

  function isDefault(id, value) {
    return find(id).id === DEFAULT_ID && strength(value) === DEFAULT_STRENGTH;
  }

  function rgb(hex) {
    const value = parseInt(String(hex).replace("#", ""), 16);
    return `${value >> 16 & 255}, ${value >> 8 & 255}, ${value & 255}`;
  }

  // The color mixed toward black by `amount` (0–1): a stronger word highlight
  // that only gains contrast with its white text.
  function darken(hex, amount) {
    if (!amount) return hex;
    return "#" + rgb(hex).split(", ").map(c => Math.round(Number(c) * (1 - amount)).toString(16).padStart(2, "0"))
      .join("").toUpperCase();
  }

  // WCAG 2 contrast ratio between two #RRGGBB colors.
  function contrast(a, b) {
    const lum = hex => rgb(hex).split(", ").map(Number).map(c => {
      c /= 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }

  // CSS variables for Niv's own pages. Their stylesheets read
  // var(--niv-accent, <old color>) and var(--niv-soft, 10%), so Graphite +
  // Subtle (empty) keeps the old look.
  function pageCss(id, value) {
    const accent = find(id), soft = SOFT[strength(value)];
    const classic = accent.id === CLASSIC_ID;
    if (classic && soft === SOFT[DEFAULT_STRENGTH]) return "";
    // Secondary text on a tinted row: darker/lighter than --muted so it stays ≥ 4.5:1 on the strongest tint.
    const light = `--niv-soft: ${soft.row}; --niv-soft-edge: ${soft.edge}; --niv-soft-muted: #4F4F55;`;
    const dark = "--niv-soft-muted: #BCBCC1;";
    if (classic) return `:root { ${light} }\n@media (prefers-color-scheme: dark) { :root { ${dark} } }`;
    return `:root { --niv-accent: ${accent.light}; --niv-on-accent: ${ON_LIGHT}; ${light} }
@media (prefers-color-scheme: dark) { :root { --niv-accent: ${accent.dark}; --niv-on-accent: ${ON_DARK}; ${dark} } }`;
  }

  // The values the player and page highlight use (tts-player.js, docs-reader.js).
  // Graphite + Subtle returns the original values.
  function look(id, value) {
    const accent = find(id), level = strength(value), soft = SOFT[level];
    if (accent.id === CLASSIC_ID) {
      return { id: CLASSIC_ID, strength: level, chunk: `rgba(156, 163, 175, ${soft.grey})`, word: GREY_WORD[level], wordInk: "#fff",
        docsChunk: `rgba(156,163,175,${soft.greyDocs})`, docsWord: `rgba(55,65,81,${soft.greyDocsWord})`, docsWordEdge: "rgba(31,41,55,.65)",
        hoverRgb: "70, 70, 70" };
    }
    return { id: accent.id, strength: level,
      // The sentence uses the lighter tint so it shows on white and dark pages;
      // the word is solid with white text (≥ 4.5:1 on every page).
      chunk: `rgba(${rgb(accent.dark)}, ${soft.chunk})`, word: darken(accent.light, soft.darken), wordInk: "#fff",
      docsChunk: `rgba(${rgb(accent.dark)}, ${soft.docsChunk})`, docsWord: `rgba(${rgb(accent.light)}, ${soft.docsWord})`,
      docsWordEdge: `rgba(${rgb(accent.light)}, 0.75)`, hoverRgb: rgb(accent.light) };
  }

  // Extra rules for the floating player and page highlight. The player follows
  // the system theme (tts-player.js --niv-p-* tokens): on light it uses the
  // color with white text, on dark the tint with dark text, the same pairs as
  // Niv's pages. The play button, speed slider and focus ring read the token.
  function playerCss(id, value) {
    const accent = find(id);
    const { chunk, word, wordInk } = look(id, value);
    const highlight = `::highlight(niv-chunk) { background-color: ${chunk}; color: inherit; }
    ::highlight(niv-word) { background-color: ${word}; color: ${wordInk}; text-shadow: none; }`;
    if (accent.id === CLASSIC_ID) return strength(value) === DEFAULT_STRENGTH ? "" : highlight;
    return `#niv-tts-player { --niv-p-accent: ${accent.light}; --niv-p-on-accent: ${ON_LIGHT}; }
    @media (prefers-color-scheme: dark) { #niv-tts-player { --niv-p-accent: ${accent.dark}; --niv-p-on-accent: ${ON_DARK}; } }
    ${highlight}`;
  }

  // Extension pages: apply at once from the last values seen on this origin
  // (no flash of the default color), then follow chrome.storage.
  function applyToPage(doc) {
    const style = doc.createElement("style");
    style.id = "niv-accent";
    (doc.head || doc.documentElement).append(style);
    let current = {};
    const cached = key => { try { return localStorage.getItem(key); } catch { return null; } };
    const set = values => {
      current = { ...current, ...values };
      style.textContent = pageCss(current.nivAccent, current.nivHoverStrength);
      try {
        localStorage.setItem(CACHE_KEY, find(current.nivAccent).id);
        localStorage.setItem(STRENGTH_CACHE_KEY, strength(current.nivHoverStrength));
      } catch {}
    };
    current = { nivAccent: cached(CACHE_KEY), nivHoverStrength: cached(STRENGTH_CACHE_KEY) };
    style.textContent = pageCss(current.nivAccent, current.nivHoverStrength);
    const storage = globalThis.chrome?.storage;
    if (!storage?.local) return;
    storage.local.get(KEYS).then(values => set({ nivAccent: values.nivAccent, nivHoverStrength: values.nivHoverStrength }), () => {});
    storage.onChanged?.addListener((changes, area) => {
      if (area !== "local" || !KEYS.some(key => changes[key])) return;
      const next = {};
      for (const key of KEYS) if (changes[key]) next[key] = changes[key].newValue;
      set(next);
    });
  }

  return { ACCENTS, DEFAULT_ID, CLASSIC_ID, STRENGTHS, DEFAULT_STRENGTH, ON_LIGHT, ON_DARK, KEYS,
    find, strength, isDefault, rgb, darken, contrast, pageCss, look, playerCss, applyToPage };
});
