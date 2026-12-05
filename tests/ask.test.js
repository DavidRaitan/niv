const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
let script = source;
const slot = () => ({ listener: null, addListener(l) { this.listener = l; } });

function load(stored, fetchImpl) {
  const chrome = {
    runtime: { onMessage: slot(), onInstalled: slot(), onStartup: slot(), getURL: v => `chrome-extension://niv/${v}` },
    tabs: { sendMessage: async () => {}, onRemoved: slot(), onUpdated: slot() },
    webRequest: { onHeadersReceived: slot() }, tts: { stop() {}, getVoices: async () => [], speak() {} },
    storage: { local: { get: async () => stored, set: async () => {} }, onChanged: slot() },
    contextMenus: { removeAll(cb) { cb(); }, create() {}, update() {}, onClicked: slot() },
    commands: { onCommand: slot() }, action: { onClicked: slot() }
  };
  const context = vm.createContext({ chrome, URL, URLSearchParams, AbortSignal, TextDecoder, console, importScripts() {}, NivAskPassages: require("../ask-passages.js"), fetch: fetchImpl });
  context.globalThis = context;
  vm.runInContext(script, context);
  const ask = (message, sender) => new Promise(resolve => {
    const async = chrome.runtime.onMessage.listener({ type: "NIV_ASK", ...message }, sender, resolve);
    if (async !== true) resolve("ignored");
  });
  return { context, ask };
}

test("web results are parsed from DuckDuckGo's HTML page, skipping ads", () => {
  const { context } = load({});
  const html = `<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=x">Example &amp; Co</a>
    <a class="result__snippet" href="#">A <b>useful</b> snippet</a>
    <a class="result__a" href="https://duckduckgo.com/y.js?ad_domain=x">Ad</a><a class="result__snippet">ad</a>`;
  const results = JSON.parse(JSON.stringify(context.parseSearchResults(html)));
  assert.deepEqual(results, [{ title: "Example & Co", url: "https://example.com/a", snippet: "A useful snippet" }]);
});

test("Ask needs setup without a key, and only Niv's own pages may use it", async () => {
  const reader = { url: "chrome-extension://niv/file-viewer.html" };
  assert.deepEqual(JSON.parse(JSON.stringify(await load({}).ask({ question: "q" }, reader))), { needsSetup: true });
  let called = false;
  const withKey = load({ nivCloudflare: { accountId: "a", token: "t" } }, async () => { called = true; });
  assert.equal(await withKey.ask({ question: "q" }, { url: "https://evil.example/", tab: { id: 1 } }), "ignored");
  assert.equal(called, false);
});

test("Ask sends the document and question to Workers AI and returns the answer", async () => {
  let request;
  const { ask } = load({ nivCloudflare: { accountId: "acc", token: "tok" } }, async (url, init) => {
    request = { url, init };
    return { ok: true, status: 200, json: async () => ({ success: true, result: { response: " Pigeons. " } }) };
  });
  const reply = await ask({ question: "Who carries packets?", context: "Avian carriers carry IP.", title: "rfc1149" },
    { url: "chrome-extension://niv/pdf-viewer.html" });
  assert.equal(reply.answer, "Pigeons.");
  assert.match(request.url, /accounts\/acc\/ai\/run\/@cf\/google\/gemma-4-26b-a4b-it$/);
  assert.equal(request.init.headers.Authorization, "Bearer tok");
  assert.match(JSON.parse(request.init.body).messages[0].content, /Avian carriers carry IP/);
});

test("the toolbar icon opens Niv's panel, and only the panel may drive its messages", async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  assert.equal(manifest.action.default_popup, "popup.html");
  const { context } = load({});
  const reply = await new Promise(resolve => {
    const async = context.chrome.runtime.onMessage.listener({ type: "NIV_POPUP_READER_KIND", url: "https://a.com/x.pdf" },
      { url: "chrome-extension://niv/popup.html" }, resolve);
    assert.equal(async, true);
  });
  assert.equal(reply.kind, "pdf");
  const outsider = context.chrome.runtime.onMessage.listener({ type: "NIV_POPUP_OPEN_FILE" }, { url: "https://evil.example/" }, () => {});
  assert.notEqual(outsider, true);
});

test("Ask decides by itself to search the web, then answers with sources", async () => {
  const calls = [];
  const { ask } = load({ nivCloudflare: { accountId: "acc", token: "tok" } }, async (url, init) => {
    calls.push(url);
    if (url.startsWith("https://html.duckduckgo.com/")) {
      return { ok: true, status: 200, text: async () => '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fqos">QoS explained</a><a class="result__snippet">Quality of service is…</a>' };
    }
    const first = calls.filter(u => u.includes("/ai/run/")).length === 1;
    return { ok: true, status: 200, json: async () => ({ success: true, result: { response: first ? "SEARCH: quality of service networking" : "It means priority handling [1]." } }) };
  });
  const reply = await ask({ question: "What does QoS mean here?", context: "Pigeons have QoS.", title: "rfc" }, { url: "chrome-extension://niv/pdf-viewer.html" });
  assert.equal(reply.answer, "It means priority handling [1].");
  assert.equal(reply.searched, "quality of service networking");
  assert.equal(reply.sources[0].url, "https://example.com/qos");
  assert.equal(calls.filter(u => u.includes("/ai/run/")).length, 2);
});

test("Ask answers in one call when the document is enough", async () => {
  let calls = 0;
  const { ask } = load({ nivCloudflare: { accountId: "acc", token: "tok" } }, async () => {
    calls++;
    return { ok: true, status: 200, json: async () => ({ success: true, result: { response: "From the page." } }) };
  });
  const reply = await ask({ question: "Summarise", context: "Text", title: "t" }, { url: "chrome-extension://niv/pdf-viewer.html" });
  assert.equal(reply.answer, "From the page.");
  assert.equal(reply.searched, undefined);
  assert.equal(calls, 1);
});

test("Ask falls back to the small model with a shorter document when the main one fails", async () => {
  const urls = [];
  const { ask } = load({ nivCloudflare: { accountId: "acc", token: "tok" } }, async (url, init) => {
    urls.push(url);
    if (urls.length === 1) return { ok: false, status: 500, json: async () => ({ success: false, errors: [{ message: "busy" }] }) };
    assert.ok(JSON.parse(init.body).messages[0].content.length <= 14000);
    return { ok: true, status: 200, json: async () => ({ success: true, result: { response: "Small answer" } }) };
  });
  const reply = await ask({ question: "q", context: "x".repeat(30000), title: "t" }, { url: "chrome-extension://niv/pdf-viewer.html" });
  assert.equal(reply.answer, "Small answer");
  assert.match(urls[1], /glm-4\.7-flash$/);
});

test("with an access code and no key, Ask goes through Niv's shared Worker", async () => {
  script = source.replace(/const ASK_SHARED_URL = "[^"]*";/, 'const ASK_SHARED_URL = "https://niv-ask.example.workers.dev/";');
  try {
    let request;
    const { ask } = load({ nivAskCode: "1234" }, async (url, init) => {
      request = { url, body: JSON.parse(init.body) };
      return { ok: true, status: 200, json: async () => ({ response: "Shared answer" }) };
    });
    const reply = await ask({ question: "q", context: "doc", title: "t" }, { url: "chrome-extension://niv/pdf-viewer.html" });
    assert.equal(reply.answer, "Shared answer");
    assert.equal(request.url, "https://niv-ask.example.workers.dev/");
    assert.equal(request.body.code, "1234");
    assert.equal(request.init, undefined);
    const wrong = load({ nivAskCode: "nope" }, async () => ({ ok: false, status: 401, json: async () => ({}) }));
    assert.match((await wrong.ask({ question: "q" }, { url: "chrome-extension://niv/pdf-viewer.html" })).error, /access code/);
  } finally {
    script = source;
  }
});
