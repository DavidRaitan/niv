// Niv's accent color (Settings → Color, storage key nivAccent).
// One list of colors for every place Niv uses an accent: the player, the
// reading highlight, the read-from-here ▶, the panel, Settings, the update
// page and the PDF/file reader.
// Graphite is the default and means "today's look": it adds no CSS anywhere,
// so the pages keep their own colors.
// Each color has a light-mode value (white text on it, ≥ 4.5:1) and a lighter
// dark-mode tint (dark text on it, and readable as text on Niv's dark cards,
// ≥ 4.5:1). tests/accent.test.js checks the numbers.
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
  const DEFAULT_ID = "graphite";
  const ON_LIGHT = "#FFFFFF"; // text on the light-mode color
  const ON_DARK = "#1C1C1E";  // text on the dark-mode tint
  const CACHE_KEY = "nivAccent";

  function find(id) {
    return ACCENTS.find(accent => accent.id === id) || ACCENTS[0];
  }

  function rgb(hex) {
    const value = parseInt(String(hex).replace("#", ""), 16);
    return `${value >> 16 & 255}, ${value >> 8 & 255}, ${value & 255}`;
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
  // var(--niv-accent, <today's color>), so Graphite (empty) keeps today's look.
  function pageCss(id) {
    const accent = find(id);
    if (accent.id === DEFAULT_ID) return "";
    return `:root { --niv-accent: ${accent.light}; --niv-on-accent: ${ON_LIGHT}; }
@media (prefers-color-scheme: dark) { :root { --niv-accent: ${accent.dark}; --niv-on-accent: ${ON_DARK}; } }`;
  }

  // The values the player and page highlight use (tts-player.js, docs-reader.js).
  // Graphite returns today's values.
  function look(id) {
    const accent = find(id);
    if (accent.id === DEFAULT_ID) {
      return { id: DEFAULT_ID, chunk: "rgba(156, 163, 175, 0.35)", word: "rgba(55, 65, 81, 0.92)", wordInk: "#fff",
        docsChunk: "rgba(156,163,175,.3)", docsWord: "rgba(55,65,81,.42)", docsWordEdge: "rgba(31,41,55,.65)",
        hoverRgb: "70, 70, 70" };
    }
    return { id: accent.id,
      // The sentence uses the lighter tint so it shows on white and dark pages;
      // the word is solid with white text (≥ 4.5:1 on every page).
      chunk: `rgba(${rgb(accent.dark)}, 0.32)`, word: accent.light, wordInk: "#fff",
      docsChunk: `rgba(${rgb(accent.dark)}, .32)`, docsWord: `rgba(${rgb(accent.light)}, .30)`,
      docsWordEdge: `rgba(${rgb(accent.light)}, .75)`, hoverRgb: rgb(accent.light) };
  }

  // Extra rules for the floating player and page highlight. The player is dark
  // in every mode: the play button takes the color, the speed slider the tint.
  function playerCss(id) {
    const accent = find(id);
    if (accent.id === DEFAULT_ID) return "";
    const { chunk, word, wordInk } = look(id);
    return `#niv-tts-play-button { background: ${accent.light} !important; color: #fff !important; }
    #niv-tts-return-button { background: color-mix(in srgb, ${accent.light} 70%, #222) !important; }
    #niv-tts-speed-slider { accent-color: ${accent.dark} !important; }
    ::highlight(niv-chunk) { background-color: ${chunk}; color: inherit; }
    ::highlight(niv-word) { background-color: ${word}; color: ${wordInk}; text-shadow: none; }`;
  }

  // Extension pages: apply at once from the last value seen on this origin
  // (no flash of the default color), then follow chrome.storage.
  function applyToPage(doc) {
    const style = doc.createElement("style");
    style.id = "niv-accent";
    (doc.head || doc.documentElement).append(style);
    const set = id => {
      style.textContent = pageCss(id);
      try { localStorage.setItem(CACHE_KEY, find(id).id); } catch {}
    };
    try { style.textContent = pageCss(localStorage.getItem(CACHE_KEY)); } catch {}
    const storage = globalThis.chrome?.storage;
    if (!storage?.local) return;
    storage.local.get(CACHE_KEY).then(values => set(values[CACHE_KEY]), () => {});
    storage.onChanged?.addListener((changes, area) => {
      if (area === "local" && changes[CACHE_KEY]) set(changes[CACHE_KEY].newValue);
    });
  }

  return { ACCENTS, DEFAULT_ID, ON_LIGHT, ON_DARK, find, rgb, contrast, pageCss, look, playerCss, applyToPage };
});
