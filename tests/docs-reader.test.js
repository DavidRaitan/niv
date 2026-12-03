const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const G = require("../reading-geometry.js");
const script = fs.readFileSync(require.resolve("../docs-reader.js"), "utf8");

// A rendered Docs fixture: the document export can contain more text than the
// currently materialized SVG lines. Exercise the public adapter, not its internals.
function fixture(source, lines, selected = [], copiedText = "") {
  const listeners = {}, frames = [], roots = [], timers = new Map();
  let timerId = 0, copyCalls = 0, programmaticMarks = 0;
  const scrollCalls = [];
  const box = (left, top, width, height = 20) => ({ left, top, right: left + width,
    bottom: top + height, width, height });
  class Element {
    constructor(name, rect = box(0, 0, 0)) {
      this.name = name; this.rect = rect; this.style = {}; this.dataset = {};
      this.children = []; this.events = {}; this.attributes = {}; this.isConnected = true;
    }
    append(...items) { this.children.push(...items.flatMap(item => item.name === "fragment" ? item.children : [item])); }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    setAttribute(key, value) { this.attributes[key] = value; }
    getAttribute(key) { return this.attributes[key] ?? null; }
    getBoundingClientRect() { return this.rect; }
    addEventListener(name, fn) { this.events[name] = fn; }
    attachShadow() { const shadow = new Element("shadow"); roots.push(shadow); return shadow; }
    getContext() { return { measureText: text => ({ width: text.length * 10 }) }; }
  }
  const editor = new Element("editor", box(0, 100, 1000, 600));
  editor.clientHeight = 600; editor.scrollHeight = 5000;
  editor.scrollBy = options => scrollCalls.push({ method: "by", ...options });
  editor.scrollTo = options => scrollCalls.push({ method: "to", ...options });
  const rendered = lines.map(({ text, top = 150, left = 300 }) => {
    const element = new Element("rect", box(left, top, text.length * 10));
    element.setAttribute("aria-label", text); return element;
  });
  const selections = selected.map(rect => new Element("rect", rect));
  const document = {
    documentElement: new Element("html"),
    createElement: name => new Element(name),
    createDocumentFragment: () => new Element("fragment"),
    querySelector: selector => selector === ".kix-appview-editor" ? editor : null,
    querySelectorAll: selector => selector.includes("role='paragraph'") ? rendered :
      selector.includes("selection") ? selections : [],
    addEventListener: (name, fn) => { listeners[name] = fn; }
  };
  const context = vm.createContext({ document, NivGeometry: G, URLSearchParams,
    innerWidth: 1000, innerHeight: 800, crypto: { randomUUID: () => String(++timerId) },
    location: { hostname: "docs.google.com", pathname: "/document/d/example/edit", search: "", origin: "https://docs.google.com" },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: fn => { frames.push(fn); return frames.length; },
    setTimeout: fn => { timers.set(++timerId, fn); return timerId; }, clearTimeout: id => timers.delete(id),
    setInterval: () => 1, clearInterval() {},
    addEventListener: (name, fn) => { listeners[name] = fn; },
    postMessage: data => {
      if (data.type !== "snapshot") return;
      queueMicrotask(() => listeners.message({ source: vm.runInContext("window", context),
        origin: "https://docs.google.com", data: { source: "niv-docs-canvas", type: "snapshot", id: data.id, canvases: [] } }));
    }
  });
  vm.runInContext("window = globalThis; top = window", context);
  vm.runInContext(script, context);
  const starts = [], seeks = [];
  const reader = context.NivDocsReader({ fetchText: async () => source,
    copySelection: async () => { copyCalls++; return copiedText; },
    markProgrammaticScroll: () => { programmaticMarks++; },
    start: (...args) => starts.push(args), seek: offset => seeks.push(offset), isPlaying: () => true, stop() {} });
  const plain = value => JSON.parse(JSON.stringify(value));
  const flush = () => { while (frames.length) frames.shift()(); };
  return { reader, selections, roots, rendered, listeners, editor, starts, seeks,
    flush, plain, box, scrollCalls, copyCalls: () => copyCalls,
    programmaticMarks: () => programmaticMarks };
}

test("page mode reads the entire export, including unrendered pages", async () => {
  const f = fixture("First page. Second page. Last page.", [{ text: "Second page." }]);
  assert.deepEqual(f.plain(await f.reader.prepare("page")), { text: "First page. Second page. Last page.", start: 0 });
  assert.equal(f.copyCalls(), 0);
});
test("native selected text includes pages outside the viewport", async () => {
  const f = fixture("Before. One. Two. Three. After.", [{ text: "Two." }],
    [{ left: 300, top: 150, right: 340, bottom: 170, width: 40, height: 20 }], "One. Two. Three.");
  assert.deepEqual(f.plain(await f.reader.prepare("page")), { text: "One. Two. Three.", start: 8 });
  assert.equal(f.copyCalls(), 1);
});
test("visible selection falls back to exact character geometry when Copy is unavailable", async () => {
  const f = fixture("Before. Alpha beta. After.", [{ text: "Alpha beta." }],
    [{ left: 360, top: 150, right: 400, bottom: 170, width: 40, height: 20 }]);
  assert.deepEqual(f.plain(await f.reader.prepare("page")), { text: "beta", start: 14 });
});
test("a clipped selection never silently reads just its visible fragment", async () => {
  const f = fixture("Before. Alpha beta. After.", [{ text: "Alpha beta.", top: 95 }],
    [{ left: 300, top: 95, right: 400, bottom: 115, width: 100, height: 20 }]);
  await assert.rejects(f.reader.prepare("page"), /full selection/);
});
test("right-click selection resolves repeated text using the visible occurrence", async () => {
  const source = "Same. First ending. Same. Second ending.";
  const f = fixture(source, [{ text: "Same. Second ending." }],
    [{ left: 300, top: 150, right: 350, bottom: 170, width: 50, height: 20 }]);
  assert.deepEqual(f.plain(await f.reader.prepare("selection", null, "Same.")), { text: "Same.", start: 20 });
});
test("from-here reads the suffix and rejects stale line anchors", async () => {
  const f = fixture("Before. Start here. Continue.", [{ text: "Start here." }]);
  assert.deepEqual(f.plain(await f.reader.prepare("from", { offset: 8, text: "Start here." })),
    { text: "Start here. Continue.", start: 8 });
  await assert.rejects(f.reader.prepare("from", { offset: 8, text: "Old line." }), /line changed/);
});
test("sentence and darker word overlays coexist and clear together", async () => {
  const f = fixture("Alpha beta.", [{ text: "Alpha beta." }]);
  f.reader.setEnabled(true);
  await f.reader.prepare("page");
  f.reader.highlight({ start: 0, end: 11 }, { start: 6, end: 10 }); f.flush();
  const [, sentence, word] = f.roots[0].children;
  assert.equal(sentence.children[0].className, "sentence");
  assert.equal(word.children[0].className, "word");
  assert.match(word.children[0].style.cssText, /left:360px/);
  assert.match(word.children[0].style.cssText, /width:40px/);
  f.reader.clear();
  assert.equal(sentence.children.length, 0); assert.equal(word.children.length, 0);
});

test("free browse keeps highlighting but never moves the Docs viewport", async () => {
  const f = fixture("Alpha beta.", [{ text: "Alpha beta.", top: 650 }]);
  f.reader.setEnabled(true);
  await f.reader.prepare("page");
  f.reader.setFollowing(false);
  f.reader.highlight({ start: 0, end: 11 }, { start: 6, end: 10 }); f.flush();
  assert.equal(f.scrollCalls.length, 0);
  assert.equal(f.programmaticMarks(), 0);
  const [, sentence, word] = f.roots[0].children;
  assert.equal(sentence.children[0].className, "sentence");
  assert.equal(word.children[0].className, "word");
});

test("return to reading aligns the rendered word near the upper middle", async () => {
  const f = fixture("Alpha beta.", [{ text: "Alpha beta.", top: 650 }]);
  f.reader.setEnabled(true);
  await f.reader.prepare("page");
  f.reader.setFollowing(false);
  f.reader.highlight({ start: 0, end: 11 }, { start: 6, end: 10 });
  f.reader.returnToReading(6);
  assert.equal(f.scrollCalls.at(-1).method, "by");
  assert.equal(f.scrollCalls.at(-1).top, 340);
  assert.equal(f.programmaticMarks(), 1);
});

test("return to an unrendered Docs page estimates its virtual scroll position", async () => {
  const source = `${"Start ".repeat(100)}finish`;
  const f = fixture(source, [{ text: "Start" }]);
  f.reader.setEnabled(true);
  await f.reader.prepare("page");
  f.reader.setFollowing(false);
  f.reader.returnToReading(source.length - 3);
  const scroll = f.scrollCalls.at(-1);
  assert.equal(scroll.method, "to");
  assert.ok(scroll.top > 4300 && scroll.top <= 4400);
});
