// Niv 1.12.4: a scanned page shows its content once (text when the OCR is
// good, else the page picture), the progress pill names the section it
// counts, and saving the same quote twice does not add a copy. All samples
// are made up.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const B = require("../pdf-book.js");
const R = require("../reader-book.js");
const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

const repeat = (text, times) => Array.from({ length: times }, () => text).join(" ");

const GOOD_HEBREW = repeat("הילד הלך אל הגן בבוקר ושיחק עם חבריו עד שהגיע הערב, ואז חזר הביתה לאכול ארוחה חמה.", 4);
// The same kind of text as a poor OCR run reads it: digits and Latin inside
// Hebrew words, final letters in the middle, plain letters at the end, junk
// glued on and letters standing alone.
const POOR_HEBREW = repeat("הילד הלך א ל הג1 בבוקם ושיחק ע ם חברי• עד שהגיע הערכ, ואז חזר הביתה לאכול ארוחה חמה^ פרק 2.", 4);
const GOOD_ENGLISH = repeat("The garden was quiet in the morning, and Anna walked to the river with her brother before school.", 4)
  + " See www.example.org, page 12a, the 3rd note, McDonald and PhD students, iPhone users, J. Smith.";
const POOR_ENGLISH = repeat("The gard3n was qu1et in tHe morning, and Anna wa|ked to thE river w1th her brother bef0re schoo1.", 4);

test("odd-looking words are counted the same way in Hebrew and English", () => {
  const good = B.ocrNoise(GOOD_HEBREW), poor = B.ocrNoise(POOR_HEBREW);
  assert.ok(good.words >= 60);
  assert.equal(good.odd, 0);
  assert.ok(poor.share > 0.15, `poor Hebrew share ${poor.share}`);
  const english = B.ocrNoise(GOOD_ENGLISH), noisy = B.ocrNoise(POOR_ENGLISH);
  assert.equal(english.odd, 0, "web addresses, ordinals, names with capitals and initials are words");
  assert.ok(noisy.share > 0.15, `noisy English share ${noisy.share}`);
  const seen = [];
  B.ocrNoise("שלום עולם ש ם ג1 sh0p", seen);
  assert.deepEqual(seen, ["ש", "ם", "ג1", "sh0p"]);
});

test("a scan's OCR is poor when the book's or the page's share of odd words is high", () => {
  assert.equal(B.poorOcr({ words: 300, odd: 1 }, { words: 5000, odd: 20 }), false, "clean book, clean page");
  assert.equal(B.poorOcr({ words: 300, odd: 2 }, { words: 5000, odd: 150 }), true, "the book's OCR is poor");
  assert.equal(B.poorOcr({ words: 300, odd: 30 }, { words: 5000, odd: 20 }), true, "this page's OCR is poor");
  assert.equal(B.poorOcr({ words: 10, odd: 2 }, { words: 5000, odd: 20 }), false, "too few words on the page to judge it alone");
  assert.equal(B.poorOcr({ words: 100, odd: 5 }, { words: 10, odd: 0 }), true, "small book sample: the page decides");
  assert.equal(B.poorOcr({ words: 0, odd: 0 }, null), false);
});

test("a scan is a page picture painted after all visible text, with the text on it", () => {
  const area = 600 * 800;
  const page = { x1: 0, y1: 0, x2: 600, y2: 800, op: 50 };
  const onPicture = [{ text: "line one of the page", x: 60, xEnd: 540, y: 700, height: 12 }, { text: "line two", x: 60, xEnd: 300, y: 400, height: 12 }];
  // Invisible OCR text (no visible text at all) under a full-page picture.
  assert.equal(B.isScanPage([page], area, -1, 120, onPicture), true);
  // Visible text painted first and then covered by the picture.
  assert.equal(B.isScanPage([page], area, 30, 120, onPicture), true);
  // Text painted over the picture is real page text.
  assert.equal(B.isScanPage([page], area, 80, 120, onPicture), false);
  // No text at all: a plain picture page, not a scan with OCR.
  assert.equal(B.isScanPage([page], area, -1, 0, onPicture), false);
  // A small picture is a figure.
  assert.equal(B.isScanPage([{ x1: 100, y1: 300, x2: 400, y2: 500, op: 50 }], area, -1, 120, onPicture), false);
  // A big figure painted after the text, with the text above and below it.
  const figure = { x1: 40, y1: 200, x2: 560, y2: 720, op: 50 };
  const aroundIt = [{ text: "a paragraph above the figure", x: 60, xEnd: 540, y: 760, height: 12 }, { text: "a caption and more text below it", x: 60, xEnd: 540, y: 120, height: 12 }, { text: "x", x: 300, xEnd: 310, y: 400, height: 12 }];
  assert.equal(B.isScanPage([figure], area, 30, 40, aroundIt), false);
});

test("the scan picture replaces its text in view only; the text stays for reading aloud and search", () => {
  const viewer = read("pdf-viewer.js"), css = read("pdf-viewer.css");
  assert.match(viewer, /Book\.isScanPage\(pageBoxes, area, drawn\.lastVisibleText, drawn\.textOps, book\.pages\[index\]\?\.lines/);
  assert.match(viewer, /if \(!Book\.poorOcr\(section\.nivOcr, book\.ocr\)\) return;/);
  assert.match(viewer, /if \(blankPicture\(crop\)\) continue;\s*hideScanText\(section, index, spread\);/);
  assert.match(css, /\.pdf-scan > \.pdf-scan-text \{[^}]*opacity: 0/);
  assert.doesNotMatch(css, /\.pdf-scan-text \{[^}]*display: none/);
});

test("the progress pill names the section it counts", () => {
  assert.equal(R.sectionKind("Chapter 4: Rivers").words, "this chapter");
  assert.equal(R.sectionKind("3 The Long Road").words, "this chapter");
  assert.equal(R.sectionKind("Introduction").words, "the introduction");
  assert.equal(R.sectionKind("פרק ה").words, "this chapter");
  assert.equal(R.sectionKind("Some Title").words, "this section");
  assert.equal(R.lastPageNote("Part Two: The Sea", "5 Waves"), "next page: Chapter 5");
  assert.equal(R.lastPageNote("Part Two: The Sea", "Waves"), "next page: new chapter");
  assert.equal(R.lastPageNote("Part One: Land", "Part Two: The Sea"), "last page of this part");
  assert.equal(R.lastPageNote("7 Mountains", "8 Valleys"), "last page of this chapter");
  assert.equal(R.lastPageNote("Preface", "1 Mountains"), "last page of the preface");
  assert.equal(R.lastPageNote("Some Title", null), "last page of this section");
  for (const title of ["Introduction", "7 Mountains", "Part One: Land", "Some Title"]) {
    assert.doesNotMatch(R.lastPageNote(title, "x"), /^last page$/, "never a bare 'last page' (reads as the end of the book)");
  }
});

test("the same quote from the same place is one quote", () => {
  assert.equal(R.quoteKey("The  river\nran ‘fast’ ", "12"), R.quoteKey("The river ran 'fast'", "12"));
  assert.notEqual(R.quoteKey("The river ran fast", "12"), R.quoteKey("The river ran fast", "13"));
  assert.notEqual(R.quoteKey("The river ran fast", "12"), R.quoteKey("The river ran", "12"));
  assert.equal(R.quoteKey("   ", "12"), "");
  const notes = read("reader-notes.js");
  assert.match(notes, /const existing = savedQuote\(text, page\);\s*if \(existing\) \{ flashQuote\(existing, comment\); return; \}/);
  assert.match(notes, /quote-flash/);
  assert.match(notes, /copy\.querySelectorAll\("\.quote-flash"\)/, "the flash is not saved into the notes");
});
