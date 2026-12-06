const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const accent = require("../accent.js");

const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const player = read("tts-player.js");
const popup = read("popup.css");

// --niv-p-* tokens of the first #niv-tts-player block after `marker`.
function playerTokens(marker) {
  const start = player.indexOf(marker);
  assert.ok(start >= 0, marker);
  const block = player.slice(start, player.indexOf("}", start));
  return Object.fromEntries([...block.matchAll(/--niv-p-([a-z-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
}

function popupTokens(block) {
  return Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})/gi)].map(m => [m[1], m[2]]));
}

test("the floating player follows the system theme with readable tokens", () => {
  const light = playerTokens("#niv-tts-player {\n      --niv-p-bg");
  const dark = playerTokens("@media (prefers-color-scheme: dark) {\n      #niv-tts-player {");
  for (const [name, t] of [["light", light], ["dark", dark]]) {
    assert.ok(accent.contrast(t.ink, t.bg) >= 4.5, `${name} text on player`);
    assert.ok(accent.contrast(t.ink, t.raised) >= 4.5, `${name} ↩ on raised`);
    assert.ok(accent.contrast(t["on-accent"], t.accent) >= 4.5, `${name} ▶ on Graphite play`);
    assert.ok(accent.contrast(t.accent, t.bg) >= 3, `${name} slider and focus ring`);
  }
  // Near-black, not pure black, and a step lighter for raised controls.
  assert.notEqual(dark.bg.toUpperCase(), "#000000");
  assert.ok(accent.contrast(dark.raised, "#000000") > accent.contrast(dark.bg, "#000000"));
  // Graphite matches accent.js, so Graphite + Subtle still needs no extra CSS.
  const graphite = accent.find("graphite");
  assert.equal(light.accent, graphite.light);
  assert.equal(dark.accent, graphite.dark);
  assert.equal(dark["on-accent"], accent.ON_DARK);
});

test("player colors come from tokens, with contrast and transparency preferences", () => {
  for (const rule of ["background: var(--niv-p-bg) !important", "color: var(--niv-p-ink) !important",
    "background: var(--niv-p-accent) !important", "accent-color: var(--niv-p-accent) !important",
    "outline: 2px solid var(--niv-p-accent) !important", "#niv-tts-grip span { color: var(--niv-p-faint) !important; }"]) {
    assert.ok(player.includes(rule), rule);
  }
  assert.match(player, /@media \(prefers-contrast: more\) \{\s*#niv-tts-player \{\s*--niv-p-line: var\(--niv-p-ink\)/);
  assert.match(player, /@media \(prefers-reduced-transparency: reduce\) \{\s*#niv-tts-hover-button \{ backdrop-filter: none/);
  // Colour only: the old fixed dark fills are gone from the stylesheet.
  assert.doesNotMatch(player, /background: #222 !important|background: #3f5268|accent-color: #4c9aff/);
});

test("the toolbar panel's dark mode is the reader family and stays readable", () => {
  const light = popupTokens(popup.slice(popup.indexOf(":root {"), popup.indexOf("}")));
  const darkStart = popup.indexOf("@media (prefers-color-scheme: dark)");
  const dark = popupTokens(popup.slice(darkStart, popup.indexOf("}\n}", darkStart)));
  assert.equal(dark.bg, "#161616");
  assert.equal(dark.card, "#1f1f1f");
  for (const [name, t] of [["light", light], ["dark", dark]]) {
    for (const surface of ["bg", "card"]) {
      assert.ok(accent.contrast(t.ink, t[surface]) >= 4.5, `${name} ink on ${surface}`);
      assert.ok(accent.contrast(t.muted, t[surface]) >= 4.5, `${name} muted on ${surface}`);
    }
  }
  assert.match(popup, /@media \(prefers-contrast: more\) \{\s*:root \{ --muted: var\(--ink\)/);
});
