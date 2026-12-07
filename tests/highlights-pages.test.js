// Niv 1.15 wiring: the Highlights page, the readers' highlights, the panel
// card, the settings, and the events they listen to. (The behaviour itself is
// proved in real Chrome by tests/chrome/highlights.mjs.)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const scripts = html => [...html.matchAll(/<script src="([^"]+)"/g)].map(match => match[1]);

test("both readers load the model before the notes and the highlights after them", () => {
  for (const file of ["pdf-viewer.html", "file-viewer.html"]) {
    const list = scripts(read(file));
    const at = name => list.indexOf(name);
    assert.ok(at("niv-store.js") < at("niv-highlights.js"), file);
    assert.ok(at("niv-highlights.js") < at("niv-sync.js"), file);
    assert.equal(at("reader-highlights.js"), at("reader-notes.js") + 1, file);
  }
});

test("the Highlights page is reached from the panel, the reader sidebar and the library", () => {
  const page = read("highlights.html");
  assert.deepEqual(scripts(page), ["accent.js", "niv-store.js", "niv-highlights.js", "highlights.js"]);
  assert.match(page, /data-niv-highlights-state="loading"/);
  for (const by of ["book", "collection", "lang", "month", "year", "color"]) assert.match(page, new RegExp(`data-by="${by}"`));
  assert.match(read("popup.html"), /id="open-highlights"/);
  assert.match(read("popup.js"), /getURL\("highlights.html"\)/);
  assert.match(read("reader-notes.js"), /href="highlights.html"/);
  assert.match(read("library.html"), /href="highlights.html"/);
  assert.ok(scripts(read("library.html")).indexOf("niv-highlights.js") < scripts(read("library.html")).indexOf("niv-sync.js"));
});

test("the page builds its list in slices, a frame at a time, and exports what is shown", () => {
  const js = read("highlights.js");
  assert.match(js, /SLICE_MS = 8/);
  assert.match(js, /requestAnimationFrame/);
  assert.match(js, /H\.toMarkdown\(state\.groups/);
  assert.match(read("highlights.css"), /content-visibility: auto/);
});

test("highlights are drawn with the Custom Highlight API, never by wrapping the book's text", () => {
  const js = read("reader-highlights.js");
  assert.match(js, /CSS\.highlights\.set\(`niv-hl-\$\{color\}`/);
  assert.doesNotMatch(js, /surroundContents|insertNode|<mark/);
  // Drawn first, saved after; the same words on the same page are one highlight.
  assert.match(js, /ranges\.set\(id, range\);\s*draw\(\);/);
  assert.match(js, /item\.key === key/);
  // The why-note card: Esc and a click away close it; the AI hook is a hook only.
  assert.match(js, /H\.WHY_PROMPT/);
  assert.match(js, /globalThis\.NivHighlightQuestion/);
  const css = read("reader-theme.css");
  for (const color of ["accent", "yellow", "green", "blue"]) assert.match(css, new RegExp(`::highlight\\(niv-hl-${color}\\)`));
  assert.match(css, /var\(--niv-spring/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{\n  \.niv-hl-card, \.niv-chapter-card/);
});

test("the end-of-chapter card waits for a pause in reading aloud and can be turned off", () => {
  const js = read("reader-highlights.js");
  assert.match(js, /if \(playing\(\)\) \{ waiting = ask; return; \}/);
  assert.match(js, /niv:playback/);
  assert.match(js, /nivChapterPrompt/);
  assert.match(read("tts-player.js"), /new CustomEvent\("niv:playback"/);
  assert.match(read("reader-book.js"), /new CustomEvent\("niv:chapter"/);
  const options = read("options.html");
  assert.match(options, /id="chapter-prompt"/);
  assert.match(options, /name="review-per-day" value="0"/);
  assert.match(read("options.js"), /nivReviewPerDay/);
});

test("the panel shows at most the day's cards, from the shared schedule", () => {
  const html = read("popup.html");
  const list = scripts(html);
  assert.ok(list.indexOf("niv-highlights.js") < list.indexOf("popup-recall.js"));
  assert.match(html, /From your reading/);
  for (const id of ["recall-open", "recall-again", "recall-ok", "recall-reveal"]) assert.match(html, new RegExp(`id="${id}"`));
  const js = read("popup-recall.js");
  assert.match(js, /H\.pickCard\(records, settings\[TODAY\], \{ perDay \}\)/);
  assert.match(js, /H\.nextReview\(/);
  assert.match(js, /H\.summaryQuestion\(/);
});
