// Niv 1.11: the book reader's contents, front matter, chapter openings,
// progress, two-page view, select-to-note and ligatures. Each pattern below
// is a short made-up excerpt of a shape a real book broke on.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const B = require("../pdf-book.js");
const T = require("../pdf-text.js");
const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const line = (text, y, x = 72, height = 11) => ({ text, y, x, height, xEnd: 400 });
const lines = (texts, x = 72) => texts.map((text, index) => line(text, 700 - index * 18, typeof x === "function" ? x(text) : x));

test("ligatures that pdf.js returns as U+0000 are rebuilt from the spelling", () => {
  const z = "\u0000";
  const cases = {
    [`scienti${z}c`]: "scientific", [`de${z}nition`]: "definition", [`${z}rst`]: "first",
    [`re${z}ect`]: "reflect", [`in${z}uence`]: "influence", [`con${z}ict`]: "conflict",
    [`di${z}erent`]: "different", [`e${z}ort`]: "effort", [`o${z}ce`]: "office",
    [`su${z}cient`]: "sufficient", [`a${z}uent`]: "affluent", [`sta${z}`]: "staff", [`${z}eld`]: "field"
  };
  for (const [broken, word] of Object.entries(cases)) assert.equal(T.repairLigatures(broken), word, broken);
  assert.equal(T.repairLigatures("ﬁne ﬂow ﬃce"), "fine flow ffice");
  // It happens where lines are built, so the page and the voice get the word.
  assert.equal(T.normalizeFragment(`a scienti${z}c  view`), "a scientific view");
  const built = T.textItemsToLines([{ str: `the scienti${z}c method`, transform: [11, 0, 0, 11, 72, 700], width: 120, height: 11, hasEOL: true }]);
  assert.equal(built[0].text, "the scientific method");
});

test("an ebook contents page with no page numbers is found and parsed", () => {
  // Why it was missed: only lines ending in page numbers counted as entries.
  const page = lines(["Contents", "Cover", "Title Page", "Copyright", "Introduction",
    "PART ONE Alpha and Beta", "1. The First Matter", "2. A Second", "3. Third Steps"],
    text => (/^PART/.test(text) ? 96 : 72));
  assert.equal(B.isContentsPage(page), true);
  const entries = B.parseContents(page);
  assert.deepEqual(entries.map(entry => entry.title).slice(0, 3), ["Cover", "Title Page", "Copyright"]);
  assert.ok(entries.every(entry => entry.page === null));
  const part = entries.find(entry => entry.part);
  assert.equal(part.title, "PART ONE Alpha and Beta");
  assert.equal(part.level, 0, "a Part line heads its chapters however it is indented");
  // The next page carries on without a title.
  const more = lines(["4. Fourth Thing", "PART TWO Gamma", "5. Fifth", "6. Sixth Way", "Notes", "Index"]);
  assert.equal(B.isContentsPage(more, true), true);
  // Prose is never contents.
  const prose = lines(["It was a long morning and the light came", "slowly over the hills while we waited for",
    "the others to arrive, talking about nothing", "in particular and everything at once."]);
  assert.equal(B.isContentsPage(prose, true), false);
});

test("copyright pages are fine print; ordinary pages are not", () => {
  assert.equal(B.isFinePrint(["Copyright © 2011 by A. Author", "All rights reserved.", "ISBN 978-0-000-00000-0", "Printed in the United States of America"]), true);
  assert.equal(B.isFinePrint(["Library of Congress Cataloging-in-Publication Data", "First Edition", "www.example.com"]), true);
  assert.equal(B.isFinePrint(["The rights of the individual were all reserved for the few,", "and the many had nothing to say about it."]), false);
});

test("a half-title repeated by the title page is detected", () => {
  assert.equal(B.repeatsTitle("CHILDREN OF THE RIVER", "Children of the River: Stories and Studies A. Author Example Press"), true);
  assert.equal(B.repeatsTitle("A Series in Studies", "Children of the River"), false);
});

test("the viewer wires every 1.11 piece", () => {
  // The shared reader UI (rail, pill, progress line, popover) lives in reader-book.js.
  const js = read("pdf-viewer.js") + read("reader-book.js");
  for (const piece of ["function renderFinePrint", "Book.isFinePrint", "Book.repeatsTitle", "function mostlyPaper",
    "function indexForTitle", "function addOutlineContents", "function markChapterStarts", "function showProgress",
    "pdf-chapter-start", "pdf-progress"]) assert.ok(js.includes(piece), piece);
  // Fine print is never read aloud.
  assert.match(js, /function renderFinePrint[\s\S]{0,200}ignored\(create\("p"\)\)/);
  const css = read("pdf-viewer.css");
  assert.match(css, /\.pdf-repeat \{ display: none; \}/);
  assert.match(css, /@media \(min-width: 1180px\) \{\s*html\.niv-spread/);
  assert.match(css, /\.pdf-progress > span[\s\S]{0,200}transform: scaleX\(0\)/, "progress moves by transform only");
});

test("two pages is an Aa option for the PDF book only, one column by default", () => {
  const js = read("reader-text-size.js");
  assert.match(js, /SPREAD_KEY = "nivReaderSpread"/);
  assert.match(js, /localStorage\.getItem\(SPREAD_KEY\) === "1"/);
  assert.match(js, /if \(!document\.getElementById\("niv-pdf-document"\)\) spreadButton\.remove\(\)/);
  assert.match(js, /keepPlace\(\(\) => \{ spread = value;/);
});

test("selecting book text offers highlight colours and Comment on this, into the notes", () => {
  const js = read("reader-notes.js");
  assert.match(js, /Comment on this/);
  // 1.15: "Save as quote" became the highlight colour dots (quotes are highlights).
  assert.doesNotMatch(js, /Save as quote/);
  assert.match(js, /data-act="highlight"/);
  assert.match(js, /NivReaderHighlights\?\.highlight\(chosen/);
  assert.match(js, /note-src/);
  assert.match(js, /CSS\.highlights\.set\("niv-quote"/);
  assert.match(js, /function addQuote[\s\S]*save\(\)/);
});
