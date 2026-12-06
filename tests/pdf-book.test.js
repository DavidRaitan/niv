const test = require("node:test");
const assert = require("node:assert/strict");
const B = require("../pdf-book.js");

const M = (label) => `${label}`;
const line = (text, y, height = 11, x = 72, xEnd = 540) => ({ text, y, height, x, xEnd });

// A page of body text, 792 pt tall, with optional header and footer lines.
function page({ header, footer, body = 6 } = {}) {
  const lines = [];
  if (header) lines.push(line(header, 750, 9));
  for (let index = 0; index < body; index++) lines.push(line(`Body text line ${index} with enough words to be prose.`, 700 - index * 14));
  if (footer) lines.push(line(footer, 40, 9));
  return { lines, width: 612, height: 792 };
}

test("roman numerals convert both ways and reject malformed ones", () => {
  assert.equal(B.toRoman(14), "xiv");
  assert.equal(B.toRoman(1994), "mcmxciv");
  assert.equal(B.fromRoman("xiv"), 14);
  assert.equal(B.fromRoman("XLII"), 42);
  assert.equal(B.fromRoman("iiii"), null);
  assert.equal(B.fromRoman("mix it"), null);
  assert.deepEqual(B.parsePageNumber("— 12 —"), { kind: "arabic", value: 12 });
  assert.deepEqual(B.parsePageNumber("vii"), { kind: "roman", value: 7 });
  assert.equal(B.parsePageNumber("Chapter"), null);
});

test("running headers and page numbers are furniture; body lines are not", () => {
  const pages = [
    page({ header: "Soloveitchik's Children", footer: "12" }),
    page({ header: "14 Introduction", footer: "13" }),
    page({ header: "Soloveitchik's Children", footer: "14" }),
    page({ header: "16 Introduction", footer: "15" })
  ];
  const found = B.findFurniture(pages, 11);
  for (const [index, result] of found.entries()) {
    assert.ok(result.furniture.has(0), `header on page ${index}`);
    assert.ok(result.furniture.has(pages[index].lines.length - 1), `footer on page ${index}`);
    assert.equal(result.furniture.size, 2);
  }
  assert.deepEqual(found[1].printed, { kind: "arabic", value: 14 });
  assert.deepEqual(found[0].printed, { kind: "arabic", value: 12 });
});

test("an ebook with no headers keeps its first and last lines", () => {
  // Tight leading all the way to the edges, the same opening words on every page.
  const pages = Array.from({ length: 5 }, () => ({
    width: 612, height: 792,
    lines: Array.from({ length: 50 }, (_, index) => line(index === 0 ? "I have told you this before, and I will say it again." : `Line ${index} of prose that runs on.`, 780 - index * 15))
  }));
  for (const result of B.findFurniture(pages, 11)) assert.equal(result.furniture.size, 0);
});

test("book page labels come from the PDF, or from printed numbers filled across gaps", () => {
  assert.deepEqual(B.bookPageLabels(["Cover", "i", "ii", "1"], [null, null, null, null]), ["Cover", "i", "ii", "1"]);
  // Labels that just count pages say nothing: use the printed numbers.
  const printed = [null, { kind: "roman", value: 2 }, { kind: "roman", value: 3 }, null, null,
    { kind: "arabic", value: 2 }, { kind: "arabic", value: 3 }, null, { kind: "arabic", value: 5 }];
  const labels = B.bookPageLabels(["1", "2", "3", "4", "5", "6", "7", "8", "9"], printed);
  assert.deepEqual(labels.slice(0, 3), ["i", "ii", "iii"]);
  assert.equal(labels[0], "i");
  assert.equal(labels[7], "4", "a chapter opening with no number is filled in");
  assert.equal(labels[4], null, "between roman and arabic numbering nothing is guessed");
  // A lone stray number (no neighbour agrees) is not trusted.
  assert.deepEqual(B.bookPageLabels(null, [null, { kind: "arabic", value: 90 }, null]), [null, null, null]);
});

test("go to page finds book labels, roman too, and PDF numbers when there are no labels", () => {
  const labels = ["Cover", "i", "ii", "1", "2"];
  assert.equal(B.findBookPage("ii", labels), 2);
  assert.equal(B.findBookPage("II", labels), 2);
  assert.equal(B.findBookPage("2", labels), 4);
  assert.equal(B.findBookPage("9", labels), -1);
  assert.equal(B.findBookPage("3", [null, null, null]), 2);
});

test("a contents page is recognised and its entries parsed", () => {
  const lines = [
    line("Contents", 700, 16),
    line("Preface ix", 660),
    line("Introduction . . . . . . . . 1".replace(/ \. /g, "."), 640),
    line("1. Greenberg, Hartman, Sacks: Three Responses", 620),
    line("to Modernity ........ 13", 606),
    line("The Early Years 15", 592, 11, 100),
    line("Notes 169", 572)
  ];
  assert.equal(B.isContentsPage(lines), true);
  assert.deepEqual(B.parseContents(lines), [
    { title: "Preface", page: "ix", level: 0 },
    { title: "Introduction", page: "1", level: 0 },
    { title: "1. Greenberg, Hartman, Sacks: Three Responses to Modernity", page: "13", level: 0 },
    { title: "The Early Years", page: "15", level: 1 },
    { title: "Notes", page: "169", level: 0 }
  ]);
  assert.equal(B.isContentsPage([line("Chapter One", 700, 16), line("It was a dark night and the wind blew.", 660)]), false);
});

test("Hebrew contents: number first, a part and its first chapter on one line", () => {
  const lines = [
    line("תוכן הענינים", 700, 16),
    line("7 מבוא: עימות הארכיאולוגיה עם התנ\"ך", 660),
    line("חלק א: מיוסף ועד שלמה ......... פרק א: יוסף 12", 640),
    line("15 פרק ב: שעבוד ויציאת מצרים", 620)
  ];
  assert.equal(B.isContentsPage(lines), true);
  assert.deepEqual(B.parseContents(lines), [
    { title: "מבוא: עימות הארכיאולוגיה עם התנ\"ך", page: "7", level: 0 },
    { title: "חלק א: מיוסף ועד שלמה", page: "12", level: 0 },
    { title: "פרק א: יוסף", page: "12", level: 1 },
    { title: "פרק ב: שעבוד ויציאת מצרים", page: "15", level: 0 }
  ]);
});

test("footnotes at the foot of the page are split off and joined per note", () => {
  const lines = [
    line(`Body text of the page that cites a source.${M(3)}`, 700),
    line("More body text that runs on to the end.", 686),
    line(`${M(3)}Wilson, the Tradition of Seven Lean Years, pp. 31-`, 120, 8),
    line("32; and see further below.", 110, 8),
    line("4 Breasted, A History of Egypt, p. 356.", 100, 8)
  ];
  const start = B.footnoteStart(lines, 11, 792);
  assert.equal(start, 2);
  assert.deepEqual(B.splitNotes(lines.slice(start)), [
    { label: "3", text: "Wilson, the Tradition of Seven Lean Years, pp. 31- 32; and see further below." },
    { label: "4", text: "Breasted, A History of Egypt, p. 356." }
  ]);
  // Small text with no marker is a caption, not notes; a page of only small text has no notes.
  assert.equal(B.footnoteStart([lines[0], line("Figure 2. The city wall.", 120, 8)], 11, 792), -1);
  assert.equal(B.footnoteStart([line("1 a", 300, 8), line("2 b", 200, 8)], 11, 792), -1);
});

test("blank, title and body pages", () => {
  const size = { width: 612, height: 792 };
  assert.equal(B.pageKind([], size, 11), "blank");
  assert.equal(B.pageKind([line(" ", 400)], size, 11), "blank");
  assert.equal(B.pageKind([line("Soloveitchik's Children", 500, 24, 180, 432), line("Adam Ferziger", 420, 12, 250, 362)], size, 11), "title");
  assert.equal(B.pageKind([line("For my parents", 500, 11, 256, 356)], size, 11), "title", "a centred dedication");
  assert.equal(B.pageKind(page().lines, size, 11), "body");
});

test("block kinds: chapter and section headings by size, never sentences", () => {
  assert.equal(B.blockKind({ text: "Introduction", size: 22 }, 11), "chapter");
  assert.equal(B.blockKind({ text: "The Early Years", size: 14 }, 11), "heading");
  assert.equal(B.blockKind({ text: "A sentence set large.", size: 14 }, 11), "text");
  assert.equal(B.blockKind({ text: "Body text", size: 11 }, 11), "text");
  assert.equal(B.bodySize([line("short", 1, 22), line("a much longer line of body text here", 1, 11)]), 11);
});

test("back-of-book notes split into chapter groups that each start again at 1", () => {
  const groups = B.parseEndnotes([
    { text: "Notes" },
    { text: "Introduction 1. Ralph Waldo Emerson, “Worship,” 215." },
    { text: "2. Pew Research Center, report, 2013." },
    { text: "3. See vol. 2. And compare note 4. there." },
    { text: "Chapter 1" },
    { text: "1. “A classic mitnagged” are the words he used for" },
    { text: "invitations for personal conversations." },
    { text: "2. Later published. 3. Greenberg’s first pulpit." },
    { text: "Ibid., 12. Chapter 2 1. Hartman, A Living Covenant, 8." }
  ]);
  assert.deepEqual(groups.map(group => group.heading), ["Introduction", "Chapter 1", "Chapter 2"]);
  assert.deepEqual(groups[0].notes.map(note => note.label), ["1", "2", "3"]);
  assert.equal(groups[0].notes[2].text, "See vol. 2. And compare note 4. there.", "numbers inside a note do not start notes");
  assert.equal(groups[1].notes[0].text, "“A classic mitnagged” are the words he used for invitations for personal conversations.");
  assert.equal(groups[1].notes[0].block, 5);
  assert.deepEqual(groups[1].notes.map(note => note.label), ["1", "2", "3"]);
  assert.equal(groups[1].notes[2].text, "Greenberg’s first pulpit. Ibid., 12.");
  assert.equal(groups[2].notes[0].text, "Hartman, A Living Covenant, 8.");
});

test("a notes heading names its chapter", () => {
  assert.equal(B.sameSection("Chapter 1", "1. Greenberg, Hartman, Sacks"), true);
  assert.equal(B.sameSection("Chapter 2", "1. Greenberg, Hartman, Sacks"), false);
  assert.equal(B.sameSection("Chapter IV", "4. Post-Holocaust Theology"), true);
  assert.equal(B.sameSection("Introduction", "Introduction"), true);
  assert.equal(B.sameSection("Conclusion", "Conclusion: Soloveitchik’s Children and the Future"), true);
  assert.equal(B.sameSection("Introduction", "Preface"), false);
});

test("markers map to the note of their own chapter, by name or by run of numbers", () => {
  const groups = B.parseEndnotes([
    { text: "Introduction 1. Intro one. 2. Intro two." },
    { text: "Chapter 1 1. One-one. 2. One-two. 3. One-three." },
    { text: "Chapter 2 1. Two-one." }
  ]);
  assert.equal(B.resolveEndnote("2", "Introduction", 0, groups).note.text, "Intro two.");
  assert.equal(B.resolveEndnote("2", "1. Greenberg, Hartman, Sacks", 1, groups).note.text, "One-two.");
  assert.equal(B.resolveEndnote("1", "2. The Influence of Soloveitchik", 2, groups).note.text, "Two-one.");
  assert.equal(B.resolveEndnote("3", "Introduction", 0, groups), null, "the right chapter has no note 3");
  // No name to go by: the k-th run of markers is the k-th group.
  const runs = B.markerRuns(["1", "2", "1", "2", "3", "1"]);
  assert.deepEqual(runs, [0, 0, 1, 1, 1, 2]);
  assert.equal(B.resolveEndnote("3", "", runs[4], groups).note.text, "One-three.");
  assert.equal(B.resolveEndnote("1", "Part Two", runs[5], groups).note.text, "Two-one.");
});
