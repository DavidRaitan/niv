const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const G = require("../reading-geometry.js");
const L = require("../language-utils.js");
const source = fs.readFileSync(require.resolve("../tts-player.js"), "utf8");

function declaration(name) {
  const start = source.search(new RegExp(`  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n  }", start) + 4);
}

test("Docs paragraphs become separate spoken chunks and the highlight still lands on them", () => {
  const text = G.normalizeLines("Weekly report\r\n\r\n* Ship the reader\r\nשלום לכולם. Next steps follow.");
  const chunks = L.buildAdaptiveChunks(text, { maxLength: 300, probeWords: 0 }).map(chunk => chunk.text);
  assert.deepEqual(chunks.slice(0, 2), ["Weekly report", "* Ship the reader"]);
  const context = vm.createContext({ playbackSourceText: text, playbackSourceStart: 40, searchFrom: 40,
    activeDocsChunkSourceOffset: -1, activeChunkMatch: null, lastMatchEnd: 0 });
  vm.runInContext(`${declaration("normalizeWhitespace")}
    let docsFlatSource = { text: null, flat: "" };
    ${declaration("locateDocsChunk")}`, context);
  const offsets = [];
  for (const chunk of chunks) {
    offsets.push(vm.runInContext(`locateDocsChunk(${JSON.stringify(chunk)})`, context));
    vm.runInContext("searchFrom = lastMatchEnd", context);
  }
  chunks.forEach((chunk, i) => assert.equal(text.slice(offsets[i], offsets[i] + chunk.length).replace(/\n/g, " "), chunk));
});

function clipboardContext(state, copyText = "Copied words") {
  const doc = { getSelection: () => ({ toString: () => "" }),
    execCommand: () => { state.text = copyText; state.rich = null; return true; } };
  return vm.createContext({ NivGeometry: G,
    document: { querySelector: () => ({ contentDocument: doc }) },
    navigator: { clipboard: {
      readText: async () => state.text,
      read: async () => { if (state.richBlocked) throw new Error("blocked"); return state.rich; },
      write: async items => { if (state.writeBlocked) throw new Error("unsupported"); state.text = items.text; state.rich = items; },
      writeText: async value => { state.text = value; }
    } } });
}
test("reading a Docs selection puts the user's clipboard back", async () => {
  const state = { text: "user clip", rich: { text: "user clip", html: "<b>user clip</b>" } };
  const context = clipboardContext(state);
  vm.runInContext(declaration("readGoogleDocsCopiedSelection"), context);
  assert.equal(await vm.runInContext("readGoogleDocsCopiedSelection()", context), "Copied words");
  assert.equal(state.text, "user clip");
  assert.equal(state.rich.html, "<b>user clip</b>");
});
test("when rich formats cannot be restored the plain text still is", async () => {
  const state = { text: "user clip", rich: { text: "user clip" }, writeBlocked: true };
  const context = clipboardContext(state);
  vm.runInContext(declaration("readGoogleDocsCopiedSelection"), context);
  assert.equal(await vm.runInContext("readGoogleDocsCopiedSelection()", context), "Copied words");
  assert.equal(state.text, "user clip");
});
test("Docs is never asked to copy when the clipboard cannot be saved first", async () => {
  const state = { text: "user clip" };
  const context = clipboardContext(state);
  vm.runInContext(declaration("readGoogleDocsCopiedSelection"), context);
  context.navigator.clipboard.readText = async () => { throw new Error("not focused"); };
  assert.equal(await vm.runInContext("readGoogleDocsCopiedSelection()", context), "");
  assert.equal(state.text, "user clip");
});
test("export failures surface a specific, actionable message", async () => {
  const replies = [{ text: "", error: "forbidden" }, { text: "", error: "timeout" }, { text: "Body\r\nNext" }];
  const context = vm.createContext({ NivGeometry: G, URLSearchParams,
    location: { pathname: "/document/d/abc/edit", search: "" },
    chrome: { runtime: { sendMessage: async () => replies.shift() } } });
  vm.runInContext(`${declaration("googleDocsExportError")}\n${declaration("readGoogleDocsExportText")}`, context);
  await assert.rejects(vm.runInContext("readGoogleDocsExportText()", context), /turned off downloading/);
  await assert.rejects(vm.runInContext("readGoogleDocsExportText()", context), /too long/);
  assert.equal(await vm.runInContext("readGoogleDocsExportText()", context), "Body\r\nNext");
});
test("an unchanged clipboard is never mistaken for the selection", async () => {
  const state = { text: "Copied words" };
  const context = clipboardContext(state, "Copied words");
  vm.runInContext(declaration("readGoogleDocsCopiedSelection"), context);
  assert.equal(await vm.runInContext("readGoogleDocsCopiedSelection()", context), "");
});
test("a numbered list label stays with its item instead of being spoken alone", () => {
  const chunks = L.buildAdaptiveChunks(G.normalizeLines("Steps\r\n1. Open the file.\r\nb. Save it. Then close.\r\nThe year 2024. Done."),
    { maxLength: 300, probeWords: 0 }).map(chunk => chunk.text);
  assert.deepEqual(chunks, ["Steps", "1. Open the file.", "b. Save it.", "Then close.", "The year 2024.", "Done."]);
});
