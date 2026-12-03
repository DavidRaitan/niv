const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const script = fs.readFileSync(require.resolve("../docs-canvas.js"), "utf8");

function fixture() {
  const canvases = [], messages = [], listeners = {};
  class Context {
    constructor(canvas) {
      this.canvas = canvas; this.direction = 'ltr'; this.textAlign = 'start';
      this.font = '20px Arial'; this.fillStyle = '#ffffff'; this.globalAlpha = 1;
      this.matrix = { a: 2, b: 0, c: 0, d: 2, e: 10, f: 20 };
    }
    measureText(text) { return { width: text.length * 10, fontBoundingBoxAscent: 15, fontBoundingBoxDescent: 5 }; }
    getTransform() { return this.matrix; }
    fillText(...args) { this.drawn = args; return 'original-result'; }
    strokeText() {}
    clearRect() {}
    fillRect() {}
    drawImage() {}
    reset() {}
  }
  const context = { CanvasRenderingContext2D: Context,
    location: { pathname: '/document/d/example/edit', origin: 'https://docs.google.com' },
    document: { querySelectorAll: () => canvases },
    setTimeout: () => 1,
    addEventListener: (name, fn) => { listeners[name] = fn; },
    postMessage: data => messages.push(data) };
  context.window = context; context.top = context;
  vm.runInNewContext(script, context);
  function canvas(visible = true) {
    const canvas = { width: 1000, height: 1000, dataset: {} };
    if (visible) canvases.push(canvas);
    return new Context(canvas);
  }
  function snapshot() {
    // Obtain the contextified global for the event.source identity check.
    vm.runInNewContext('0', {});
    const source = vm.runInNewContext('window', context);
    listeners.message({ source, origin: context.location.origin,
      data: { source: 'niv-docs-reader', type: 'snapshot', id: 'request' } });
    return JSON.parse(JSON.stringify(messages.at(-1).canvases));
  }
  return { canvas, snapshot, context };
}
test("observes draw calls without changing their arguments or result", () => {
  const f = fixture(), ctx = f.canvas();
  assert.equal(ctx.fillText('Hello', 100, 100), 'original-result');
  assert.deepEqual(ctx.drawn, ['Hello', 100, 100]);
  const run = f.snapshot()[0].runs[0];
  assert.equal(run.text, 'Hello');
  assert.deepEqual(run.rect, { left: 210, right: 310, top: 190, bottom: 230 });
  assert.deepEqual(run.chars[1], { left: 230, right: 250, top: 190, bottom: 230 });
});
test("partial canvas repaint removes old text without removing unrelated lines", () => {
  const f = fixture(), ctx = f.canvas();
  ctx.fillText('Old', 100, 100); ctx.fillText('Keep', 100, 200);
  ctx.clearRect(90, 80, 100, 40); ctx.fillText('New', 100, 100);
  assert.deepEqual(f.snapshot()[0].runs.map(run => run.text), ['Keep', 'New']);
});
test("offscreen tile copies carry text positions through drawImage transforms", () => {
  const f = fixture(), offscreen = f.canvas(false), visible = f.canvas();
  offscreen.matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  offscreen.fillText('Tile', 20, 40);
  visible.drawImage(offscreen.canvas, 50, 60);
  const run = f.snapshot()[0].runs[0];
  assert.equal(run.text, 'Tile');
  assert.deepEqual(run.rect, { left: 150, right: 230, top: 190, bottom: 230 });
});
test("RTL text starts at the right edge and advances leftward", () => {
  const f = fixture(), ctx = f.canvas(); ctx.direction = 'rtl';
  ctx.fillText('שלום', 100, 100);
  const run = f.snapshot()[0].runs[0];
  assert.ok(run.chars[0].left > run.chars[3].left);
  assert.equal(run.rect.right, 210);
});
test("canvas resize discards stale content", () => {
  const f = fixture(), ctx = f.canvas();
  ctx.fillText('Before', 100, 100); ctx.canvas.width = 800; ctx.fillText('After', 100, 100);
  assert.deepEqual(f.snapshot()[0].runs.map(run => run.text), ['After']);
});
test("selection drawing is tracked and cleared separately from text", () => {
  const f = fixture(), ctx = f.canvas(); ctx.fillStyle = 'rgba(118, 167, 250, 0.5)';
  ctx.fillRect(100, 100, 50, 20);
  assert.equal(f.snapshot()[0].selections.length, 1);
  ctx.clearRect(100, 100, 50, 20);
  assert.equal(f.snapshot().length, 0);
});
test("Hebrew drawn on a left-to-right canvas still maps its first letter to the right", () => {
  const f = fixture(), ctx = f.canvas(); ctx.direction = 'ltr';
  ctx.fillText('שלום', 100, 100);
  const run = f.snapshot()[0].runs[0];
  assert.equal(run.rtl, true);
  assert.equal(run.rect.left, 210);
  assert.ok(run.chars[0].left > run.chars[3].left);
});
test("an English word inside a right-to-left paragraph keeps left-to-right letters", () => {
  const f = fixture(), ctx = f.canvas(); ctx.direction = 'rtl';
  ctx.fillText('Google', 100, 100);
  const run = f.snapshot()[0].runs[0];
  assert.equal(run.rtl, false);
  assert.equal(run.rect.right, 210);
  assert.ok(run.chars[0].left < run.chars[5].left);
});
