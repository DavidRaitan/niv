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

const raised = label => `${label}`;

test("a symbol key in the lower page becomes notes, even when listed first, and symbols glued to names become markers", () => {
  const lines = [
    line(`* retired; ${raised("†")}Prize winner`, 90, 8),
    line("Board of Advisers", 670, 14),
    line("Ann Example*, Ben Sample†, Cora Test*†", 640),
    line("Body text with enough words to be prose on this page.", 626)
  ];
  const keys = B.symbolKeyLines(lines, 11, 792);
  assert.deepEqual(keys, [0]);
  assert.deepEqual(B.splitNotes(keys.map(index => lines[index])), [
    { label: "*", text: "retired" },
    { label: "†", text: "Prize winner" }
  ]);
  const marked = B.markSymbolRefs(lines[2].text, ["*", "†"]);
  assert.equal(marked, `Ann Example${raised("*")}, Ben Sample${raised("†")}, Cora Test${raised("*")}${raised("†")}`);
  assert.equal(B.markSymbolRefs("5 * 3 = 15 and a * b", ["*"]), "5 * 3 = 15 and a * b", "a free-standing symbol is not a marker");
  // A small line in the upper page, or one with bigger text under it, is not a key.
  assert.deepEqual(B.symbolKeyLines([line("* a small line near the top", 700, 8), line("Body", 600)], 11, 792), []);
  assert.deepEqual(B.symbolKeyLines([line("* Caption over a title", 300, 8), line("Big Title", 280, 20)], 11, 792), []);
});

test("a scanned page's notes whose numbers were lost start on an indented line or after a wider gap", () => {
  const at = (text, y, x) => line(text, y, 9, x);
  const notes = B.splitNotes([
    at(`${raised("4")}Example, A Made-Up Book (Nowhere, 1900), p. 12; and`, 130, 44),
    at("see further the second volume.", 120, 35),
    at("\"Sample Minutes, Vol. 2, p. 7.", 110, 44),
    at(`${raised("6")}Ibid., p. 9.`, 100, 44),
    at("Test, op. cit., p. 3.", 85, 35)
  ]);
  assert.deepEqual(notes.map(note => note.label), ["4", "", "6", ""]);
  assert.equal(notes[0].text, "Example, A Made-Up Book (Nowhere, 1900), p. 12; and see further the second volume.");
  assert.equal(notes[1].text, "\"Sample Minutes, Vol. 2, p. 7.");
  // Markers pair with those unlabelled notes in order, between the notes they do match.
  assert.deepEqual(B.matchNotes(["4", "5", "6", "7"], notes), [0, 1, 2, 3]);
  assert.deepEqual(B.matchNotes(["4", "x", "y", "6"], notes), [0, -1, -1, 2], "two markers for one unlabelled note stay unmatched");
  // A symbol note serves every marker with that symbol.
  assert.deepEqual(B.matchNotes(["*", "*"], [{ label: "*", text: "retired" }]), [0, 0]);
});

test("numbered chapter headings in a notes section start groups, not note 1", () => {
  const groups = B.parseEndnotes([
    { text: "Notes", heading: true },
    { text: "1. The First Chapter", heading: true },
    { text: "1. Example, A Book, 12." },
    { text: "2. Sample, Another Book, p. 489" },
    { text: "3. Test, Third Book, 5." },
    { text: "2. The Second Chapter", heading: true },
    { text: "1. Second chapter's first note." }
  ]);
  assert.deepEqual(groups.map(group => group.heading), ["1. The First Chapter", "2. The Second Chapter"]);
  assert.deepEqual(groups[0].notes.map(note => note.label), ["1", "2", "3"]);
  assert.equal(groups[0].notes[1].text, "Sample, Another Book, p. 489", "a note ending in a page number is not glued to the next");
  // "p. 489 3. Name" inside one block still starts note 3.
  const glued = B.parseEndnotes([{ text: "1. The First Chapter", heading: true }, { text: "1. One. 2. Sample, Book, p. 489 3. Test, Book, 5." }]);
  assert.deepEqual(glued[0].notes.map(note => note.text), ["One.", "Sample, Book, p. 489", "Test, Book, 5."]);
  // The chapter's notes heading matches its "1: The First Chapter" in the contents, not another chapter.
  assert.equal(B.sameSection("1. The First Chapter", "1: The First Chapter"), true);
  assert.equal(B.sameSection("1. The First Chapter", "Chapter 1: The First Chapter"), true);
  assert.equal(B.sameSection("1. The First Chapter", "1: Something Else"), false);
  assert.equal(B.sameSection("1. The First Chapter", "2: The Second Chapter"), false);
  assert.equal(B.sameSection("1. The First Chapter", "Part One: The Beginning"), false);
  // The chapter title wins over the part it sits in.
  assert.equal(B.resolveEndnote("1", ["2: The Second Chapter", "Part One: The Beginning"], 0, groups).note.text, "Second chapter's first note.");
});

test("contents page numbers fit the file and run up the list; numbered titles stay whole", () => {
  // A report's index: a title that wraps after a year, and the page on the next line.
  const merged = [
    line("Item 1. Summary of the Year 3", 680),
    line("a) Statements for the Year Ended June 30, 2024", 660),
    line("and 2023 4", 648),
    line("b) Notes to the Statements 9", 630),
    line("Item 2. Risk Factors 21", 610)
  ];
  assert.equal(B.isContentsPage(merged, false, 40), true);
  assert.deepEqual(B.parseContents(merged, 40).map(entry => [entry.title, entry.page]), [
    ["Item 1. Summary of the Year", "3"],
    ["a) Statements for the Year Ended June 30, 2024 and 2023", "4"],
    ["b) Notes to the Statements", "9"],
    ["Item 2. Risk Factors", "21"]
  ]);
  // Without the page count, the order of numbers alone still drops "2024".
  assert.deepEqual(B.parseContents(merged).map(entry => entry.page), ["3", "4", "9", "21"]);

  // "Chapter 3" over its title line heads that entry; a list of only "Psalm N" has no page numbers.
  const chapters = [
    line("Contents", 700, 16),
    line("Chapter 1", 680), line("The Beginning 1", 668),
    line("Chapter 2", 650), line("The Middle Part 17", 638),
    line("Chapter 3", 620), line("The End 40", 608)
  ];
  assert.deepEqual(B.parseContents(chapters, 60).map(entry => [entry.title, entry.page]), [
    ["Chapter 1 The Beginning", "1"], ["Chapter 2 The Middle Part", "17"], ["Chapter 3 The End", "40"]
  ]);
  const psalms = [line("Contents", 700, 16), line("Psalm 1", 680), line("Psalm 23", 660), line("Psalm 90", 640), line("Psalm 121", 620)];
  assert.deepEqual(B.parseContents(psalms, 30).map(entry => [entry.title, entry.page]), [
    ["Psalm 1", null], ["Psalm 23", null], ["Psalm 90", null], ["Psalm 121", null]
  ]);

  // A back-of-book index runs in order of its words, not its pages: every entry stays.
  const index = [line("Index", 700, 16), line("Abbey 40", 680), line("Bread 12", 668), line("Cities 33", 656), line("Desert 5", 644), line("Exile 51", 632)];
  assert.deepEqual(B.parseContents(index, 60).map(entry => entry.page), ["40", "12", "33", "5", "51"]);

  // A page of figures after the contents page is not more contents.
  const table = [
    line("Revenue:", 700), line("Product $ 1,234 $ 1,100", 688), line("Service 2,345 2,001", 676),
    line("Total 3,579 3,101", 664), line("Net change (3) (10)", 652), line("Basic $ 0.42 $ 0.39", 640)
  ];
  assert.equal(B.isContentsPage(table, true, 40), false);
});

test("the page number is the one that changes, wherever the PDF lists it", () => {
  // A report: two running heads with fixed numbers ("Part I", "Item 1") and the
  // page number listed third, before the body text above it.
  const pages = [7, 8, 9, 10].map(number => {
    const body = page({ body: 6 }).lines;
    return { lines: [line("PART I", 760, 8), line("Item 1", 750, 8), line(String(number), 30, 10), ...body], width: 612, height: 792 };
  });
  const found = B.findFurniture(pages, 11);
  assert.deepEqual(found.map(result => result.printed?.value), [7, 8, 9, 10]);
  for (const result of found) assert.ok(result.furniture.has(2), "the page number is furniture");
  assert.deepEqual(B.bookPageLabels(null, found.map(result => result.printed)), ["7", "8", "9", "10"]);
});

test("OCR'd running heads are found by fuzzy letters and by page numbers in sequence, spreads too", () => {
  const scan = (head, n) => ({ width: 612, height: 792, lines: [
    line(head, 760, 10),
    line(`Body of page ${n}, a sentence long enough to be prose text.`, 700, 11),
    line("Another body line that runs on like prose does here.", 686, 11)
  ] });
  // A verso head OCR'd three ways, and recto heads naming their section.
  const found = B.findFurniture([
    scan("8 JUDAISM AND ISLAM.", 1), scan("INTELLIGENCE OF THE JEWS. 9", 2),
    scan("10 JDDAISM AND ISLAM.", 3), scan("POWER OF THE JEWS. 11", 4),
    scan("12 JUDATSM AND ISLAM.", 5)
  ], 11);
  assert.deepEqual(found.map(result => result.furniture.has(0)), [true, true, true, true, true]);
  assert.ok(found.every(result => !result.furniture.has(1)));
  // Two printed pages per PDF page: the numbers climb by two.
  const spread = B.findFurniture([
    scan("4 THE BOOK OF DAYS THE FIRST LECTURE 5", 1), scan("6 THE BOOK OF DAYS", 2),
    scan("8 THE B0OK OF DAYS THE FIRST LECTUKE 9", 3), scan("10 THE BOOK OF DAYS", 4)
  ], 11);
  assert.deepEqual(spread.map(result => result.furniture.has(0)), [true, true, true, true]);
});

test("a wide scan with text in both halves is a two-page spread", () => {
  const halves = [...Array(8)].map((_, i) => line("Some words of the page", 700 - i * 14, 11, i % 2 ? 640 : 80));
  assert.equal(B.isSpread(1200, 800, halves), true);
  // Text on one side only: a wide plate with a caption, not a spread.
  assert.equal(B.isSpread(1200, 800, halves.map(l => ({ ...l, x: 80 }))), false);
  // An upright page is never a spread.
  assert.equal(B.isSpread(612, 792, halves), false);
  assert.equal(B.isSpread(1200, 800, halves.slice(0, 3)), false);
});

test("the book starts at the first page of real prose after the contents", () => {
  const pages = [
    { kind: "title", words: 3 }, { kind: "body", words: 12 }, { kind: "contents", words: 140 },
    { kind: "body", words: 20 }, { kind: "blank", words: 0 }, { kind: "body", words: 310 }
  ];
  assert.equal(B.firstReadingPage(pages, 2), 5);
  // No contents page: the first full page anywhere.
  assert.equal(B.firstReadingPage(pages, -1), 5);
  // Only short pages: the first body page after the contents.
  assert.equal(B.firstReadingPage(pages.slice(0, 5), 2), 3);
  assert.equal(B.firstReadingPage([], -1), 0);
});
