const test = require("node:test");
const assert = require("node:assert/strict");
const G = require("../reading-geometry");

function run(text, left = 100, top = 50, rtl = false) {
  return { text, rect: { left, right: left + text.length * 10, top, bottom: top + 20 },
    chars: Array.from(text, (_, i) => ({ left: left + (rtl ? text.length - i - 1 : i) * 10,
      right: left + (rtl ? text.length - i : i + 1) * 10, top, bottom: top + 20 })) };
}
test("maps wrapped and split runs back to full-document UTF-16 offsets", () => {
  const source = 'This is a long sentence. שלום עולם.';
  const runs = G.alignRuns(source, [run('This is a'), run('long sentence.'), run('שלום עולם.')]);
  assert.equal(runs[1].start, source.indexOf('long'));
  assert.equal(runs[2].start, source.indexOf('שלום'));
  assert.equal(runs[2].end, source.length);
});
test("uses nearby context to distinguish duplicate phrases", () => {
  const source = 'Same phrase. First ending. Same phrase. Second ending.';
  const runs = G.alignRuns(source, [run('Same phrase.'), run('Second ending.')]);
  assert.equal(runs[0].start, source.lastIndexOf('Same'));
  assert.equal(runs[1].start, source.indexOf('Second'));
});
test("partial-word selection preserves exactly the selected characters", () => {
  const source = 'First paragraph. Selected words only. Final paragraph.';
  const runs = G.alignRuns(source, [run('Selected words only.')]);
  const selection = G.selectedRange(runs, [{ left: 120, right: 240, top: 49, bottom: 72 }]);
  assert.equal(source.slice(selection.start, selection.end), 'lected words');
});
test("multiple selection rectangles bound the section without trailing text", () => {
  const source = 'Alpha beta gamma. Delta epsilon zeta. Other content.';
  const runs = G.alignRuns(source, [run('Alpha beta gamma.'), run('Delta epsilon zeta.', 100, 80)]);
  const selected = G.selectedRange(runs, [{ left: 160, right: 270, top: 50, bottom: 70 },
    { left: 100, right: 230, top: 80, bottom: 100 }]);
  assert.equal(source.slice(selected.start, selected.end), 'beta gamma. Delta epsilon');
});
test("right-to-left partial selection maps logical reading order", () => {
  const runs = G.alignRuns('שלום עולם', [run('שלום עולם', 100, 50, true)]);
  const selected = G.selectedRange(runs, [{ left: 150, right: 190, top: 50, bottom: 70 }]);
  assert.deepEqual(selected, { start: 0, end: 4 });
});
test("line button follows text bounds on centered/padded paragraphs", () => {
  const text = { left: 340, right: 890, top: 200, bottom: 220 };
  assert.deepEqual(G.buttonPosition(text, false, 36, 1300, 800), { left: 295, top: 192 });
  assert.deepEqual(G.buttonPosition(text, true, 36, 1300, 800), { left: 899, top: 192 });
});
test("button stays in the viewport on narrow layouts", () => {
  assert.equal(G.buttonPosition({ left: 5, right: 300, top: 0, bottom: 20 }, false, 42, 320, 600).left, 2);
  assert.equal(G.buttonPosition({ left: 5, right: 318, top: 590, bottom: 610 }, true, 36, 320, 600).left, 282);
});
test("offers the opposite text gutter when the preferred one is occupied", () => {
  assert.deepEqual(
    G.buttonPositions({ left: 100, right: 500, top: 50, bottom: 70 }, false, 42, 800, 600),
    [{ left: 52, top: 39 }, { left: 506, top: 39 }]
  );
});
test("normalization preserves genuine single-letter words", () => {
  assert.equal(G.normalize('a b c d \u200bשלום\u200f  world'), 'a b c d שלום world');
});
test("page numbers and headers do not drag the alignment ahead", () => {
  const source = "Page one ends here. Chapter 3 begins now. The 7 dwarfs went home. More text 2 follows.";
  // Painted page: footer page number "2", a header that is not in the export,
  // then the next page's lines.
  const runs = G.alignRuns(source, [run('Page one ends here.'), run('2', 100, 80), run('Company Confidential', 100, 110),
    run('Chapter 3 begins now.', 100, 140), run('The 7 dwarfs went home.', 100, 170)]);
  assert.equal(runs[1].start, undefined);
  assert.equal(runs[2].start, undefined);
  assert.equal(runs[3].start, source.indexOf('Chapter'));
  assert.equal(runs[4].start, source.indexOf('The 7'));
});
test("a short first run without its context is not guessed", () => {
  const source = "Intro 4 text. Body starts here and continues.";
  const runs = G.alignRuns(source, [run('4', 100, 20), run('Body starts here and continues.', 100, 50)]);
  assert.equal(runs[0].start, undefined);
  assert.equal(runs[1].start, source.indexOf('Body'));
});
test("alignment can begin at a known source offset", () => {
  const source = "Same line. Middle. Same line. End.";
  const runs = G.alignRuns(source, [run('Same line.')], 12);
  assert.equal(runs[0].start, source.lastIndexOf('Same line.'));
});
test("a Hebrew line with an English word and a number is ordered right to left", () => {
  const ordered = G.orderRuns([run('Google', 200, 50), run('שלום', 300, 50, true), run('בשנת', 120, 50, true),
    run('2024', 60, 52), run('Next line', 100, 80)]);
  assert.deepEqual(ordered.map(r => r.text), ['שלום', 'Google', 'בשנת', '2024', 'Next line']);
});
test("an English line with a Hebrew word stays left to right", () => {
  const ordered = G.orderRuns([run('word', 300, 50), run('שלום', 200, 50, true), run('The', 100, 50)]);
  assert.deepEqual(ordered.map(r => r.text), ['The', 'שלום', 'word']);
});
test("line-preserving normalization keeps the exact offsets of normalize", () => {
  const raw = "﻿Title \r\n\r\n  Cell one\tCell two x ​שלום\n";
  assert.equal(G.normalizeLines(raw), "Title\nCell one\nCell two x שלום");
  assert.equal(G.normalizeLines(raw).replace(/\n/g, " "), G.normalize(raw));
});
test("exported comments are removed only when they are real Docs comments", () => {
  assert.equal(G.cleanDocsExport("Hi[a] there[b].\r\n[a]Fix\r\nreply\r\n[b]Two\r\n[1] Note"), "Hi there.\n[1] Note");
  assert.equal(G.cleanDocsExport("Choose [a] or [b].\n[a] is first."), "Choose [a] or [b].\n[a] is first.");
  assert.equal(G.cleanDocsExport("Text[b].\n[a]Out of order"), "Text[b].\n[a]Out of order");
});
test("a footnote painted at the page bottom does not unmap the next page", () => {
  const body = "First page text continues here. Next page opens with this line. " + "Filler sentence for length. ".repeat(40);
  const source = `${body}Next page opens with this line. And more.\n[1] The footnote explains the claim in detail.`;
  const runs = G.alignRuns(source, [run('First page text continues here.'), run('The footnote explains the claim in detail.', 100, 80),
    run('Next page opens with this line.', 100, 120), run('And more.', 100, 150)]);
  assert.equal(runs[1].start, source.indexOf('The footnote'));
  assert.equal(runs[2].start, source.lastIndexOf('Next page'));
  assert.equal(runs[3].start, source.indexOf('And more.'));
});
