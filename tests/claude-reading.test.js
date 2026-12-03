const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../tts-player.js"), "utf8");

// Execute the production functions with a small document fixture. These
// regressions concern content and frame ownership, not the rendered glyph.
function productionFunction(name, globals) {
  const start = source.indexOf(`  function ${name}(`);
  const end = source.indexOf("\n  function ", start + 1);
  return vm.runInNewContext(`(${source.slice(start, end).trim()})`, globals);
}

test("seeking starts at the clicked word without replaying its sentence", () => {
  const wordStart = productionFunction("getWordStart", { Intl });
  const text = "First sentence. Now read precisely this word onward.";
  for (const offset of [text.indexOf("precisely"), text.indexOf("precisely") + 4,
    text.indexOf("precisely") + "precisely".length]) {
    assert.equal(wordStart(text, offset), text.indexOf("precisely"));
  }
  assert.equal(wordStart(text, text.indexOf("this")), text.indexOf("this"));
  assert.equal(wordStart("שלום עולם חדש", 7), 5);
  assert.equal(wordStart("Don't cut words", 3), 0);
});

test("word seeking preserves spacing at the start of a word", () => {
  const offset = productionFunction("normalizedOffsetToBoundary", {
    document: { createRange: () => ({
      selectNodeContents() {}, setEnd() {}, cloneContents: () => "First "
    }) },
    buildTextMap: text => ({ normText: text })
  });
  assert.equal(offset({}, {}, 0, false), 6);
  assert.equal(offset({}, {}, 0), 5);
});

test("Claude headings and short bold-only labels receive paragraph controls", () => {
  const heading = { innerText: 'A. Ends on “heal the fractured world”', contains: () => false };
  const boldLabel = {
    innerText: "C. Both, a touch longer:", contains: () => false,
    querySelector: selector => selector === "strong, b" ? { innerText: "C. Both, a touch longer:" } : null
  };
  const root = {
    querySelectorAll: selector => selector === "div, span, strong, b" ? [boldLabel] :
      selector.includes("h3") ? [heading] : []
  };
  const getBlocks = productionFunction("getAiReadableBlocks", {
    isGoogleAiMode: false, normalizeWhitespace: text => text.trim(), looksLikeProse: () => false,
    isAiControlOrCitation: () => false, getComputedStyle: () => ({ display: "block" })
  });
  assert.deepEqual(Array.from(getBlocks(root)), [heading, boldLabel]);
});

test("a standalone inline bold subtitle is readable without a paragraph wrapper", () => {
  const label = {
    innerText: "B. Another version:",
    matches: selector => selector === "strong, b",
    querySelector: () => null,
    contains: () => false
  };
  const root = {
    querySelectorAll: selector => selector === "div, span, strong, b" ? [label] : []
  };
  const getBlocks = productionFunction("getAiReadableBlocks", {
    isGoogleAiMode: false, normalizeWhitespace: text => text.trim(), looksLikeProse: () => false,
    isAiControlOrCitation: () => false, getComputedStyle: () => ({ display: "inline" })
  });
  assert.deepEqual(Array.from(getBlocks(root)), [label]);
});

test("a response root that is itself a subtitle receives a control", () => {
  const root = {
    innerText: "C. Both:", matches: selector => selector.includes("h3"),
    querySelectorAll: () => [], contains: () => false
  };
  const getBlocks = productionFunction("getAiReadableBlocks", {
    isGoogleAiMode: false, normalizeWhitespace: text => text.trim(), isAiControlOrCitation: () => false
  });
  assert.deepEqual(Array.from(getBlocks(root)), [root]);
});

test("a short plain block subtitle does not need sentence punctuation or six words", () => {
  const subtitle = {
    innerText: "Another version", querySelector: () => null, contains: () => false
  };
  const root = {
    querySelectorAll: selector => selector === "div, span, strong, b" ? [subtitle] : []
  };
  const getBlocks = productionFunction("getAiReadableBlocks", {
    isGoogleAiMode: false, normalizeWhitespace: text => text.trim(), looksLikeProse: () => false,
    hasOwnReadableText: () => true, isAiControlOrCitation: () => false,
    getComputedStyle: () => ({ display: "block" })
  });
  assert.deepEqual(Array.from(getBlocks(root)), [subtitle]);
});

test("one response toolbar does not exclude subtitles in another response", () => {
  const complete = { id: "complete" }, streaming = { id: "streaming" };
  const roots = productionFunction("getClaudeResponseRoots", {
    isClaude: true, chatSites: null, getClaudeReadAloudActions: () => [{}],
    findClaudeResponseRootFromAction: () => complete,
    claudeMessageSelectors: [], claudeContentSelectors: [".font-claude-response"],
    document: { querySelectorAll: () => [streaming] },
    uniqueVisibleClaudeRoots: items => items
  });
  assert.deepEqual(Array.from(roots()), [complete, streaming]);
});

test("hovering an unscanned subtitle creates its read-from-here control immediately", () => {
  const target = { closest: () => null };
  const subtitle = { contains: element => element === target };
  const button = {};
  const buttons = new Map();
  let positioned = false;
  const atTarget = productionFunction("aiParagraphAtTarget", {
    INTERACTIVE_SELECTOR: "button", aiParagraphButtons: buttons,
    scannedAiRoots: new WeakSet(),
    siteAdapter: { responseRootFor: () => ({}) },
    getAiReadableBlocks: () => [subtitle], makeAiParagraphButton: () => button,
    positionAiParagraphButton: (element, control) => {
      positioned = element === subtitle && control === button;
    }
  });
  assert.equal(atTarget(target), subtitle);
  assert.equal(buttons.get(subtitle), button);
  assert.equal(positioned, true);
});

test("read from here includes bold section labels between paragraphs in order", () => {
  const runs = ["Intro.", "A. First option:", "First quotation.", "B. Second option:", "Second quotation."];
  const root = {};
  let startIndex = 0;
  const collect = productionFunction("collectTextFromElement", {
    isGoogleAiMode: false, readRootText: () => runs.join(" "),
    document: { createRange: () => ({
      selectNodeContents: () => {},
      setStartBefore: element => { startIndex = element.index; },
      cloneContents: () => runs.slice(startIndex).join(" ")
    }) },
    buildTextMap: fragment => ({ normText: fragment })
  });
  assert.equal(collect({ index: 1 }, root),
    "A. First option: First quotation. B. Second option: Second quotation.");
});

test("embedded artifacts cannot create a second persistent dock", () => {
  for (const nested of [false, true]) {
    const canRender = productionFunction("canRenderPlayerHere", {
      isNestedFrame: nested, isGeminiSidePanelDocument: () => false
    });
    assert.equal(canRender(), !nested);
  }
  const sidePanel = productionFunction("canRenderPlayerHere", {
    isNestedFrame: true, isGeminiSidePanelDocument: () => true
  });
  assert.equal(sidePanel(), true);
});
