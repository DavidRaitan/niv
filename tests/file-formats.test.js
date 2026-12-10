const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const F = require("../file-formats");
const { buildZip } = require("./helpers/build-zip");

test("detects file kinds from extension and content type", () => {
  assert.equal(F.detectFileKind("https://a.com/docs/README.md", "text/plain; charset=utf-8"), "markdown");
  assert.equal(F.detectFileKind("https://a.com/notes", "text/markdown"), "markdown");
  assert.equal(F.detectFileKind("file:///Users/me/%D7%A9%D7%9C%D7%95%D7%9D.txt"), "text");
  assert.equal(F.detectFileKind("https://a.com/data.csv", "text/csv"), "csv");
  assert.equal(F.detectFileKind("https://a.com/data.tsv", "text/plain"), "tsv");
  assert.equal(F.detectFileKind("https://a.com/api/items", "application/json"), "json");
  assert.equal(F.detectFileKind("https://a.com/server.log", "text/plain"), "log");
  assert.equal(F.detectFileKind("https://a.com/app.py", "text/x-python"), "code");
  assert.equal(F.detectFileKind("https://a.com/movie.srt", "application/octet-stream"), "subtitles");
  assert.equal(F.detectFileKind("https://a.com/movie.vtt", "text/vtt"), "subtitles");
  assert.equal(F.detectFileKind("file:///book.epub"), "epub");
  assert.equal(F.detectFileKind("file:///letter.docx"), "docx");
  assert.equal(F.detectFileKind("https://a.com/robots", "text/plain"), "text");
  // Web pages and media are never treated as files.
  assert.equal(F.detectFileKind("https://github.com/a/b/blob/main/README.md", "text/html"), "");
  assert.equal(F.detectFileKind("https://a.com/clip.ts", "video/mp2t"), "");
  assert.equal(F.detectFileKind("https://a.com/page", ""), "");
});

test("auto-opens only prose-like files from plain GET 200 responses", () => {
  const base = { url: "https://a.com/notes.txt", method: "GET", statusCode: 200, contentType: "text/plain" };
  assert.equal(F.shouldAutoOpenResponse(base), true);
  assert.equal(F.shouldAutoOpenResponse({ ...base, url: "https://a.com/x.md", contentType: "text/markdown" }), true);
  assert.equal(F.shouldAutoOpenResponse({ ...base, url: "https://a.com/x.srt", contentType: "application/x-subrip" }), true);
  assert.equal(F.shouldAutoOpenResponse({ ...base, method: "POST" }), false);
  assert.equal(F.shouldAutoOpenResponse({ ...base, statusCode: 404 }), false);
  assert.equal(F.shouldAutoOpenResponse({ ...base, contentDisposition: "attachment; filename=notes.txt" }), false);
  assert.equal(F.shouldAutoOpenResponse({ ...base, url: "https://a.com/x.json", contentType: "application/json" }), false);
  assert.equal(F.shouldAutoOpenResponse({ ...base, url: "https://a.com/x.js", contentType: "text/javascript" }), false);
  assert.equal(F.shouldAutoOpenResponse({ ...base, contentType: "text/html" }), false);
  assert.equal(F.shouldAutoOpenResponse({ ...base, url: "file:///notes.txt" }), false);
});

test("decodes UTF-8, BOMs and legacy Hebrew windows-1255 text", () => {
  assert.equal(F.decodeTextBytes(new TextEncoder().encode("שלום world")), "שלום world");
  assert.equal(F.decodeTextBytes(new Uint8Array([0xEF, 0xBB, 0xBF, 0x41])), "A");
  assert.equal(F.decodeTextBytes(new Uint8Array([0xF9, 0xEC, 0xE5, 0xED, 0x20, 0x41])), "שלום A");
  assert.equal(F.decodeTextBytes(new Uint8Array([0x63, 0x61, 0x66, 0xE9])), "café");
  assert.equal(F.decodeTextBytes(new Uint8Array([0xF9, 0xEC]), "text/plain; charset=windows-1255"), "של");
});

test("chooses reading direction for Hebrew, English and mixed text", () => {
  assert.equal(F.textDirection("שלום לכולם, this is Niv"), "rtl");
  assert.equal(F.textDirection("Hello world, שלום"), "ltr");
  assert.equal(F.textDirection("בְּרֵאשִׁית בָּרָא"), "rtl");
  assert.equal(F.textDirection("12:30 — 45"), "");
});

test("reflows hard-wrapped plain text but keeps short lines as lines", () => {
  const text = "This is a long hard wrapped paragraph that keeps going for a\r\n" +
    "while until it reaches the end of the line and then con-\r\n" +
    "tinues on the next line, ending here.\r\n\r\nmilk\r\neggs\r\nלחם\r\n";
  assert.deepEqual(F.plainTextToBlocks(text), [
    { type: "paragraph", text: "This is a long hard wrapped paragraph that keeps going for a while until it reaches the end of the line and then continues on the next line, ending here." },
    { type: "lines", lines: ["milk", "eggs", "לחם"] }
  ]);
});

test("adds a silent pause only where a block lacks sentence punctuation", () => {
  assert.equal(F.pauseSuffix("Chapter One"), ".");
  assert.equal(F.pauseSuffix("Done!"), "");
  assert.equal(F.pauseSuffix("He said “stop.”"), "");
  assert.equal(F.pauseSuffix("   "), "");
});

test("turns Markdown into readable text without markup, images or code", () => {
  const markdown = [
    "---", "title: Notes", "---",
    "# Hello *world* #",
    "",
    "Some **bold**, _em_ and [a link](https://x.com) ![badge](b.svg) with `npm test`.",
    "snake_case_names stay intact.",
    "",
    "- one",
    "- [x] done task",
    "  - nested",
    "1. first",
    "",
    "> quoted **text**",
    "",
    "```js",
    "const hidden = true;",
    "```",
    "",
    "| Name | City |",
    "|------|:----:|",
    "| Dana | חיפה |",
    "",
    "Setext title",
    "===",
    "",
    "<p align=\"center\">Hi <b>there</b></p>",
    "<!-- a comment -->",
    "See [the docs][docs].",
    "",
    "[docs]: https://docs.example.com"
  ].join("\n");
  const blocks = F.parseMarkdown(markdown);
  assert.equal(F.blocksToText(blocks), [
    "Hello world",
    "Some bold, em and a link  with npm test. snake_case_names stay intact.",
    "one", "done task", "nested", "first",
    "quoted text",
    "Name, City.", "Dana, חיפה.",
    "Setext title",
    "Hi there",
    "See the docs."
  ].join("\n"));
  assert.deepEqual(blocks[0], { type: "heading", level: 1, inline: [{ text: "Hello " }, { text: "world", em: true }] });
  assert.ok(blocks.some(block => block.type === "code" && block.lang === "js" && block.text === "const hidden = true;"));
  const list = blocks.find(block => block.type === "list");
  assert.deepEqual(list.items.map(item => [item.depth, item.checked]), [[0, null], [0, true], [1, null], [0, null]]);
  const docsLink = blocks.at(-1).inline.find(segment => segment.href);
  assert.equal(docsLink.href, "https://docs.example.com");
});

test("parses CSV with quotes and newlines and reads each row as a sentence", () => {
  const csv = "name,age,city\r\n\"Cohen, Dana\",30,חיפה\r\nBob,,\"New\nYork\"\r\n\r\n";
  assert.equal(F.detectDelimiter(csv), ",");
  const rows = F.parseDelimited(csv, ",");
  assert.deepEqual(rows, [["name", "age", "city"], ["Cohen, Dana", "30", "חיפה"], ["Bob", "", "New\nYork"]]);
  assert.deepEqual(rows.map(F.delimitedRowText), ["name, age, city.", "Cohen, Dana, 30, חיפה.", "Bob, New York."]);
  assert.deepEqual(F.delimitedCellSuffixes(["a", "", "b."]), [", ", "", ""]);
  assert.equal(F.detectDelimiter("a;b;c\n1;2,5;3\n4;5;6\n"), ";");
  assert.deepEqual(F.parseDelimited("a\tb\n1\t2\n", "\t"), [["a", "b"], ["1", "2"]]);
});

test("outlines JSON as key: value lines", () => {
  const lines = F.jsonToOutline({ name: "Niv", tags: ["tts", "rtl"], nested: { ok: true, items: [{ id: 1 }] }, none: [] });
  assert.deepEqual(lines.map(line => [line.depth, F.outlineLineText(line)]), [
    [0, "name: Niv"],
    [0, "tags: tts, rtl"],
    [0, "nested:"],
    [1, "ok: true"],
    [1, "items:"],
    [2, "#1:"],
    [3, "id: 1"],
    [0, "none: empty list"]
  ]);
});

test("keeps only spoken subtitle lines from SRT and WebVTT", () => {
  const vtt = [
    "WEBVTT", "Kind: captions", "",
    "NOTE produced by a tool", "",
    "00:00:01.000 --> 00:00:02.000 align:start position:0%",
    "<v Roger>Hello <i>there</i>", "",
    "00:00:02.000 --> 00:00:04.000",
    "Hello there", "how are you?", "",
    "00:00:05.000 --> 00:00:06.000",
    "[MUSIC PLAYING]", "",
    "00:00:10.000 --> 00:00:11.000",
    "- JOHN: Fine &amp; you?", "(laughs)", ""
  ].join("\n");
  const cues = F.parseSubtitles(vtt);
  assert.deepEqual(cues.map(cue => cue.text), ["Hello there", "how are you?", "Fine & you?"]);
  assert.deepEqual(F.groupCues(cues).map(group => [group.start, group.text]),
    [[1, "Hello there how are you?"], [10, "Fine & you?"]]);

  const srt = "1\r\n00:00:01,000 --> 00:00:02,500\r\n{\\an8}שלום לכולם\r\n\r\n" +
    "2\r\n00:01:02,600 --> 00:01:04,000\r\n♪ la la la ♪\r\nמה שלומכם?\r\n";
  const hebrew = F.parseSubtitles(srt);
  assert.deepEqual(hebrew.map(cue => cue.text), ["שלום לכולם", "מה שלומכם?"]);
  assert.equal(hebrew[1].start, 62.6);
  assert.equal(F.formatTimestamp(hebrew[1].start), "1:02");
});


test("reads .docx paragraphs, headings, lists and right-to-left text", async () => {
  const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Title &amp; more</w:t></w:r></w:p>
<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t xml:space="preserve">שלום </w:t></w:r><w:r><w:t>עולם</w:t></w:r>
<w:del><w:r><w:delText>deleted</w:delText></w:r></w:del></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>item</w:t><w:tab/><w:t>two</w:t></w:r></w:p>
<w:p><w:r><mc:AlternateContent><mc:Choice><w:t>shown</w:t></mc:Choice><mc:Fallback><w:t>duplicate</w:t></mc:Fallback></mc:AlternateContent></w:r></w:p>
<w:p/>
</w:body></w:document>`;
  const docx = buildZip({
    "[Content_Types].xml": "<Types/>",
    "word/document.xml": documentXml,
    "docProps/core.xml": "<cp:coreProperties><dc:title>My Doc</dc:title></cp:coreProperties>"
  });
  const result = await F.readDocx(docx, async data => new Uint8Array(zlib.inflateRawSync(data)));
  assert.equal(result.title, "My Doc");
  assert.deepEqual(result.sections[0].blocks, [
    { type: "heading", level: 1, text: "Title & more" },
    { type: "paragraph", text: "שלום עולם", dir: "rtl" },
    { type: "list-item", text: "item two" },
    { type: "paragraph", text: "shown" }
  ]);
});

test("reads .epub chapters in spine order", async () => {
  const chapter = title => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>ignored</title><style>p{}</style></head>
<body><h1>${title}</h1><p>First <em>para</em>.</p><div>Loose<p>inner</p></div><ul><li>point</li></ul>
<blockquote><p>quoted</p></blockquote><script>skip()</script></body></html>`;
  const epub = buildZip({
    "mimetype": "application/epub+zip",
    "META-INF/container.xml": `<container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    "OEBPS/content.opf": `<package><metadata><dc:title>ספר</dc:title></metadata><manifest>
<item id="c2" href="text/ch%202.xhtml" media-type="application/xhtml+xml"/>
<item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
<item id="css" href="style.css" media-type="text/css"/></manifest>
<spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
    "OEBPS/text/ch1.xhtml": chapter("Chapter&#160;1"),
    "OEBPS/text/ch 2.xhtml": chapter("פרק ב")
  });
  const book = await F.readEpub(epub);
  assert.equal(book.title, "ספר");
  assert.equal(book.sections.length, 2);
  assert.deepEqual(book.sections[0].blocks, [
    { type: "heading", level: 1, text: "Chapter 1" },
    { type: "paragraph", text: "First para." },
    { type: "paragraph", text: "Loose" },
    { type: "paragraph", text: "inner" },
    { type: "list-item", text: "point" },
    { type: "quote-text", text: "quoted" }
  ]);
  assert.equal(book.sections[1].blocks[0].text, "פרק ב");
});

test("offers link menu patterns for readable files", () => {
  const patterns = F.linkUrlPatterns();
  assert.ok(patterns.includes("*://*/*.md"));
  assert.ok(patterns.includes("*://*/*.srt?*"));
  assert.ok(patterns.includes("file:///*.epub"));
});

test("EPUB and DOCX links open in Niv, even when sent as a download", () => {
  const book = { url: "https://www.gutenberg.org/ebooks/1342.epub3.images", method: "GET", statusCode: 200, contentType: "application/epub+zip" };
  assert.equal(F.shouldAutoOpenResponse(book), true);
  assert.equal(F.shouldAutoOpenResponse({ ...book, contentDisposition: "attachment; filename=pg1342.epub" }), true);
  assert.equal(F.shouldAutoOpenResponse({ url: "https://a.com/r.docx", contentType: "application/octet-stream" }), true);
  assert.ok(F.linkUrlPatterns().includes("*://*/*.epub*"));
});

test("a web download reports its progress and keeps every byte", async () => {
  const realFetch = globalThis.fetch;
  const parts = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])];
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) { for (const part of parts) controller.enqueue(part); controller.close(); }
  }), { headers: { "content-length": "5", "content-type": "application/pdf" } });
  try {
    const seen = [];
    const { bytes, contentType } = await F.loadUrlBytes("https://example.com/a.pdf", { onProgress: (got, total) => seen.push(`${got}/${total}`) });
    assert.deepEqual([...bytes], [1, 2, 3, 4, 5]);
    assert.equal(contentType, "application/pdf");
    assert.deepEqual(seen, ["3/5", "5/5"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});
