const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const size = require("../reader-text-size.js");

test("text size steps: 100% is the default and one step up is the old 19px", () => {
  assert.equal(size.KEY, "nivReaderTextSize");
  assert.equal(size.DEFAULT, 1);
  assert.ok(size.STEPS.includes(1));
  assert.ok(Math.abs(17 * size.step(1, 1) - 19) < 0.2, "A+ once gives back the old 19px");
  assert.deepEqual([...size.STEPS].sort((a, b) => a - b), size.STEPS, "steps are in order");
});

test("text size: bad or missing values fall back to the default, odd values snap to a step", () => {
  for (const bad of [undefined, null, "", "abc", NaN, Infinity]) assert.equal(size.normalize(bad), 1, String(bad));
  assert.equal(size.normalize("1.12"), 1.12);
  assert.equal(size.normalize(1.13), 1.12);
  assert.equal(size.normalize(9), size.STEPS[size.STEPS.length - 1]);
  assert.equal(size.normalize(0.1), size.STEPS[0]);
});

test("text size: A− and A+ move one step and stop at the ends", () => {
  assert.equal(size.step(1, -1), 0.9);
  assert.equal(size.step(1, 1), 1.12);
  assert.equal(size.step(size.STEPS[0], -1), size.STEPS[0]);
  const top = size.STEPS[size.STEPS.length - 1];
  assert.equal(size.step(top, 1), top);
  assert.equal(size.label(1), "100%");
  assert.equal(size.label(1.12), "112%");
});

test("both readers apply the saved size in <head>, before the first paint", () => {
  for (const page of ["pdf-viewer.html", "file-viewer.html"]) {
    const html = read(page);
    const at = html.indexOf('<script src="reader-text-size.js">');
    assert.ok(at > 0 && at < html.indexOf("</head>"), page);
  }
  const js = read("reader-text-size.js");
  assert.match(js, /localStorage\.getItem\(KEY\)/, "synchronous mirror for the first paint");
  assert.match(js, /chrome\.storage\.local\.get\(\[KEY, SPREAD_KEY\]\)/, "chrome.storage.local is the source of truth");
  assert.match(js, /--niv-text-scale/);
});

test("text size never hijacks Cmd/Ctrl +/- (those stay Chrome's zoom)", () => {
  const js = read("reader-text-size.js");
  assert.doesNotMatch(js, /metaKey|ctrlKey/);
});

test("one CSS variable sizes the book: body, titles, headings, notes and page numbers", () => {
  const theme = read("reader-theme.css");
  assert.match(theme, /--niv-text-size: calc\(17px \* var\(--niv-text-scale\)\)/);
  assert.match(theme, /\.file-sheet \{[^}]*font: var\(--niv-text-size\)/);
  const css = read("pdf-viewer.css");
  const block = selector => css.slice(css.indexOf(selector), css.indexOf("}", css.indexOf(selector)));
  assert.match(block(".pdf-document.pdf-book > .pdf-page {"), /font: var\(--niv-text-size, 17px\)\/1\.65/);
  assert.match(block(".pdf-document.pdf-book > .pdf-page {"), /content-visibility: auto/);
  assert.match(block(".pdf-book .pdf-chapter {"), /font: 600 1\.75em/);
  assert.match(block(".pdf-book .pdf-page .pdf-heading {"), /font: 650 1\.04em/);
  assert.match(block(".pdf-book .pdf-notes {"), /font: \.8em/);
  assert.match(block(".pdf-book .pdf-page-break {"), /font: 500 \.65em/);
  // No fixed rem/px body sizes left in the book block.
  assert.doesNotMatch(block(".pdf-document.pdf-book > .pdf-page {"), /1\.1875rem/);
});

test("the control sits in the reader's tool column and keeps the reading place", () => {
  const js = read("reader-text-size.js");
  assert.match(js, /querySelector\("\.niv-dock"\)/);
  assert.match(js, /dock\.prepend\(button\)/);
  assert.match(js, /aria-label="Smaller text"/);
  assert.match(js, /aria-label="Bigger text"/);
  assert.match(js, /class="ts-reset"/);
  assert.match(js, /function keepPlace\(change\)/);
  assert.match(js, /keepPlace\(\(\) => \{ scale = value; setVariable\(value\); \}\)/);
  assert.match(js, /requestAnimationFrame\(settle\)/);
  assert.match(js, /data-niv-ignore/, "the control is never read aloud");
});

// A made-up page: the paragraph at the top gets pushed down a row at a time
// over the frames after the change (pages above taking their real height).
function fakeReader({ pushes, userScrollsAt = -1 }) {
  const frames = [], listeners = {};
  let scrollY = 5000, extra = 0, frame = 0;
  const anchor = { isConnected: true, closest: sel => (sel.includes("p") ? anchor : null), getBoundingClientRect: () => ({ top: 300 + extra - (scrollY - 5000), height: 80 }) };
  const root = { contains: () => true, querySelector: () => null, getBoundingClientRect: () => ({ left: 0, width: 1000 }) };
  const saved = {};
  const globals = {
    document: { querySelector: () => ({ getBoundingClientRect: () => ({ bottom: 68 }) }), getElementById: () => root, elementFromPoint: () => anchor },
    window: {
      get scrollY() { return scrollY; },
      scrollBy: ({ top }) => { scrollY += top; },
      addEventListener: (name, fn) => { listeners[name] = fn; },
      removeEventListener: name => { delete listeners[name]; },
    },
    requestAnimationFrame: fn => frames.push(fn),
  };
  for (const key of Object.keys(globals)) { saved[key] = Object.getOwnPropertyDescriptor(globalThis, key); Object.defineProperty(globalThis, key, { value: globals[key], configurable: true, writable: true }); }
  const run = () => {
    while (frames.length && frame < 200) {
      if (frame < pushes.length) extra += pushes[frame];
      if (frame === userScrollsAt) listeners.wheel?.();
      frame++;
      frames.shift()();
    }
    for (; frame < pushes.length; frame++) extra += pushes[frame]; // the page keeps moving after we stop
    for (const key of Object.keys(saved)) saved[key] ? Object.defineProperty(globalThis, key, saved[key]) : delete globalThis[key];
    return { top: anchor.getBoundingClientRect().top, listeners: Object.keys(listeners).length };
  };
  return { run };
}

test("keeping the place: the text stays put while the pages above settle over several frames", () => {
  const reader = fakeReader({ pushes: [0, 56, 56, 140, 56, 28] });
  size.keepPlace(() => {});
  const result = reader.run();
  assert.equal(result.top, 300, "the paragraph ends where it started, not a screen lower");
  assert.equal(result.listeners, 0, "the scroll watchers are removed once it settles");
});

test("keeping the place: a reader who scrolls on their own wins", () => {
  const reader = fakeReader({ pushes: [0, 56, 0, 200, 200], userScrollsAt: 2 });
  size.keepPlace(() => {});
  const result = reader.run();
  assert.notEqual(result.top, 300, "no more corrections after the wheel");
  assert.equal(result.listeners, 0);
});
