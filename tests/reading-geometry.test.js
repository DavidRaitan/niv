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
