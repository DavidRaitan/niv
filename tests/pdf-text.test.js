const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../pdf-text.js");

const item = (str, x, y, size, width, hasEOL = false) => ({ str, transform: [size, 0, 0, size, x, y], width, height: size, hasEOL });

test("letter-spaced headings collapse, real word gaps stay", () => {
  // What pdf.js 6 returns for "REV: JANUARY 4, 2023" set with 2.5 pt tracking.
  const lines = T.textItemsToLines([
    item("R E V :", 72, 740, 9, 28.5), item(" ", 100.5, 740, 9, 7.5), item("J A N U A R Y", 108, 740, 9, 57),
    item(" ", 165, 740, 9, 7.5), item("4 ,", 172.5, 740, 9, 10), item(" ", 182.5, 740, 9, 7.5), item("2 0 2 3", 190, 740, 9, 27.5, true),
    item("N 2 - 2 1 5 - 0 3 2", 72, 725, 9, 61)
  ]);
  assert.deepEqual(lines.map(line => line.text), ["REV: JANUARY 4, 2023", "N2-215-032"]);
});

test("short codes with uneven tracking collapse; prose and tables do not", () => {
  assert.equal(T.collapseLetterSpacing("N2 -2 1 5 -0 32"), "N2-215-032");
  assert.equal(T.collapseLetterSpacing("I am at a desk"), "I am at a desk");
  assert.equal(T.collapseLetterSpacing("a b"), "a b");
  // Digits spread across a table row (wide advance per glyph) stay apart.
  assert.equal(T.collapseLetterSpacing("1 2 3 4", item("1 2 3 4", 0, 0, 10, 300)), "1 2 3 4");
});

test("words split at ligatures join; real words stay apart", () => {
  assert.equal(T.repairWords("It was effec tive and the competi tion grew in the of fice."), "It was effective and the competition grew in the office.");
  assert.equal(T.repairWords("Tie the knot at a set time."), "Tie the knot at a set time.");
  assert.equal(T.repairWords("Manage ment was signi ficant."), "Management was significant.");
});

test("a glued middle initial gets its spaces back", () => {
  assert.equal(T.repairWords("RICHARDS.RUBACK"), "RICHARD S. RUBACK");
  assert.equal(T.repairWords("Visit WWW.EXAMPLES.COM today"), "Visit WWW.EXAMPLES.COM today");
});

test("larger short lines become headings and do not run into the paragraph", () => {
  const blocks = T.linesToBlocks([
    { text: "Recommendation", x: 54, y: 633, height: 16.5 },
    { text: "Dahra Allen should hire Mr. D as Director of Sales, subject to reference", x: 54, y: 607, height: 12 },
    { text: "checks and a pay package.", x: 54, y: 589, height: 12 },
    { text: "1. Proven sales management.", x: 58, y: 560, height: 12 },
    { text: "2. Fit with the buyer.", x: 58, y: 540, height: 12 }
  ]);
  assert.deepEqual(blocks.map(block => block.text), [
    "Recommendation",
    "Dahra Allen should hire Mr. D as Director of Sales, subject to reference checks and a pay package.",
    "1. Proven sales management.",
    "2. Fit with the buyer."
  ]);
  assert.deepEqual([...T.headingIndexes(blocks)], [0]);
});

test("running headers, footers and page numbers are found; a large title on page 1 is kept", () => {
  const pages = [1, 2, 3, 4].map(n => [
    ...(n === 1 ? [{ text: "Chem-Ecol: Choosing a Director", size: 24 }] : []),
    { text: ["Alpha opens", "Beta follows", "Gamma argues", "Delta ends"][n - 1] + " the chapter.", size: 12 },
    { text: "Chem-Ecol: Choosing a Director", size: 6 },
    { text: `Page ${n} of 4`, size: 6 }
  ]);
  const running = T.findRunningParagraphs(pages);
  assert.deepEqual([...running[0]].sort(), [2, 3]);
  assert.deepEqual([...running[3]].sort(), [1, 2]);
  assert.deepEqual([...T.findRunningParagraphs([["Intro text"], ["- 2 -", "More text"]])[1]], [0]);
});

test("prose check skips labels and codes", () => {
  assert.equal(T.looksLikeProse("PAGE 1 N2-215-032 REV: JANUARY 4, 2023"), false);
  assert.equal(T.looksLikeProse("RICHARD S. RUBACK ROYCE YUDKOFF"), false);
  assert.equal(T.looksLikeProse("Dahra Allen bought a small, under-used oil-recycling company with debt and must pick a director."), true);
});
