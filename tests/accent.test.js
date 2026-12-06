const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const accent = require("../accent.js");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

// Niv's surfaces: light cards/backgrounds and dark cards/backgrounds, incl. the reader's paper.
const LIGHT_SURFACES = ["#FFFFFF", "#F5F5F7", "#FFFDF9"];
const DARK_SURFACES = ["#2C2C2E", "#1C1C1E", "#1F1F1F", "#161616", "#000000"];

test("six colors in one row, Graphite first and the default", () => {
  assert.deepEqual(accent.ACCENTS.map(item => [item.label, item.light]), [
    ["Graphite", "#464646"], ["Plum", "#6B3FA0"], ["Ink Teal", "#0F766E"],
    ["Amber", "#B45309"], ["Pomegranate", "#BE123C"], ["Moss", "#4D7C0F"]]);
  assert.equal(accent.DEFAULT_ID, "graphite");
  assert.equal(accent.find(undefined).id, "graphite");
  assert.equal(accent.find("blue").id, "graphite");
  assert.equal(accent.find("plum").label, "Plum");
});

test("every color keeps WCAG AA (4.5:1) for text and buttons in light and dark mode", () => {
  for (const item of accent.ACCENTS) {
    // Light mode: white text on the color, and the color as text on light surfaces.
    assert.ok(accent.contrast(accent.ON_LIGHT, item.light) >= 4.5, `${item.label} white on fill`);
    for (const bg of LIGHT_SURFACES) assert.ok(accent.contrast(item.light, bg) >= 4.5, `${item.label} on ${bg}`);
    // Dark mode: the lighter tint as text on dark surfaces, and dark text on the tint.
    for (const bg of DARK_SURFACES) assert.ok(accent.contrast(item.dark, bg) >= 4.5, `${item.label} tint on ${bg}`);
    assert.ok(accent.contrast(accent.ON_DARK, item.dark) >= 4.5, `${item.label} dark text on tint`);
    // The floating player is always dark (#222): the play button's white ▶ and the slider tint.
    assert.ok(accent.contrast("#222222", item.dark) >= 4.5, `${item.label} slider on player`);
  }
});

test("contrast() matches known WCAG values", () => {
  assert.equal(accent.contrast("#000000", "#FFFFFF").toFixed(1), "21.0");
  assert.equal(accent.contrast("#777777", "#FFFFFF").toFixed(2), "4.48");
});

test("Graphite adds no CSS, so every page keeps today's look", () => {
  assert.equal(accent.pageCss("graphite"), "");
  assert.equal(accent.pageCss("nope"), "");
  assert.equal(accent.playerCss("graphite"), "");
  const look = accent.look("graphite");
  assert.equal(look.chunk, "rgba(156, 163, 175, 0.35)");
  assert.equal(look.word, "rgba(55, 65, 81, 0.92)");
  assert.equal(look.hoverRgb, "70, 70, 70");
});

test("a chosen color sets light and dark values for Niv's pages", () => {
  const css = accent.pageCss("plum");
  assert.match(css, /^:root \{ --niv-accent: #6B3FA0; --niv-on-accent: #FFFFFF; \}/);
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{ :root \{ --niv-accent: #B68BF3; --niv-on-accent: #1C1C1E; \} \}/);
});

test("a chosen color reaches the player, the highlight and the ▶", () => {
  const css = accent.playerCss("teal");
  assert.match(css, /#niv-tts-play-button \{ background: #0F766E !important/);
  assert.match(css, /#niv-tts-speed-slider \{ accent-color: #55ADA4 !important/);
  assert.match(css, /::highlight\(niv-chunk\) \{ background-color: rgba\(85, 173, 164, 0\.32\)/);
  assert.match(css, /::highlight\(niv-word\) \{ background-color: #0F766E; color: #fff/);
  assert.equal(accent.look("teal").hoverRgb, "15, 118, 110");
  assert.match(accent.look("moss").docsWord, /^rgba\(77, 124, 15, \.30\)$/);
  const player = read("tts-player.js");
  assert.match(player, /window\.NivAccent\?\.playerCss\(accent\)/);
  assert.match(player, /changes\.nivAccent/);
  assert.match(player, /mark\.style\.backgroundColor = kind === "word" \? accentLook\.word : accentLook\.chunk/);
  assert.match(player, /docsReader\?\.setLook\?\.\(accentLook\)/);
});

test("every Niv page loads accent.js and keeps today's colors as the fallback", () => {
  for (const page of ["popup.html", "options.html", "update.html", "pdf-viewer.html", "file-viewer.html"]) {
    const html = read(page);
    assert.ok(html.indexOf('<script src="accent.js">') > 0, page);
    assert.ok(html.indexOf('<script src="accent.js">') < html.indexOf("</head>"), `${page}: in <head>, before the page paints`);
  }
  assert.match(read("popup.css"), /--accent: var\(--niv-accent, #34c759\)/);
  assert.match(read("popup.css"), /\.update-button \{[^}]*background: var\(--niv-accent, #0a84ff\); color: var\(--niv-on-accent, #fff\)/);
  assert.match(read("popup.css"), /\.news-text strong \{ color: var\(--niv-accent, var\(--ink\)\)/);
  assert.match(read("options.css"), /--link: var\(--niv-accent, #0071e3\)/);
  assert.match(read("update.css"), /--blue: var\(--niv-accent, #0071e3\)/);
  assert.match(read("reader-theme.css"), /--reader-accent: var\(--niv-accent, #3b82f6\)/);
  assert.doesNotMatch(read("reader-theme.css"), /var\(--reader-accent\);[^}\n]*color: #fff/);
  assert.match(read("background.js"), /importScripts\([^)]*"accent\.js", "update-check\.js"/);
});

test("Settings shows one Color row built from the same list", () => {
  const html = read("options.html");
  assert.match(html, /<span class="name">Color<\/span>/);
  assert.match(html, /id="accent-colors"/);
  assert.doesNotMatch(html, /Button color|hover-colors/);
  assert.match(read("options.js"), /for \(const color of NivAccent\.ACCENTS\)/);
  assert.match(read("options.js"), /\["accent", "nivAccent"\]/);
});

test("extension pages apply the cached color at once, then follow storage", () => {
  const listeners = [];
  const style = { textContent: "" };
  const doc = { head: { append() {} }, createElement: () => style };
  const cache = { nivAccent: "amber" };
  globalThis.localStorage = { getItem: key => cache[key] ?? null, setItem: (key, value) => { cache[key] = value; } };
  globalThis.chrome = { storage: { local: { get: async () => ({ nivAccent: "amber" }) },
    onChanged: { addListener: fn => listeners.push(fn) } } };
  try {
    accent.applyToPage(doc);
    assert.match(style.textContent, /#B45309/);
    listeners[0]({ nivAccent: { newValue: "graphite" } }, "local");
    assert.equal(style.textContent, "");
    assert.equal(cache.nivAccent, "graphite");
  } finally {
    delete globalThis.localStorage;
    delete globalThis.chrome;
  }
});
