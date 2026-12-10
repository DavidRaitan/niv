// 1.12: .docx, .epub, Markdown and text files read as books (file-book.js,
// reader-book.js). All samples are tiny and made up.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const F = require("../file-formats");
const FB = require("../file-book");
const UI = require("../reader-book");
const PdfBook = require("../pdf-book");
const { buildZip } = require("./helpers/build-zip");

const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const prose = (n, word = "sentence") => Array.from({ length: n }, (_, i) => `This is ${word} ${i} of a made up paragraph, written only for tests.`).join(" ");
const headings = blocks => blocks.filter(block => block.type === "heading").map(block => block.subtitle ? `${block.text} | ${block.subtitle}` : block.text);
const textBlocks = text => FB.detectTextChapters(F.plainTextToBlocks(text));

test("text files: numbered chapters, with the title line after them", () => {
  const text = ["My Book", "Chapter 1", "The Start", prose(30), "Chapter 2", prose(30), "CHAPTER III", prose(30)].join("\n\n");
  assert.deepEqual(headings(textBlocks(text)), ["Chapter 1 | The Start", "Chapter 2", "CHAPTER III"]);
  assert.deepEqual(FB.headingKind("Part Two"), { level: 1, numbered: true });
  assert.deepEqual(FB.headingKind("פרק א; סיפורו של העם"), { level: 2, numbered: true });
  assert.equal(FB.headingKind("Chapter 3 of the report says that the plan should be dropped entirely."), null);
});

test("text files: a contents list is not chapters, but the first chapter after it is", () => {
  const text = ["Contents", "Chapter 1", "Chapter 2", "Chapter 3", "Chapter 1", "The Start", prose(30), "Chapter 2", prose(30), "Chapter 3", prose(30)].join("\n\n");
  const blocks = textBlocks(text);
  assert.deepEqual(headings(blocks), ["Chapter 1 | The Start", "Chapter 2", "Chapter 3"]);
  assert.equal(blocks.filter(block => block.type === "paragraph" && /^Chapter/.test(block.text)).length, 3);
});

test("text files: short ALL-CAPS lines and title lines only when clearly the pattern", () => {
  const caps = ["THE FIRST", prose(20), prose(20), prose(20), "THE SECOND", prose(20), prose(20), prose(20), "THE THIRD", prose(20), prose(20), prose(20)].join("\n\n");
  assert.deepEqual(headings(textBlocks(caps)), ["THE FIRST", "THE SECOND", "THE THIRD"]);
  const titled = ["A Small Book", "The Question", prose(40), "An Inward Turn", prose(40), "What if?", prose(40)].join("\n\n");
  assert.deepEqual(headings(textBlocks(titled)), ["The Question", "An Inward Turn", "What if?"]);
  // A letter: short lines, but they are greetings and sign-offs, not titles.
  const letter = ["Dear Ann,", prose(10), "Thanks again.", prose(3), "Best,", "Sam"].join("\n\n");
  assert.deepEqual(headings(textBlocks(letter)), []);
  // Two title-looking lines are not enough.
  const two = ["The Question", prose(40), "An Inward Turn", prose(40)].join("\n\n");
  assert.deepEqual(headings(textBlocks(two)), []);
});

test("text books: chapters become sheets, the rail lists them, contents are generated", async () => {
  const text = ["My Book", ...[1, 2, 3, 4].flatMap(n => [`Chapter ${n}`, prose(80, `ch${n}`), prose(80, `more${n}`)])].join("\n\n");
  const book = await FB.parseFile(new TextEncoder().encode(text), "text");
  assert.equal(book.sheetsMode, true);
  assert.deepEqual(book.rail.map(entry => entry.title), ["Chapter 1", "Chapter 2", "Chapter 3", "Chapter 4"]);
  assert.equal(book.sheets.filter(sheet => sheet.chapter).length, 4);
  assert.equal(book.sheets[0].chapter, false, "the title line stays on its own front sheet");
  assert.equal(book.contents.length, 4);
  assert.equal(book.hasContents, false);
  // Offsets let the reader show the percent of the book and of the chapter.
  assert.equal(book.starts.length, book.blocks.length);
  assert.ok(book.starts.every((start, i) => i === 0 || start >= book.starts[i - 1]));
  assert.ok(book.total > 0);
});

test("Markdown: [^1] footnotes and # headings with jump links", () => {
  const md = "# Title\n\nSee the [intro](#intro) and a note.[^a] Again[^b].\n\n## Intro\n\nText.\n\n[^a]: First note\n    continued.\n[^b]: Second.\n";
  const { blocks, notes } = F.parseMarkdownBook(md);
  assert.deepEqual(notes, { "md:a": { label: "1", text: "First note continued." }, "md:b": { label: "2", text: "Second." } });
  assert.deepEqual(blocks[1].inline.filter(segment => segment.note || segment.jump),
    [{ text: "intro", jump: "#intro" }, { text: "", note: "md:a", label: "1" }, { text: "", note: "md:b", label: "2" }]);
  assert.deepEqual(blocks[2].ids, ["#intro"]);
  assert.equal(F.blocksToText(blocks).includes("First note"), false, "notes are not read inline");
  // Headings get ids only when the file links inside itself.
  assert.deepEqual(F.parseMarkdown("# A\n\nB"), [{ type: "heading", level: 1, inline: [{ text: "A" }] }, { type: "paragraph", inline: [{ text: "B" }] }]);
});

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const wp = (style, body) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}</w:pPr>${body}</w:p>`;
const wr = text => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
function tinyDocx() {
  const document = `<w:document ${W}><w:body>
${wp("Title", wr("My Report"))}
${wp("TOCHeading", wr("Contents"))}
${wp("TOC1", `<w:hyperlink w:anchor="_Toc1">${wr("Opening")}<w:r><w:tab/></w:r>${wr("3")}</w:hyperlink>`)}
${wp("TOC2", `<w:hyperlink w:anchor="_Toc2">${wr("A part")}<w:r><w:tab/></w:r>${wr("4")}</w:hyperlink>`)}
${wp("MyChapter", `<w:bookmarkStart w:id="0" w:name="_Toc1"/>${wr("Opening")}<w:bookmarkEnd w:id="0"/>`)}
${wp("", wr("Body text") + '<w:r><w:footnoteReference w:id="2"/></w:r>' + wr(" more") + '<w:r><w:endnoteReference w:id="1"/></w:r>')}
${wp("Heading2", `<w:bookmarkStart w:id="1" w:name="_Toc2"/>${wr("A part")}<w:bookmarkEnd w:id="1"/>`)}
<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc>${wp("", wr("Name"))}</w:tc><w:tc>${wp("", wr("Age"))}</w:tc></w:tr><w:tr><w:tc>${wp("", wr("Ann"))}</w:tc><w:tc>${wp("", wr("30"))}</w:tc></w:tr></w:tbl>
${wp("", `<w:hyperlink r:id="rId9">${wr("site")}</w:hyperlink>`)}
</w:body></w:document>`;
  const styles = `<w:styles ${W}><w:style w:styleId="Title"><w:name w:val="Title"/></w:style><w:style w:styleId="TOCHeading"><w:name w:val="TOC Heading"/></w:style>
<w:style w:styleId="TOC1"><w:name w:val="toc 1"/></w:style><w:style w:styleId="TOC2"><w:name w:val="toc 2"/></w:style>
<w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style><w:style w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
<w:style w:styleId="MyChapter"><w:name w:val="My Chapter"/><w:basedOn w:val="Heading1"/></w:style></w:styles>`;
  return buildZip({
    "word/document.xml": document,
    "word/styles.xml": styles,
    "word/footnotes.xml": `<w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p>${wr("---")}</w:p></w:footnote><w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r>${wr(" A real footnote.")}</w:p></w:footnote></w:footnotes>`,
    "word/endnotes.xml": `<w:endnotes ${W}><w:endnote w:id="1"><w:p><w:r><w:endnoteRef/></w:r>${wr(" An endnote.")}</w:p></w:endnote></w:endnotes>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="rId9" Type="hyperlink" Target="https://example.com/" TargetMode="External"/></Relationships>'
  });
}

test(".docx: heading styles (also inherited), contents, footnotes, endnotes, tables and links", async () => {
  const parsed = await F.readDocx(tinyDocx());
  const blocks = parsed.sections[0].blocks;
  assert.deepEqual(blocks.slice(0, 2), [{ type: "heading", level: 1, text: "My Report" }, { type: "paragraph", role: "contents-title", text: "Contents" }]);
  assert.deepEqual(blocks[2], { type: "toc", entries: [{ title: "Opening", level: 0, target: "#_Toc1" }, { title: "A part", level: 1, target: "#_Toc2" }] });
  assert.deepEqual(blocks[3], { type: "heading", level: 1, text: "Opening", ids: ["#_Toc1"] }, "a style based on Heading 1 is a heading");
  assert.deepEqual(blocks[4].inline.filter(segment => segment.note), [{ text: "", note: "fn2", label: "1" }, { text: "", note: "en1", label: "i" }]);
  assert.deepEqual(parsed.notes, { fn2: { label: "1", text: "A real footnote." }, en1: { label: "i", text: "An endnote." } });
  assert.deepEqual(blocks[6], { type: "table", header: ["Name", "Age"], rows: [["Ann", "30"]] });
  assert.deepEqual(blocks[7].inline, [{ text: "site", href: "https://example.com/" }]);
  assert.match(F.blocksToText([blocks[6]]), /Ann/);

  const book = await FB.parseFile(tinyDocx(), "docx");
  assert.deepEqual(book.anchors["#_Toc1"], 3);
  assert.deepEqual(book.blocks[2].entries.map(entry => entry.at), [3, 5], "contents entries point at their headings");
  assert.deepEqual(book.subs.map(entry => entry.title), ["A part"]);
  assert.equal(book.hasContents, true);
});

test(".epub: nav contents, note links and the notes they point to", async () => {
  const page = body => `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>${body}</body></html>`;
  const long = "Words of the chapter go on for a while here. ".repeat(60);
  const epub = buildZip({
    "mimetype": "application/epub+zip",
    "META-INF/container.xml": '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>',
    "OPS/book.opf": `<package><metadata><dc:title>Tiny</dc:title></metadata><manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>
<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/><item id="n" href="notes.xhtml" media-type="application/xhtml+xml"/></manifest>
<spine><itemref idref="a"/><itemref idref="b"/><itemref idref="n"/></spine></package>`,
    "OPS/nav.xhtml": page('<nav epub:type="toc"><ol><li><a href="a.xhtml">One</a></li><li><a href="b.xhtml">Two</a><ol><li><a href="b.xhtml#s2">Two, part</a></li></ol></li></ol></nav>'),
    "OPS/a.xhtml": page(`<h1>One</h1><p>${long}A claim.<a epub:type="noteref" href="notes.xhtml#n1">1</a> More<sup><a href="notes.xhtml#n2">2</a></sup>.</p>`),
    "OPS/b.xhtml": page(`<h1>Two</h1><p>${long}</p><h2 id="s2">Two, part</h2><p>${long}</p>`),
    "OPS/notes.xhtml": page('<h1>Notes</h1><p id="n1"><a href="a.xhtml">1</a> First note text.</p><aside epub:type="footnote" id="n2"><p>2. Second note text.</p></aside>')
  });
  const parsed = await F.readEpub(epub);
  assert.deepEqual(parsed.toc.map(entry => [entry.title, entry.level, entry.target]),
    [["One", 0, "OPS/a.xhtml"], ["Two", 0, "OPS/b.xhtml"], ["Two, part", 1, "OPS/b.xhtml#s2"]]);
  assert.equal(parsed.notes["OPS/notes.xhtml#n1"].text, "First note text.");
  assert.equal(parsed.notes["OPS/notes.xhtml#n2"].text, "Second note text.");
  const markers = parsed.sections[0].blocks[1].inline.filter(segment => segment.note);
  assert.deepEqual(markers.map(segment => [segment.note, segment.label]), [["OPS/notes.xhtml#n1", "1"], ["OPS/notes.xhtml#n2", "2"]]);

  const book = await FB.parseFile(epub, "epub");
  assert.equal(book.sheetsMode, true);
  assert.deepEqual(book.rail.map(entry => entry.title), ["One", "Two"]);
  assert.deepEqual(book.subs.map(entry => entry.title), ["Two, part"]);
  assert.equal(book.blocks[book.anchors["OPS/b.xhtml#s2"]].text, "Two, part");
});

test(".docx without heading styles: short bold or bigger lines are headings, only when few", async () => {
  const run = (text, props = "") => `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const body = Array.from({ length: 12 }, (_, i) => wp("", run(`Ordinary paragraph ${i} with plain words in it.`, '<w:sz w:val="22"/>'))).join("");
  const make = paragraphs => buildZip({ "word/document.xml": `<w:document ${W}><w:body>${paragraphs}</w:body></w:document>` });
  const doc = make(wp("", run("Book One", '<w:b/><w:sz w:val="32"/>')) + body + wp("", run("A Section", '<w:bCs/><w:sz w:val="22"/>')) + body +
    wp("", run("Book Two", '<w:b/><w:sz w:val="32"/>')) + body);
  const blocks = (await F.readDocx(doc)).sections[0].blocks;
  assert.deepEqual(blocks.filter(block => block.type === "heading").map(block => [block.text, block.level]),
    [["Book One", 1], ["A Section", 2], ["Book Two", 1]]);
  assert.equal(blocks.some(block => "look" in block), false);
  // Bold sentences (ending in a full stop) and files that bold everything stay text.
  const bold = make(Array.from({ length: 6 }, (_, i) => wp("", run(`Short bold line ${i}`, "<w:b/>"))).join(""));
  assert.equal((await F.readDocx(bold)).sections[0].blocks.some(block => block.type === "heading"), false);
});

test(".epub: notes kept in files outside the reading order still open", async () => {
  const page = body => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>${body}</body></html>`;
  const epub = buildZip({
    "META-INF/container.xml": '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
    "book.opf": '<package><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="f" href="fn.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
    "a.xhtml": page('<p>Some text.<a epub:type="noteref" href="fn.xhtml#f1">*</a> More text.</p>'),
    "fn.xhtml": page('<div epub:type="footnote" id="f1"><p><a href="a.xhtml">*</a>Read more elsewhere.</p></div>')
  });
  const parsed = await F.readEpub(epub);
  assert.deepEqual(parsed.notes, { "fn.xhtml#f1": { label: "*", text: "Read more elsewhere." } });
  assert.equal(parsed.sections.length, 1);
});

test("generated contents list sections too when a book has few chapters", () => {
  const blocks = [{ type: "heading", level: 1, text: "Talk" }, { type: "heading", level: 2, text: "One" }, { type: "paragraph", text: prose(200) },
    { type: "heading", level: 2, text: "Two" }, { type: "paragraph", text: prose(200) }, { type: "heading", level: 2, text: "Three" }, { type: "paragraph", text: prose(200) }];
  const book = FB.buildBook({ title: "", sections: [{ blocks }] }, { kind: "markdown" });
  assert.ok(book.contents.length >= 3);
  assert.ok(book.contents.some(entry => entry.title === "Two"));
  const withOwn = FB.buildBook({ title: "", sections: [{ blocks: [{ type: "heading", level: 1, text: "Contents" }, { type: "paragraph", text: "Talk" }, ...blocks] }] }, { kind: "markdown" });
  assert.ok(!withOwn.contents.some(entry => entry.title === "Contents"), "the generated list never points at a plain Contents heading");
});

test(".epub: an NCX contents and a page of chapter links", () => {
  const ncx = '<ncx><navMap><navPoint><navLabel><text>One</text></navLabel><content src="a.xhtml"/><navPoint><navLabel><text>Inner</text></navLabel><content src="a.xhtml#x"/></navPoint></navPoint></navMap></ncx>';
  assert.deepEqual(F.ncxEntries(ncx, "OPS/toc.ncx").map(entry => [entry.title, entry.level, entry.target]), [["One", 0, "OPS/a.xhtml"], ["Inner", 1, "OPS/a.xhtml#x"]]);
  const linkBlock = title => ({ type: "paragraph", text: title, inline: [{ text: title, jump: `OPS/${title}.xhtml` }] });
  const out = F.linksToContents([linkBlock("a"), linkBlock("b"), linkBlock("c")]);
  assert.equal(out.length, 1);
  assert.equal(out[0].type, "toc");
});

test("shared reader UI: percent of the book and of the chapter, rail items", () => {
  const progress = UI.percentProgress(150, 1000, { start: 100, end: 200, title: "Two" });
  assert.equal(progress.page, "15%");
  assert.equal(progress.left, " · 50% of chapter");
  assert.equal(progress.title, "Two · 50% of this chapter · 15% of the book");
  assert.equal(UI.percentProgress(0, 0).page, "0%");
  assert.equal(UI.lastAtOrBefore(4, i => [0, 10, 20, 30][i], 25), 2);
  const items = UI.railItems([{ title: "One", index: 0 }, { title: "Two", index: 5 }], [{ title: "Part", index: 7 }]);
  assert.deepEqual(items.map(item => [item.title, item.level || 0]), [["One", 0], ["Two", 0], ["Part", 1]]);
});

test("file reader wiring: worker parse, shared UI, book CSS, no two-page spread", () => {
  const viewer = read("file-viewer.js");
  assert.match(viewer, /new Worker\("file-worker\.js"\)/);
  assert.match(viewer, /parseHere\(\)\.then\(resolve, reject\)/, "falls back to the page when the worker fails");
  assert.match(viewer, /UI\.createRail\(/);
  assert.match(viewer, /UI\.createNotes\(/);
  assert.match(viewer, /UI\.percentProgress\(/);
  assert.match(viewer, /setDocumentState\("partial"\)/);
  assert.match(viewer, /SLICE_MS = 8/);
  assert.match(read("file-worker.js"), /importScripts\("file-formats\.js", "text-quality\.js", "file-book\.js"\)/);
  assert.match(read("file-viewer.css"), /\.pdf-document\.pdf-book > \.pdf-page\.file-sheet \{\s*font: [^;]*var\(--book-text\) !important/);
  const size = read("reader-text-size.js");
  assert.match(size, /const pdfReader = \/pdf-viewer\\\.html\$\/\.test\(location\.pathname\)/);
  assert.match(size, /else if \(!pdfReader\) spreadButton\.remove\(\);/);
});

test("PDF pictures: captions stay with them and widths follow the printed size", () => {
  assert.equal(PdfBook.isCaption("Figure 3. The river at dawn", { gap: 8, size: 9, body: 11 }), true);
  assert.equal(PdfBook.isCaption("איור 4: המפה", { gap: 10, size: 11, body: 11 }), true);
  assert.equal(PdfBook.isCaption("The old harbour, 1910", { gap: 6, size: 9, body: 11 }), true, "short and smaller than the text");
  assert.equal(PdfBook.isCaption("The old harbour, 1910", { gap: 6, size: 11, body: 11 }), false, "body-size text is not a caption");
  assert.equal(PdfBook.isCaption("Figure 3. The river", { gap: 200, size: 9, body: 11 }), false, "too far from the picture");
  assert.equal(PdfBook.isCaption("Table IV: Rainfall by month", { gap: 8, size: 11, body: 11 }), true, "roman numbers count as labels");
  for (const label of ["2.", "Fig. 3", "Table IV:", "XII"]) assert.equal(PdfBook.isCaptionLabel(label), true, label);
  for (const text of ["Figure 2 The map", "21 is the answer", "Chapter"]) assert.equal(PdfBook.isCaptionLabel(text), false, text);
  // Pictures fill the column; a tall one stops at 80% of the window, keeping its shape; an ornament stays small.
  assert.equal(PdfBook.figureWidth(300, 200), "min(100%, 120vh)");
  assert.equal(PdfBook.figureWidth(150, 600), "min(100%, 20vh)");
  assert.equal(PdfBook.figureWidth(30, 30), "40px");
  assert.equal(PdfBook.figureWidth(300), "100%");
  assert.equal(PdfBook.figurePixels(300, 200, 640, 900), 640, "a wide picture is drawn at the column's width");
  assert.equal(PdfBook.figurePixels(150, 600, 640, 900), 180, "a tall one at the width its 80% height gives");
  assert.equal(PdfBook.figurePixels(30, 30, 640, 900), 40);
  assert.match(read("pdf-viewer.js"), /transform: \[1, 0, 0, 1, -x, -y\]/, "only the picture's part of the page is drawn, at the shown size");
  assert.match(read("reader-book.js"), /rect\.bottom < toolbarHeight\(\) \|\| rect\.top > window\.innerHeight\) hide\(\);\s*else place\(current\);/, "a note stays with its marker while the page moves, and closes once it leaves the view");
  const viewer = read("pdf-viewer.js");
  assert.match(viewer, /const frame = ignored\(create\("div", "pdf-figure-image"\)\)/, "only the picture is skipped by the reader");
  assert.match(viewer, /if \(!whole && addCaption\(figure, onPage\)\) textChanged\(\);/);
  assert.match(viewer, /step < 4/, "the caption search skips a running head between picture and caption");
  assert.match(viewer, /Book\.isCaptionLabel\(caption\.textContent\)/, "a lone number label takes the caption line under it");
  assert.match(viewer, /figureObserver/, "pictures still load lazily");
});
