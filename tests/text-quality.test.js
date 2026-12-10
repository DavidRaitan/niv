// Text quality rules, with made-up samples shaped like scanned-book OCR.
const test = require("node:test");
const assert = require("node:assert/strict");
const Q = require("../text-quality.js");

test("clearly broken OCR is gibberish", () => {
  for (const line of [
    "qwer^-plmzxK-^-T^b 4 R 271: -«&9 812t Z£",
    "(vBN^ ^»- 3 1 ^ /^/^ OkLM, hh£ m e • ^- ^4.z.?",
    "■*■ •••", "))", "»>", "gg£", "Xbbnt, Wdlqrpt zxcv Plmnb$, Q83.l",
    "Krtvbn,lmnqwe do ZXQ'(pqr am Vb/wxzzk fJ, Lm,7qwrtJzx"
  ]) assert.equal(Q.isGibberish(line), true, line);
});

test("real prose, citations and other scripts are never gibberish", () => {
  for (const line of [
    "The lantern keeper counted the boats twice before the tide came in.",
    "Rivertown, March 3rd, 1871.",
    "Comp. also Tract. 14. 22. 37, 4. 81.",
    "Cantos XII. 4-19, 22-30, XXXI. 2-8",
    "Halden, Wie fand der Wanderer den Weg? Lindau, 1844.",
    "i.e., the old harbour gate",
    "Abū Saʿīd, Kitāb, II, 9; cf. al-Ḥakam, Annals, iii. 412.",
    "D'Aubrecourt's Grand Atlas",
    "McAllister and MacDonald met O'Brien.",
    "שלום עליכם וברכה", "مرحبا بكم في المكتبة",
    "XVI.", "CHAPTER II.", "Tzedakah and Shabbat were kept.", "NASA and UNESCO", "1923"
  ]) assert.equal(Q.isGibberish(line), false, line);
});

test("odd characters are cleaned, real ones kept", () => {
  assert.equal(Q.cleanChars("con­tinue"), "continue");
  assert.equal(Q.cleanChars("ﬁnal ﬂow"), "final flow");
  assert.equal(Q.cleanChars("bad� glyph"), "bad glyph");
  assert.equal(Q.cleanChars("the pub~ lic square"), "the public square");
  assert.equal(Q.cleanChars("a ■ quiet ^ harbour town"), "a quiet harbour town");
  // Bullets and middle dots separate words ("PART ONE · Rivers"): kept.
  assert.equal(Q.cleanChars("PART ONE · Rivers"), "PART ONE · Rivers");
  assert.equal(Q.cleanChars("keep marker"), "keep marker");
  assert.equal(Q.cleanChars("Price: £5 and 20°C"), "Price: £5 and 20°C");
});

test("scanner and library stamps are boilerplate", () => {
  for (const line of [
    "The text on this page is estimated to be only 25.81% accurate",
    "Created with hocr-to-epub (v.1.0.0)",
    "This book was produced in EPUB format by the Internet Archive.",
    "FRAGILE PAPER Please handle this book with care, as the paper is brittle.",
    "113 FRAGILE DOES NOl CIRCULATE",
    "Date Due",
    "The original of tliis book is in tlie Rivertown College Library.",
    "Digitized by the Internet Archive in 2008 with funding from a library",
    "This is a digital copy of a book that was preserved for generations on library shelves"
  ]) assert.equal(Q.isBoilerplate(line), true, line);
  assert.equal(Q.isBoilerplate("The library kept the book with care for many years."), false);
});

test("headings come from wording: chapter words and short caps lines", () => {
  assert.equal(Q.headingLevel("CHAPTER IV."), 1);
  assert.equal(Q.headingLevel("Chapter 12: The Harbour"), 1);
  assert.equal(Q.headingLevel("Introduction"), 1);
  assert.equal(Q.headingLevel("THE LANTERN AND THE TIDE."), 1);
  assert.equal(Q.headingLevel("A PRIZE ESSAY ON THE OLD HARBOUR TOWNS OF THE NORTH"), 2);
  assert.equal(Q.headingLevel("The lantern keeper counted the boats."), 0);
  assert.equal(Q.headingLevel("qwer^-plmzxK-^-T^b 4 R 271"), 0);
  assert.equal(Q.headingLevel("The text on this page is estimated to be only 5.10% accurate"), 0);
});

test("a caps title run into its paragraph is split off", () => {
  assert.deepEqual(Q.splitRunInHeading("THE LANTERN AND THE TIDE. INTRODUCTION. It will be found that the keeper"),
    ["THE LANTERN AND THE TIDE. INTRODUCTION.", "It will be found that the keeper"]);
  assert.equal(Q.splitRunInHeading("The keeper said NO. Then he left."), null);
  assert.equal(Q.splitRunInHeading("An ordinary sentence. Another one."), null);
});

test("running heads, feet and page numbers repeat and are dropped; body text is not", () => {
  const body = ["Gulls circled the pier.", "The tide turned early that spring.", "Nobody owned the green boat.",
    "Rain fell on the slate roofs.", "A bell rang twice at noon.", "The ferry was late again.",
    "Fish dried on long wooden racks.", "Children raced along the wall.", "Lamps were lit one by one."];
  const pages = [];
  for (let p = 0; p < 8; p++) {
    pages.push([
      p % 2 ? `THE LANTERN KEEPER ${10 + p}` : `${10 + p} THE LANT3RN KEEPER`, // OCR varies a little
      body[p], body[p + 1].toUpperCase() === body[p + 1] ? body[p] : `${body[p + 1]} ${body[p]}`,
      String(10 + p)
    ]);
  }
  const drop = Q.runningHeads(pages);
  for (let p = 0; p < 8; p++) {
    assert.ok(drop.has(`${p}:0`), `head on page ${p}`);
    assert.ok(drop.has(`${p}:3`), `page number on page ${p}`);
    assert.ok(!drop.has(`${p}:1`) && !drop.has(`${p}:2`), `body on page ${p}`);
  }
});

test("a paragraph keeps its good sentences and loses broken ones and stamps", () => {
  const page = "The keeper rowed out at dawn. The text on this page is estimated to be only 12.5% accurate. " +
    "Qwer^-plmzxK-^-T^b 4 R 271: -«&9 812t Z£. He came back with three nets and a lamp.";
  assert.equal(Q.cleanParagraph(page), "The keeper rowed out at dawn. He came back with three nets and a lamp.");
  assert.equal(Q.cleanParagraph("Created with hocr-to-epub (v.1.0.0)."), "");
  assert.equal(Q.cleanParagraph("THE GIFT OF"), "");
  assert.equal(Q.cleanParagraph("Rivertown, March 3rd, 1871. Comp. also Tract. 14. 22."), "Rivertown, March 3rd, 1871. Comp. also Tract. 14. 22.");
});

test("a run of lone letters is OCR dust, a list of initials is not prose either", () => {
  assert.equal(Q.isGibberish("V T T T; T T: -"), true);
  assert.equal(Q.isGibberish("T 'T T T"), true);
  assert.equal(Q.isGibberish("A man and a dog went to the river."), false);
});

test("numerals and column labels alone are not headings", () => {
  assert.equal(Q.headingLevel("XII."), 0);
  assert.equal(Q.headingLevel("60, XLIV."), 0);
  assert.equal(Q.headingLevel("PAGE PAGE"), 0);
  assert.equal(Q.headingLevel("JOSEPH."), 1);
  assert.equal(Q.isGibberish("T T: » VT T - T;"), true);
  assert.equal(Q.isGibberish("T 'T T"), true);
});

test("common word starts are never junk", () => {
  for (const word of ["Two", "twelve", "Dwelling", "Gwen", "Vlad", "fjord", "Czech", "Phrase", "Wright"]) {
    assert.equal(Q.tokenKind(word), "word", word);
  }
});
