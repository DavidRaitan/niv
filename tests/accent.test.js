const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const accent = require("../accent.js");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

// Niv's surfaces: light cards/backgrounds and dark cards/backgrounds, incl. the reader's paper.
const LIGHT_SURFACES = ["#FFFFFF", "#F5F5F7", "#FFFDF9"];
// Dark: the panel and reader (#161616 page, #1F1F1F card/player), the player's raised #2C2C2C.
const DARK_SURFACES = ["#2C2C2E", "#1C1C1E", "#1F1F1F", "#161616", "#2C2C2C", "#000000"];

test("six colors in one row; Graphite + Subtle is the default (1.17.1)", () => {
  assert.deepEqual(accent.ACCENTS.map(item => [item.label, item.light]), [
    ["Graphite", "#464646"], ["Plum", "#6B3FA0"], ["Ink Teal", "#0F766E"],
    ["Amber", "#B45309"], ["Pomegranate", "#BE123C"], ["Moss", "#4D7C0F"]]);
  assert.equal(accent.DEFAULT_ID, "graphite");
  assert.equal(accent.CLASSIC_ID, "graphite");
  assert.equal(accent.find(undefined).id, "graphite");
  assert.equal(accent.find("blue").id, "graphite");
  assert.equal(accent.find("graphite").label, "Graphite");
  assert.deepEqual(accent.STRENGTHS, ["subtle", "medium", "strong"]);
  assert.equal(accent.strength(undefined), "subtle");
  assert.equal(accent.strength("loud"), "subtle");
  assert.equal(accent.isDefault(undefined, undefined), true);
  assert.equal(accent.isDefault("graphite", "subtle"), true);
  assert.equal(accent.isDefault("plum", "subtle"), false);
  assert.equal(accent.isDefault("graphite", "strong"), false);
  // Users with nothing stored get Graphite: grey on Niv's pages (never the old
  // blue fallback), and the original player and highlight on web pages.
  assert.match(accent.pageCss(undefined), /--niv-accent: #464646/);
  assert.match(accent.pageCss(undefined), /--niv-accent: #9E9E9E/);
  assert.equal(accent.playerCss(undefined), "");
});

test("every color keeps WCAG AA (4.5:1) for text and buttons in light and dark mode", () => {
  for (const item of accent.ACCENTS) {
    // Light mode: white text on the color, and the color as text on light surfaces.
    assert.ok(accent.contrast(accent.ON_LIGHT, item.light) >= 4.5, `${item.label} white on fill`);
    for (const bg of LIGHT_SURFACES) assert.ok(accent.contrast(item.light, bg) >= 4.5, `${item.label} on ${bg}`);
    // Dark mode: the lighter tint as text on dark surfaces, and dark text on the tint.
    for (const bg of DARK_SURFACES) assert.ok(accent.contrast(item.dark, bg) >= 4.5, `${item.label} tint on ${bg}`);
    assert.ok(accent.contrast(accent.ON_DARK, item.dark) >= 4.5, `${item.label} dark text on tint`);
    // The floating player follows the system: the color (slider, focus ring) on its
    // white surface (light), the tint on #1F1F1F and raised #2C2C2C (dark).
    for (const bg of ["#FFFFFF"]) assert.ok(accent.contrast(item.light, bg) >= 4.5, `${item.label} on light player ${bg}`);
    for (const bg of ["#1F1F1F", "#2C2C2C"]) assert.ok(accent.contrast(item.dark, bg) >= 4.5, `${item.label} on dark player ${bg}`);
  }
});

test("contrast() matches known WCAG values", () => {
  assert.equal(accent.contrast("#000000", "#FFFFFF").toFixed(1), "21.0");
  assert.equal(accent.contrast("#777777", "#FFFFFF").toFixed(2), "4.48");
});

test("Graphite + Subtle adds no CSS on web pages (the look before 1.8); Niv's pages get grey, not blue", () => {
  assert.match(accent.pageCss("graphite"), /^:root \{ --niv-accent: #464646; --niv-on-accent: #FFFFFF; --niv-soft: 10%/);
  assert.match(accent.pageCss("graphite", "subtle"), /--niv-accent: #9E9E9E; --niv-on-accent: #1C1C1E;/);
  assert.equal(accent.playerCss("graphite"), "");
  assert.equal(accent.playerCss("graphite", "subtle"), "");
  const look = accent.look("graphite", "subtle");
  assert.equal(look.docsChunk, "rgba(156,163,175,0.3)");
  assert.equal(look.docsWord, "rgba(55,65,81,0.42)");
  assert.equal(look.docsWordEdge, "rgba(31,41,55,.65)");
  assert.equal(look.chunk, "rgba(156, 163, 175, 0.35)");
  assert.equal(look.word, "rgba(55, 65, 81, 0.92)");
  assert.equal(look.hoverRgb, "70, 70, 70");
});

test("a chosen color sets light and dark values for Niv's pages", () => {
  const css = accent.pageCss("plum");
  assert.match(css, /^:root \{ --niv-accent: #6B3FA0; --niv-on-accent: #FFFFFF; --niv-soft: 10%; --niv-soft-edge: 22%;/);
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{ :root \{ --niv-accent: #B68BF3; --niv-on-accent: #1C1C1E;/);
});

test("Strength makes the soft uses stronger for every color, Graphite included", () => {
  for (const item of accent.ACCENTS) {
    const looks = accent.STRENGTHS.map(level => accent.look(item.id, level));
    const alpha = value => Number(value.match(/([\d.]+)\)$/)[1]);
    for (const key of ["chunk", "docsChunk", "docsWord"]) {
      assert.ok(alpha(looks[0][key]) < alpha(looks[1][key]) && alpha(looks[1][key]) < alpha(looks[2][key]), `${item.label} ${key}`);
    }
    assert.notEqual(looks[0].word, looks[2].word, `${item.label} word`);
    // Solid colors (buttons, text) do not change with strength.
    assert.equal(accent.playerCss(item.id, "strong").includes(`#niv-tts-player { --niv-p-accent: ${item.light};`), item.id !== "graphite");
  }
  assert.match(accent.pageCss("graphite", "strong"), /^:root \{ --niv-accent: #464646; --niv-on-accent: #FFFFFF; --niv-soft: 24%; --niv-soft-edge: 48%;/);
  assert.match(accent.playerCss("graphite", "medium"), /::highlight\(niv-chunk\) \{ background-color: rgba\(156, 163, 175, 0\.46\)/);
  assert.match(accent.pageCss("teal", "medium"), /--niv-soft: 16%; --niv-soft-edge: 34%;/);
  assert.match(read("popup.css"), /var\(--niv-accent, #0a84ff\) var\(--niv-soft, 10%\), var\(--card\)/);
  assert.match(read("popup.css"), /var\(--niv-accent, #0a84ff\) var\(--niv-soft-edge, 22%\), transparent/);
  assert.match(read("popup.css"), /\.update-text span \{ color: var\(--niv-soft-muted, var\(--muted\)\)/);
  assert.match(read("docs-reader.js"), /look\.id === "graphite" && \(look\.strength \|\| "subtle"\) === "subtle"/);
});

test("page text stays readable on the highlight, and white on the word, at every strength", () => {
  const parse = value => value.match(/[\d.]+/g).map(Number);
  const over = (value, bg) => {
    const [r, g, b, a = 1] = value.startsWith("#") ? accent.rgb(value).split(", ").map(Number) : parse(value);
    const base = accent.rgb(bg).split(", ").map(Number);
    return "#" + [r, g, b].map((c, i) => Math.round(c * a + base[i] * (1 - a)).toString(16).padStart(2, "0")).join("");
  };
  for (const item of accent.ACCENTS) {
    for (const level of accent.STRENGTHS) {
      const look = accent.look(item.id, level), name = `${item.label} ${level}`;
      assert.ok(accent.contrast("#000000", over(look.chunk, "#FFFFFF")) >= 4.5, `${name}: black on sentence`);
      assert.ok(accent.contrast("#E8E8E8", over(look.chunk, "#1C1C1E")) >= 4.5, `${name}: light text on sentence, dark page`);
      assert.equal(look.wordInk, "#fff");
      for (const bg of ["#FFFFFF", "#1C1C1E"]) {
        assert.ok(accent.contrast("#FFFFFF", over(look.word, bg)) >= 4.5, `${name}: word on ${bg}`);
      }
      assert.ok(accent.contrast("#000000", over(look.docsWord, "#FFFFFF")) >= 4.5, `${name}: Docs word`);
      // Tinted rows in the panel: text and secondary text on the strongest tint.
      const soft = Number(accent.pageCss(item.id, level).match(/--niv-soft: (\d+)%/)?.[1] ?? 10) / 100;
      const lightRow = over(`rgba(${accent.rgb(item.light)}, ${soft})`, "#FFFFFF");
      const darkRow = over(`rgba(${accent.rgb(item.dark)}, ${soft})`, "#1F1F1F");
      assert.ok(accent.contrast("#1D1D1F", lightRow) >= 4.5 && accent.contrast("#ECE9E4", darkRow) >= 4.5, `${name}: row text`);
      if (!(item.id === "graphite" && level === "subtle")) {
        assert.ok(accent.contrast("#4F4F55", lightRow) >= 4.5 && accent.contrast("#BCBCC1", darkRow) >= 4.5, `${name}: row secondary text`);
      }
    }
  }
});

test("a chosen color reaches the player, the highlight and the ▶", () => {
  const css = accent.playerCss("teal", "subtle");
  // Light: the color with white text; dark: the tint with dark text.
  assert.match(css, /^#niv-tts-player \{ --niv-p-accent: #0F766E; --niv-p-on-accent: #FFFFFF; \}/);
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{ #niv-tts-player \{ --niv-p-accent: #55ADA4; --niv-p-on-accent: #1C1C1E; \} \}/);
  assert.match(css, /::highlight\(niv-chunk\) \{ background-color: rgba\(85, 173, 164, 0\.32\)/);
  assert.match(css, /::highlight\(niv-word\) \{ background-color: #0F766E; color: #fff/);
  assert.equal(accent.look("teal").hoverRgb, "15, 118, 110");
  assert.match(accent.look("moss").docsWord, /^rgba\(77, 124, 15, 0\.3\)$/);
  assert.equal(accent.look("teal", "strong").word, accent.darken("#0F766E", 0.24));
  const player = read("tts-player.js");
  assert.match(player, /window\.NivAccent\?\.playerCss\(accent, strength\)/);
  assert.match(player, /changes\.nivAccent/);
  assert.match(player, /mark\.style\.backgroundColor = kind === "word" \? accentLook\.word : accentLook\.chunk/);
  assert.match(player, /docsReader\?\.setLook\?\.\(accentLook\)/);
});

test("every Niv page loads accent.js and keeps today's colors as the fallback", () => {
  for (const page of ["popup.html", "options.html", "update.html", "pdf-viewer.html", "file-viewer.html", "library.html"]) {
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
  assert.match(read("background.js"), /importScripts\([^)]*"accent\.js"/);
});

test("Settings shows Color, Strength and a Reset that appears only off the default", () => {
  const html = read("options.html"), js = read("options.js"), css = read("options.css");
  assert.match(html, /<span class="name">Color<\/span>/);
  assert.match(html, /<span class="name">Strength /);
  assert.match(html, /id="accent-colors"/);
  assert.match(html, /<button type="button" class="reset" id="look-reset" hidden>Reset to default<\/button>/);
  assert.doesNotMatch(html, /Button color|hover-colors|Read-from-here button/);
  assert.match(js, /for \(const color of NivAccent\.ACCENTS\)/);
  assert.match(js, /\["accent", "nivAccent"\]/);
  assert.match(js, /lookReset\.hidden = NivAccent\.isDefault\(color\.id, strength\)/);
  assert.match(js, /chrome\.storage\.local\.remove\(NivAccent\.KEYS\)/);
  // Small accents in Settings: headings, the chosen segment, switches, links, focus rings.
  assert.match(css, /^h2 \{[^}]*color: var\(--niv-accent, var\(--muted\)\)/m);
  assert.match(css, /\.segmented input:checked \+ span \{[^}]*color: var\(--niv-accent, var\(--ink\)\)/);
  assert.match(css, /--accent: var\(--niv-accent, #34c759\); --link: var\(--niv-accent, #0071e3\)/);
});

test("extension pages apply the cached color and strength at once, then follow storage", () => {
  const listeners = [];
  const style = { textContent: "" };
  const doc = { head: { append() {} }, createElement: () => style };
  const cache = { nivAccent: "amber", nivHoverStrength: "strong" };
  globalThis.localStorage = { getItem: key => cache[key] ?? null, setItem: (key, value) => { cache[key] = value; } };
  globalThis.chrome = { storage: { local: { get: async () => ({ nivAccent: "amber", nivHoverStrength: "strong" }) },
    onChanged: { addListener: fn => listeners.push(fn) } } };
  try {
    accent.applyToPage(doc);
    assert.match(style.textContent, /#B45309.*--niv-soft: 24%/);
    listeners[0]({ nivAccent: { newValue: "graphite" } }, "local");
    assert.match(style.textContent, /^:root \{ --niv-accent: #464646; --niv-on-accent: #FFFFFF; --niv-soft: 24%/);
    listeners[0]({ nivHoverStrength: { newValue: "subtle" } }, "local");
    assert.match(style.textContent, /--niv-soft: 10%/);
    assert.equal(cache.nivAccent, "graphite");
    // Reset removes both keys: back to Graphite + Subtle.
    listeners[0]({ nivAccent: { newValue: "plum" } }, "local");
    assert.match(style.textContent, /--niv-accent: #6B3FA0/);
    listeners[0]({ nivAccent: {}, nivHoverStrength: {} }, "local");
    assert.match(style.textContent, /--niv-accent: #464646; --niv-on-accent: #FFFFFF; --niv-soft: 10%/);
    assert.equal(cache.nivAccent, "graphite");
  } finally {
    delete globalThis.localStorage;
    delete globalThis.chrome;
  }
});
