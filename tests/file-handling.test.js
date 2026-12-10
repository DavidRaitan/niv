const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const backgroundScript = fs.readFileSync(path.join(root, "background.js"), "utf8");
const formatsScript = fs.readFileSync(path.join(root, "file-formats.js"), "utf8");

function eventSlot() {
  return { listener: null, addListener(listener) { this.listener = listener; } };
}

function fixture(stored = {}) {
  const updates = [];
  const created = [];
  const menus = [];
  const runtimeMessages = eventSlot();
  const chrome = {
    runtime: {
      onMessage: runtimeMessages,
      onInstalled: eventSlot(),
      onStartup: eventSlot(),
      getURL: value => `chrome-extension://niv/${value}`
    },
    tabs: {
      update: async (tabId, props) => updates.push({ tabId, url: props.url }),
      create: async props => created.push(props.url),
      sendMessage: async () => {},
      onRemoved: eventSlot(),
      onUpdated: eventSlot()
    },
    webRequest: { onHeadersReceived: eventSlot() },
    tts: { stop() {}, getVoices: async () => [], speak() {} },
    storage: { local: { get: async () => ({ ...stored }), set: async () => {} } },
    contextMenus: { removeAll(callback) { callback(); }, create(item) { menus.push(item); }, onClicked: eventSlot() },
    commands: { onCommand: eventSlot() },
    action: { onClicked: eventSlot() }
  };
  const context = vm.createContext({
    chrome, URL, URLSearchParams, AbortSignal, TextDecoder, console,
    importScripts() {}
  });
  context.globalThis = context;
  vm.runInContext(formatsScript, context);
  vm.runInContext(backgroundScript, context);
  const headers = (url, contentType, extra = {}) => chrome.webRequest.onHeadersReceived.listener({
    tabId: 4, url, method: "GET", statusCode: 200,
    responseHeaders: [{ name: "Content-Type", value: contentType }, ...(extra.headers || [])],
    ...extra
  });
  const message = (payload, sender) => runtimeMessages.listener(payload, sender, () => {});
  return { chrome, updates, created, menus, headers, message };
}

const viewer = (url, kind) => `chrome-extension://niv/file-viewer.html?${new URLSearchParams({ url, kind })}`;

test("redirects web text files to the Niv file viewer and leaves pages, JSON and downloads alone", () => {
  const f = fixture();
  f.headers("https://a.com/notes.md", "text/plain; charset=utf-8");
  f.headers("https://a.com/movie.srt", "application/x-subrip");
  f.headers("https://a.com/page", "text/html");
  f.headers("https://a.com/api.json", "application/json");
  f.headers("https://a.com/data.csv", "text/csv", { headers: [{ name: "Content-Disposition", value: "attachment" }] });
  f.headers("https://a.com/form.txt", "text/plain", { method: "POST" });
  f.headers("https://a.com/missing.txt", "text/plain", { statusCode: 404 });
  f.headers("file:///Users/me/notes.txt", "text/plain");
  assert.deepEqual(f.updates, [
    { tabId: 4, url: viewer("https://a.com/notes.md", "markdown") },
    { tabId: 4, url: viewer("https://a.com/movie.srt", "subtitles") }
  ]);
});

const tick = () => new Promise(resolve => setImmediate(resolve));

test("still sends PDFs to the PDF viewer", async () => {
  const f = fixture();
  f.headers("https://a.com/doc", "application/pdf");
  await tick();
  assert.deepEqual(f.updates, [{ tabId: 4, url: "chrome-extension://niv/pdf-viewer.html?url=https%3A%2F%2Fa.com%2Fdoc" }]);
});

test("'Open PDFs in Niv automatically' off leaves web PDFs in Chrome's viewer", async () => {
  const off = fixture({ nivPdfAutoOpen: false });
  off.headers("https://a.com/doc.pdf", "application/pdf");
  await tick();
  assert.deepEqual(off.updates, []);
  const on = fixture({ nivPdfAutoOpen: true });
  on.headers("https://a.com/doc.pdf", "application/pdf");
  await tick();
  assert.equal(on.updates.length, 1);
});

test("opens local text files once file access lets Chrome report their URL", () => {
  const f = fixture();
  const onUpdated = f.chrome.tabs.onUpdated.listener;
  onUpdated(9, { url: "file:///Users/me/%D7%A9%D7%99%D7%A8.txt" });
  onUpdated(9, { status: "complete" });
  onUpdated(9, { url: "file:///Users/me/script.py" });
  onUpdated(9, { url: "https://a.com/notes.txt" });
  assert.deepEqual(f.updates, [{ tabId: 9, url: viewer("file:///Users/me/%D7%A9%D7%99%D7%A8.txt", "text") }]);
});

test("'Open original' from the viewer bypasses the next redirect only", () => {
  const f = fixture();
  const sender = { tab: { id: 4 }, url: "chrome-extension://niv/file-viewer.html?url=x" };
  f.message({ type: "OPEN_NATIVE_FILE", url: "https://a.com/notes.txt", bypass: true }, sender);
  assert.deepEqual(f.updates, [{ tabId: 4, url: "https://a.com/notes.txt" }]);
  f.headers("https://a.com/notes.txt", "text/plain");
  assert.equal(f.updates.length, 1);
  f.headers("https://a.com/notes.txt", "text/plain");
  assert.equal(f.updates.length, 2);

  f.message({ type: "OPEN_NATIVE_FILE", url: "javascript:alert(1)", bypass: true }, sender);
  f.message({ type: "OPEN_NATIVE_FILE", url: "https://a.com/x.txt" }, { tab: { id: 4 }, url: "https://evil.example/" });
  assert.equal(f.updates.length, 2);
});

test("adds link and toolbar menus for files", async () => {
  const f = fixture();
  await f.chrome.runtime.onInstalled.listener();
  const link = f.menus.find(item => item.id === "niv-read-linked-file");
  assert.deepEqual(Array.from(link.contexts), ["link"]);
  assert.ok(link.targetUrlPatterns.includes("*://*/*.docx"));
  assert.deepEqual(Array.from(f.menus.find(item => item.id === "niv-open-file").contexts), ["action"]);

  await f.chrome.contextMenus.onClicked.listener({ menuItemId: "niv-read-linked-file", linkUrl: "https://a.com/book.epub" }, { id: 2, index: 0 });
  await f.chrome.contextMenus.onClicked.listener({ menuItemId: "niv-open-file" }, { id: 2, index: 0 });
  assert.deepEqual(f.created, [
    `chrome-extension://niv/file-viewer.html?${new URLSearchParams({ url: "https://a.com/book.epub" })}`,
    "chrome-extension://niv/file-viewer.html"
  ]);
});

test("toolbar click opens a local JSON file in the viewer", async () => {
  const f = fixture();
  await f.chrome.action.onClicked.listener({ id: 3, url: "file:///Users/me/data.json" });
  assert.deepEqual(f.updates, [{ tabId: 3, url: viewer("file:///Users/me/data.json", "json") }]);
});

test("viewer pages load the formats module and the shared player", () => {
  const html = fs.readFileSync(path.join(root, "file-viewer.html"), "utf8");
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(scripts, ["accent.js", "reader-text-size.js", "file-formats.js", "file-book.js", "reader-book.js", "text-quality.js", "pdf-text.js", "niv-store.js", "niv-highlights.js", "niv-sync.js", "niv-library.js", "file-viewer.js", "language-utils.js", "reading-geometry.js", "follow-controller.js", "tts-player.js", "reader-notes.js", "reader-highlights.js", "reader-library.js", "reader-search.js", "edge-voice.js", "audiobook.js"]);
  assert.match(html, /id="niv-pdf-document"/);
  assert.match(html, /data-niv-document-state="loading"/);
  const pdfHtml = fs.readFileSync(path.join(root, "pdf-viewer.html"), "utf8");
  assert.ok(pdfHtml.indexOf("file-formats.js") < pdfHtml.indexOf("pdf-viewer.js"));
  assert.ok(pdfHtml.indexOf("pdf-text.js") < pdfHtml.indexOf("pdf-viewer.js"));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  assert.equal(manifest.mime_types_handler, undefined);
  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  assert.match(readme, /Allow access to file URLs/);
});

test("reader titles follow the file name's direction so RTL names keep their start", () => {
  for (const [file, id] of [["pdf-viewer.html", "pdf-title"], ["file-viewer.html", "file-title"]]) {
    const html = fs.readFileSync(path.join(root, file), "utf8");
    assert.match(html, new RegExp(`id="${id}" dir="auto"`));
  }
  const theme = fs.readFileSync(path.join(root, "reader-theme.css"), "utf8");
  assert.match(theme, /#file-title, #pdf-title \{[^}]*text-overflow: ellipsis/);
});

test("a PDF Niv can't read shows one plain message with a Chrome's Viewer button, and no player", () => {
  const html = fs.readFileSync(path.join(root, "pdf-viewer.html"), "utf8");
  assert.match(html, /<strong>Niv can’t read this PDF<\/strong>/);
  assert.match(html, /id="pdf-error-open"[^>]*>Open in Chrome’s Viewer</);
  const viewer = fs.readFileSync(path.join(root, "pdf-viewer.js"), "utf8");
  assert.match(viewer, /getElementById\("pdf-error-open"\)\.addEventListener\("click", openNativeViewer\)/);
  const player = fs.readFileSync(path.join(root, "tts-player.js"), "utf8");
  const start = player.indexOf("  function shouldShowPersistentPlayer(");
  const body = player.slice(start, player.indexOf("\n  }", start) + 4);
  const context = vm.createContext({ enabled: true, canRenderPlayerHere: () => true,
    document: { documentElement: { dataset: { nivDocumentState: "ready" } } } });
  vm.runInContext(body, context);
  assert.equal(vm.runInContext("shouldShowPersistentPlayer()", context), true);
  context.document.documentElement.dataset.nivDocumentState = "error";
  assert.equal(vm.runInContext("shouldShowPersistentPlayer()", context), false);
});
