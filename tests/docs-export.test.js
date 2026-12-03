const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const script = fs.readFileSync(require.resolve("../background.js"), "utf8");
const slot = () => ({ listener: null, addListener(listener) { this.listener = listener; } });

// Loads the service worker with a scripted fetch to exercise the Google Docs
// export path and the right-click routing.
function fixture(responses) {
  const fetched = [], sent = [];
  const runtime = slot(), menus = slot();
  const chrome = {
    runtime: { onMessage: runtime, onInstalled: slot(), onStartup: slot(), getURL: v => v },
    tabs: { sendMessage: async (tabId, message, options) => { sent.push({ tabId, message, options }); return { accepted: true }; },
      update: async () => {}, onRemoved: slot() },
    tts: { stop() {}, getVoices: async () => [], speak() {} },
    storage: { local: { get: async () => ({}), set: async () => {} } },
    contextMenus: { removeAll() {}, create() {}, onClicked: menus },
    commands: { onCommand: slot() }, action: { onClicked: slot() }
  };
  const context = vm.createContext({ chrome, importScripts() {}, URL, URLSearchParams, AbortSignal, console,
    NivLanguage: { segmentText: () => [], buildAdaptiveChunks: () => [] },
    fetch: async url => {
      fetched.push(url);
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return { ok: next.status === 200, status: next.status, text: async () => next.body || "" };
    } });
  vm.runInContext(script, context);
  const ask = (message, sender) => new Promise(resolve => {
    if (runtime.listener(message, sender, resolve) !== true) resolve(undefined);
  });
  const sender = { url: "https://docs.google.com/document/d/abc/edit", tab: { id: 3 } };
  const read = () => ask({ type: "GET_GOOGLE_DOC_TEXT", docId: "abc" }, sender);
  return { read, fetched, sent, menus };
}

test("export keeps the document's line breaks", async () => {
  const f = fixture([{ status: 200, body: "Title\r\nBody." }]);
  assert.equal((await f.read()).text, "Title\r\nBody.");
});
test("a refused export reports why instead of failing silently", async () => {
  const f = fixture([{ status: 403 }, { status: 403 }]);
  assert.deepEqual({ ...(await f.read()) }, { text: "", error: "forbidden" });
});
test("a sign-in page is reported as a sign-in problem", async () => {
  const f = fixture([{ status: 200, body: "<html>Sign in</html>" }, { status: 200, body: "<!doctype html>" }]);
  assert.equal((await f.read()).error, "signin");
});
test("the second account address is tried when the first is not allowed", async () => {
  const f = fixture([{ status: 200, body: "<html>" }, { status: 200, body: "Text." }]);
  assert.equal((await f.read()).text, "Text.");
  assert.equal(f.fetched.length, 2);
});
test("a timed-out export stops instead of waiting twice", async () => {
  const timeout = Object.assign(new Error("slow"), { name: "TimeoutError" });
  const f = fixture([timeout, { status: 200, body: "late" }]);
  assert.equal((await f.read()).error, "timeout");
  assert.equal(f.fetched.length, 1);
});
test("right-click on an embedded Google Doc reaches that document's frame", async () => {
  const f = fixture([]);
  await f.menus.listener({ menuItemId: "niv-read-selection", selectionText: "Hello", frameId: 9,
    frameUrl: "https://docs.google.com/document/d/abc/preview" }, { id: 5, url: "https://claude.ai/chat/1" });
  assert.equal(f.sent[0].message.type, "READ_DOCS_SELECTION");
  assert.equal(f.sent[0].options.frameId, 9);
});
