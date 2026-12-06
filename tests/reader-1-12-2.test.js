// Regression tests for the 1.12.2 reader fixes. Every sample is made up.
const test = require("node:test");
const assert = require("node:assert/strict");
const B = require("../pdf-book.js");

const line = (text, y, { height = 10, x = 72, xEnd = 540 } = {}) => ({ text, y, height, x, xEnd });

test("contents: heading lines without a page stand alone as group labels", () => {
  // Why: lines without a number were all glued onto the next numbered line,
  // so "INDEX PART I … Item 1 … a) …" became one entry.
  const page = [
    line("ACME HOLDINGS", 735, { x: 240, xEnd: 370 }),
    line("QUARTERLY REPORT", 719, { x: 260, xEnd: 350 }),
    line("INDEX", 687, { x: 290, xEnd: 320 }),
    line("PART I. MONEY MATTERS", 656, { x: 47 }),
    line("Item 1. Statements", 633, { x: 88 }),
    line("a) Earnings for the Six Months Ended March 31, 2031", 610, { x: 135 }),
    line("and 2030 3", 599, { x: 150 }),
    line("b) Notes to the Statements 8", 576, { x: 135 }),
    line("c) Cash and Debt 12", 553, { x: 135 }),
    line("d) Taxes 14", 541, { x: 135 }),
    line("Item 2. Outlook and Plans 20", 530, { x: 88 }),
    line("Item 3. Controls 24", 507, { x: 88 }),
    line("PART II. OTHER MATTERS", 484, { x: 47 }),
    line("Item 1. Lawsuits 31", 461, { x: 88 }),
    line("Item 2. Exhibits 33", 438, { x: 88 }),
    line("SIGNATURES 35", 415, { x: 47 })
  ];
  assert.equal(B.isContentsPage(page, false, 40), true);
  const entries = B.parseContents(page, 40);
  assert.deepEqual(entries.map(entry => [entry.title, entry.page, Boolean(entry.group)]), [
    ["PART I. MONEY MATTERS", null, true],
    ["Item 1. Statements", null, true],
    ["a) Earnings for the Six Months Ended March 31, 2031 and 2030", "3", false],
    ["b) Notes to the Statements", "8", false],
    ["c) Cash and Debt", "12", false],
    ["d) Taxes", "14", false],
    ["Item 2. Outlook and Plans", "20", false],
    ["Item 3. Controls", "24", false],
    ["PART II. OTHER MATTERS", null, true],
    ["Item 1. Lawsuits", "31", false],
    ["Item 2. Exhibits", "33", false],
    ["SIGNATURES", "35", false]
  ]);
  // Three steps of indentation: part, item, lettered statement.
  assert.deepEqual(["Item 1. Statements", "c) Cash and Debt", "Item 2. Outlook and Plans", "SIGNATURES"].map(title => entries.find(entry => entry.title === title).level), [1, 2, 1, 0]);
  // A part label is a top-level group; it opens where its first entry is.
  const part = entries.find(entry => entry.title.startsWith("PART II"));
  assert.equal(part.level, 0);
  assert.equal(part.nextPage, "31");
  // A title that wraps (the next line starts in lower case) still joins.
  const wrapped = B.parseContents([
    line("Contents", 700, { height: 16 }),
    line("1. A Long Title That Runs Over", 680), line("onto a second line 13", 668),
    line("2. Short 20", 650), line("3. Shorter 31", 632)
  ], 60);
  assert.deepEqual(wrapped.map(entry => entry.title), ["1. A Long Title That Runs Over onto a second line", "2. Short", "3. Shorter"]);
});

const FB = require("../file-book.js");
const prose = n => Array.from({ length: n }, (_, i) => `This is sentence ${i} of a made up paragraph, written only for tests.`).join(" ");

test("file books: a typed-out contents list is the book's own, and 'Contents' is never an entry", () => {
  // Why: a DOCX with a "Contents." heading over plain lines made the heading
  // a chapter (its front matter hung under it) and a second, generated list.
  const blocks = [
    { type: "heading", level: 1, text: "Contents." },
    { type: "paragraph", text: "A Word Before" },
    { type: "paragraph", text: "PART ONE · Rivers and Roads" },
    { type: "paragraph", text: "Chapter One. The River" },
    { type: "paragraph", text: "PART TWO · Towns" },
    { type: "paragraph", text: "Chapter Two. The Market Square" },
    { type: "heading", level: 2, text: "A Word Before" }, { type: "paragraph", text: prose(60) },
    { type: "heading", level: 1, text: "PART ONE" }, { type: "heading", level: 2, text: "THE RIVER" }, { type: "paragraph", text: prose(80) },
    { type: "heading", level: 1, text: "PART TWO" }, { type: "heading", level: 2, text: "THE MARKET SQUARE" }, { type: "paragraph", text: prose(80) }
  ];
  const book = FB.buildBook({ title: "", sections: [{ blocks }] }, { kind: "docx" });
  assert.equal(book.hasContents, true);
  assert.deepEqual(book.contents, [], "no second, generated list");
  const toc = book.blocks.find(block => block.type === "toc");
  assert.deepEqual(toc.entries.map(entry => [entry.title, entry.level, book.blocks[entry.at]?.text]), [
    ["A Word Before", 0, "A Word Before"],
    ["PART ONE · Rivers and Roads", 0, "PART ONE"],
    ["Chapter One. The River", 1, "THE RIVER"],
    ["PART TWO · Towns", 0, "PART TWO"],
    ["Chapter Two. The Market Square", 1, "THE MARKET SQUARE"]
  ]);
  const titles = book.rail.map(entry => entry.title);
  assert.ok(!titles.some(title => /contents/i.test(title)), "the rail has no Contents item");
  assert.deepEqual(titles.slice(0, 2), ["A Word Before", "PART ONE"], "front matter is its own rail item");

  // A generated list never lists the book's own "Contents" heading either.
  const generated = FB.buildBook({ title: "", sections: [{ blocks: [
    { type: "heading", level: 1, text: "Table of Contents:" }, { type: "paragraph", text: prose(20) },
    { type: "heading", level: 1, text: "First" }, { type: "paragraph", text: prose(60) },
    { type: "heading", level: 1, text: "Second" }, { type: "paragraph", text: prose(60) },
    { type: "heading", level: 1, text: "Third" }, { type: "paragraph", text: prose(60) }
  ] }] }, { kind: "markdown" });
  assert.deepEqual(generated.contents.map(entry => entry.title), ["First", "Second", "Third"]);
});

test("contents: a back-of-book index is a list of links, never chapters", () => {
  // Why: an index page passed as a contents page, and its hundreds of page
  // numbers became chapter starts (a rule and a gap above a picture).
  const index = [
    { title: "Acorn, Lady 55", page: "55" }, { title: "Alder Street 15, 61,", page: "76" },
    { title: "Amber Lake", page: "129" }, { title: "Ash, Tom 127,", page: "139" },
    { title: "Aster, king of Nowhere", page: "128" }, { title: "Avens, Miss", page: "85" },
    { title: "Azure Bay 25, 32,", page: "150" }
  ];
  assert.equal(B.isIndexList(index), true);
  const contents = ["One", "Two", "Three", "Four", "Five", "Six", "Seven"].map((title, i) => ({ title: `${i + 1}. ${title}`, page: String(1 + i * 20) }));
  assert.equal(B.isIndexList(contents), false);
  // Dates in titles are not page lists.
  assert.equal(B.isIndexList(["March 31, 2031", "June 30, 2031 and 2030", "May 1, 2031", "July 4, 2031", "Notes", "Taxes"].map((title, i) => ({ title, page: String(3 + i * 4) }))), false);
  // Two parts that each restart their numbering are still a contents list.
  const restarted = [...contents.slice(0, 4), ...contents.slice(0, 4)];
  assert.equal(B.isIndexList(restarted), false);
});

const T = require("../pdf-text.js");
test("ligatures lost as U+0000 are rebuilt right in common words, rare ones included", () => {
  // Why: "ba\0ed", "tra\0c", "a\0ict", "o\0ine", "shu\0e" came back as
  // bafled, trafic, affict, offine, shufle. Each word is checked the way a
  // font sets it: the longest ligature (ffi, ffl, ff, fi, fl) becomes U+0000.
  const words = `baffled traffic afflict affliction offline shuffle shuffled shuffling raffle muffled ruffled waffle
    effect effort offer office official affair afford affirm affirmation suffer sufficient difficult different
    differ indifferent ineffective unofficial insufficient coffee coffin muffin buffer buffalo stuffed staffing
    stiffness jiffy taffy griffin traffic gifford jefferson suffrage affront affiliate affluent effluent
    reflect deflect inflate conflict influence flow flight field fierce fiery fiend afloat? rifle trifle stifle
    scientific definition confident benefit specific satisfied identified justified modified simplified
    qualified unified clarifies defiance defies defied profit profile proficient off staff cliff sheriff
    first fifty finish final fly floor fluent self shelf briefly`.split(/\s+/).filter(word => word && !word.endsWith("?"));
  const wrong = words.filter(word => T.repairLigatures(word.replace(/ffi|ffl|ff|fi|fl/g, "\u0000")) !== word);
  assert.deepEqual(wrong, []);
});

test("right-to-left lines: words keep their spaces and mirrored brackets turn back", () => {
  // Why: Hebrew words come leftwards, so the gap before each word was read
  // as negative and words ran together; brackets stored as drawn read ")…(".
  const item = (str, x, width, y = 700) => ({ str, transform: [12, 0, 0, 12, x, y], width, height: 12, dir: "rtl" });
  const [line] = T.textItemsToLines([item("פרק", 470, 20), item("ב", 455, 8), item(":", 451, 3), item("גן", 430, 14), item("ירוק", 400, 26)]);
  assert.equal(line.text, "פרק ב: גן ירוק");
  const page = T.textItemsToLines([
    item("ספר", 470, 20, 700), item(")", 462, 4, 700), item("חלק", 442, 20, 700), item("(", 438, 4, 700),
    item("שיר", 470, 20, 680), item(")", 462, 4, 680), item("שני", 442, 20, 680), item("(", 438, 4, 680),
    item("Latin (kept)", 100, 60, 660)
  ].map(entry => entry.str.startsWith("Latin") ? { ...entry, dir: "ltr" } : entry), { markers: true });
  assert.deepEqual(page.map(entry => entry.text), ["ספר (חלק)", "שיר (שני)", "Latin (kept)"]);
  // A page whose brackets already read the right way is left alone.
  const fine = T.textItemsToLines([item("ספר (חלק) טוב", 400, 90)], { markers: true });
  assert.equal(fine[0].text, "ספר (חלק) טוב");
});

test("scanned notes: misread labels, lost labels and specks pair by order and place, never wrongly", () => {
  // Why: on OCR pages a label read "2s" sat on its own small line, a
  // carried-on line "188) and 25" passed for note 188, a note whose label
  // came out as a quote mark was left out of the notes, and a raised speck
  // "o" in a table opened an empty note.
  const note = (text, y, { x = 44, height = 10, xEnd = 360 } = {}) => ({ text, y, x, height, xEnd });
  const notes = B.splitNotes([
    note("31 Hill Papers, box 2.", 140),
    note("2s", 128, { x: 42, xEnd: 48, height: 6.5 }), note("Minutes of the Garden Club, March 3, 1911, p.", 124, { x: 48 }),
    note("188) and 25, 1912, p. 190.", 114, { x: 33 }),
    note("“Rowe, op. cit., p. 12.", 102),
    note("34 Lane, ibid.", 90)
  ]);
  assert.deepEqual(notes.map(item => [item.label, item.text]), [
    ["31", "Hill Papers, box 2."],
    ["25", "Minutes of the Garden Club, March 3, 1911, p. 188) and 25, 1912, p. 190."],
    ["", "“Rowe, op. cit., p. 12."],
    ["34", "Lane, ibid."]
  ]);
  // Markers 31…34 with a speck "o" among them: 32 has no note on this page
  // (a label misread as "2s" is 25, not 32), 33 takes the one note with no label.
  assert.deepEqual(B.matchNotes(["31", "o", "32", "33", "34"], [
    { label: "31", text: "a" }, { label: "", text: "b" }, { label: "34", text: "c" }
  ]), [0, -1, -1, -1, 2], "two markers for one free note: neither is paired");
  assert.deepEqual(B.matchNotes(["31", "o", "33", "34"], [
    { label: "31", text: "a" }, { label: "", text: "b" }, { label: "34", text: "c" }
  ]), [0, -1, 1, 2], "the speck never takes a note by its place");
  // A label with nothing after it is not a note.
  assert.deepEqual(B.splitNotes([note("o", 60), note("100. oo otal", 50)]).map(item => item.label), ["100"]);

  // A note whose label OCR lost, right above the first labelled note and
  // starting where it starts, belongs to the notes.
  const body = (text, y) => ({ text, y, x: 32, height: 12, xEnd: 368 });
  const page = [body("Body text of the page that runs on and on.", 400), body("More body text, the last line.", 300),
    note("\"Pool, The Old Streets, p. 4.", 106, { x: 42 }), note("24 Ibid.", 92, { x: 42 })];
  assert.equal(B.footnoteStart(page, 12, 792), 2);
});

test("running heads that OCR spaced differently on each page are still heads", () => {
  // Why: "86 / CITY YEAR BOOK, 1 9 7 3" and "88 / CITY YEARBOOK, 1973" did
  // not match, so the head stayed in the text and its page number became a
  // note marker.
  const pageOf = (head, n) => ({ width: 612, height: 792, lines: [
    { text: head, y: 760, x: 40, height: 10, xEnd: 300 },
    { text: `Body line one of page ${n}, long enough to be text.`, y: 700, x: 40, height: 12, xEnd: 560 },
    { text: "Body line two, also long enough to be the text.", y: 686, x: 40, height: 12, xEnd: 560 },
    { text: "24 Ibid., p. 3.", y: 60, x: 50, height: 10, xEnd: 200 },
    { text: "25 Ibid., p. 3.", y: 48, x: 50, height: 10, xEnd: 200 }
  ] });
  const found = B.findFurniture([
    pageOf("86 / CITY YEARBOOK, 1973", 1), pageOf("CITY HISTORY 87", 2),
    pageOf("88 / CITY YEAR BOOK, 1 9 7 3", 3), pageOf("CITY HISTORY 89", 4)
  ], 12);
  assert.deepEqual(found.map(result => result.furniture.has(0)), [true, true, true, true]);
  assert.equal(found[0].printed?.value, 86);
  // Notes at the foot that read alike are never taken for a running foot.
  assert.ok(found.every(result => !result.furniture.has(3) && !result.furniture.has(4)));
});

test("a page number set on its own line wins over a running head that ends in a number", () => {
  // Why: a report's top line names the section ("Item 2, 5", then "Item 6");
  // read as a running head, its last digit was taken for the page number and
  // pages 56 and 57 were labelled 5 and 6. The bare number at the foot is it.
  const sheet = (head, n) => ({ width: 612, height: 792, lines: [
    { text: head, y: 760, x: 40, height: 10, xEnd: 200 },
    { text: `Body line one of sheet ${n}, long enough to be text.`, y: 700, x: 40, height: 12, xEnd: 560 },
    { text: "Body line two, also long enough to be the text.", y: 686, x: 40, height: 12, xEnd: 560 },
    { text: String(n), y: 40, x: 300, height: 10, xEnd: 312 }
  ] });
  const found = B.findFurniture([
    sheet("Item 1A", 54), sheet("Item 1A", 55), sheet("Item 2, 5", 56), sheet("Item 6", 57)
  ], 12);
  assert.deepEqual(found.map(result => result.printed?.value), [54, 55, 56, 57]);
});

test("a preface set before the contents is its own rail item and holds no chapters", () => {
  // Why: the preface before the contents page was missing from the rail; once
  // added, the first listed entry (set indented like the chapters) hung under it.
  const R = require("../reader-book.js");
  const items = R.railItems([
    { title: "Preface", index: 2, level: 0, front: true },
    { title: "Introduction: Old Stones", index: 6, level: 1 },
    { title: "Part One", index: 10, level: 0 },
    { title: "Chapter 1", index: 11, level: 1 }
  ]);
  assert.deepEqual(items.map(item => [item.title, item.level, item.parent?.title ?? null]), [
    ["Preface", 0, null], ["Introduction: Old Stones", 0, null], ["Part One", 0, null], ["Chapter 1", 1, "Part One"]
  ]);
});

test("two pages side by side: the pill names the left page of the row being read", () => {
  const js = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "pdf-viewer.js"), "utf8");
  assert.match(js, /classList\.contains\("niv-spread"\)\) \{\s*const right = sections\[current\]/);
  assert.match(js, /Math\.abs\(right\.top - left\.top\) < 2 && left\.left < right\.left\) current -= 1/);
});

test("a right-to-left note's short last line carries the note on, even when it opens a bracket", () => {
  // Why: once brackets were mirrored, a note's last line starting with "("
  // and ending short of the left edge read as a new indented note, which threw
  // the pairing of markers off for the rest of the page. RTL notes indent
  // from the right edge. Made-up lines.
  const notes = B.splitNotes([
    { text: "20 שורה ראשונה של הערה מומצאת ארוכה", x: 40, xEnd: 550, y: 100, height: 10 },
    { text: "המשך ההערה בשורה מלאה עד הקצה השמאלי", x: 40, xEnd: 560, y: 88, height: 10 },
    { text: "(מקור מומצא, עמ' 5)", x: 300, xEnd: 560, y: 76, height: 10 },
    { text: "21 הערה שנייה קצרה ומומצאת", x: 200, xEnd: 550, y: 64, height: 10 }
  ]);
  assert.deepEqual(notes.map(note => note.label), ["20", "21"]);
  assert.match(notes[0].text, /\(מקור מומצא/u);
});

test("margin numbers: the PDF count fills pages with no printed number only when every printed number read is the PDF count", () => {
  // Why: a scan whose opening pages print their numbers (equal to the PDF
  // count) and whose body numbers cannot be read lost every margin number
  // after the opening. A book with its own numbering still leaves them blank.
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "pdf-viewer.js"), "utf8");
  assert.match(source, /labelsOwnCount = !read\.length \|\| read\.every\(\(\[value, at\]\) => value === String\(at \+ 1\)\)/);
  assert.match(source, /return labelsOwnCount \? String\(index \+ 1\) : "";/);
});
