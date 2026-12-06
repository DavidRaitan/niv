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
  const context = vm.createContext({ chrome, URL, URLSearchParams, AbortSignal, TextDecoder, console, setInterval, clearInterval, importScripts() {}, NivAskPassages: require("../ask-passages.js"), fetch: fetchImpl });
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

const reader = { url: "chrome-extension://niv/file-viewer.html" };
const json = body => ({ ok: true, status: 200, json: async () => body });

test("Ask with an OpenAI key sends Niv's messages to OpenAI only, with GPT-6 Luna and no reasoning", async () => {
  const calls = [];
  const { ask } = load({ nivAskProvider: "openai", nivAskKeys: { openai: "sk-test" }, nivCloudflare: { accountId: "a", token: "t" } },
    async (url, init) => { calls.push({ url, init }); return json({ choices: [{ message: { content: " Pigeons. " } }] }); });
  const reply = await ask({ question: "Who carries packets?", context: "Avian carriers carry IP.", title: "rfc",
    history: [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello" }] }, reader);
  assert.equal(reply.answer, "Pigeons.");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.openai.com/v1/chat/completions");
  assert.equal(calls[0].init.headers.Authorization, "Bearer sk-test");
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.model, "gpt-6-luna");
  assert.equal(body.reasoning_effort, "none");
  assert.equal(body.max_completion_tokens, 1500);
  assert.deepEqual(body.messages.map(m => m.role), ["system", "user", "assistant", "user"]);
  assert.match(body.messages[0].content, /Avian carriers carry IP/);
});

test("Ask with a Claude key uses the Messages API: system field, browser header, text blocks only", async () => {
  let request;
  const { ask } = load({ nivAskProvider: "anthropic", nivAskKeys: { anthropic: "sk-ant-test" } }, async (url, init) => {
    request = { url, init };
    return json({ stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: "Pigeons." }] });
  });
  const reply = await ask({ question: "Who?", context: "Avian carriers carry IP.", title: "rfc",
    history: [{ role: "assistant", content: "Earlier answer" }, { role: "user", content: "Hi" }, { role: "assistant", content: "Hello" }] }, reader);
  assert.equal(reply.answer, "Pigeons.");
  assert.equal(request.url, "https://api.anthropic.com/v1/messages");
  assert.equal(request.init.headers["x-api-key"], "sk-ant-test");
  assert.equal(request.init.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.ok(request.init.headers["anthropic-version"]);
  assert.equal(request.init.headers.Authorization, undefined);
  const body = JSON.parse(request.init.body);
  assert.equal(body.model, "claude-sonnet-5-5");
  assert.match(body.system, /Avian carriers carry IP/);
  // No system role inside messages, and the conversation starts with the reader.
  assert.deepEqual(body.messages.map(m => m.role), ["user", "assistant", "user"]);
});

test("a Claude refusal is a plain error, not an empty answer", async () => {
  const { ask } = load({ nivAskProvider: "anthropic", nivAskKeys: { anthropic: "k" } },
    async () => json({ stop_reason: "refusal", content: [] }));
  const reply = await ask({ question: "q", context: "doc" }, reader);
  assert.match(reply.error, /declined/);
});

test("OpenRouter uses the model the reader chose, or GPT-6 Luna, and keeps the SEARCH flow and footnotes", async () => {
  const calls = [];
  let turn = 0;
  const { ask } = load({ nivAskProvider: "openrouter", nivAskKeys: { openrouter: "or-key" }, nivOpenRouterModel: "" }, async (url, init) => {
    calls.push({ url, init });
    if (url.startsWith("https://html.duckduckgo.com/")) {
      return { ok: true, status: 200, text: async () => '<a class="result__a" href="https://example.com/q">QoS</a><a class="result__snippet">Quality of service</a>' };
    }
    turn += 1;
    return json({ choices: [{ message: { content: turn === 1 ? "SEARCH: what is QoS" : "It means quality of service [1]." } }] });
  });
  const reply = await ask({ question: "What is QoS?", context: "QoS matters." }, reader);
  assert.equal(reply.answer, "It means quality of service [1].");
  assert.equal(reply.sources[0].url, "https://example.com/q");
  const ai = calls.filter(c => c.url === "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(ai.length, 2);
  assert.equal(ai[0].init.headers.Authorization, "Bearer or-key");
  assert.equal(JSON.parse(ai[0].init.body).model, "openai/gpt-6-luna");
  assert.match(JSON.parse(ai[1].init.body).messages[0].content, /\[1\] QoS \(https:\/\/example\.com\/q\)/);

  const chosen = load({ nivAskProvider: "openrouter", nivAskKeys: { openrouter: "k" }, nivOpenRouterModel: " anthropic/claude-sonnet-5.5 " },
    async (url, init) => { chosen.body = JSON.parse(init.body); return json({ choices: [{ message: { content: "ok" } }] }); });
  await chosen.ask({ question: "q", context: "doc" }, reader);
  assert.equal(chosen.body.model, "anthropic/claude-sonnet-5.5");
});

test("a refused key says which provider refused it; a provider with no key falls back to Cloudflare", async () => {
  const refused = load({ nivAskProvider: "openai", nivAskKeys: { openai: "bad" } },
    async () => ({ ok: false, status: 401, json: async () => ({ error: { message: "Incorrect API key" } }) }));
  assert.match((await refused.ask({ question: "q", context: "d" }, reader)).error, /OpenAI refused the key/);

  let url;
  const fallback = load({ nivAskProvider: "anthropic", nivAskKeys: { anthropic: "  " }, nivCloudflare: { accountId: "acc", token: "tok" } },
    async u => { url = u; return json({ success: true, result: { response: "ok" } }); });
  assert.equal((await fallback.ask({ question: "q", context: "d" }, reader)).answer, "ok");
  assert.match(url, /api\.cloudflare\.com/);
});

test("Workers AI gets room to answer with thinking off, and an empty answer falls back to the other model", async () => {
  const bodies = [];
  const { ask } = load({ nivCloudflare: { accountId: "acc", token: "tok" } }, async (url, init) => {
    bodies.push({ url, body: JSON.parse(init.body) });
    // Gemma spent everything on thinking: content empty, finish "length" (seen live on 2026-12-06).
    if (bodies.length === 1) return json({ success: true, result: { choices: [{ message: { content: null, reasoning_content: "..." }, finish_reason: "length" }] } });
    return json({ success: true, result: { choices: [{ message: { content: "From GLM." }, finish_reason: "stop" }] } });
  });
  const reply = await ask({ question: "q", context: "doc" }, reader);
  assert.equal(reply.answer, "From GLM.");
  assert.deepEqual(JSON.parse(JSON.stringify(bodies[0].body.chat_template_kwargs)), { enable_thinking: false });
  assert.ok(bodies[0].body.max_tokens >= 1200);
  assert.match(bodies[1].url, /glm-4\.7-flash$/);
});

test("an answer cut at the token limit is continued once and joined", async () => {
  const bodies = [];
  const { ask } = load({ nivAskProvider: "openai", nivAskKeys: { openai: "sk-test" } }, async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return bodies.length === 1
      ? json({ choices: [{ message: { content: "The first part of a long answer" }, finish_reason: "length" }] })
      : json({ choices: [{ message: { content: "and the rest of it." }, finish_reason: "stop" }] });
  });
  const reply = await ask({ question: "q", context: "doc" }, reader);
  assert.equal(reply.answer, "The first part of a long answer and the rest of it.");
  const last = bodies[1].messages.slice(-2);
  assert.deepEqual(last.map(m => m.role), ["assistant", "user"]);
  assert.equal(last[0].content, "The first part of a long answer");
  assert.match(last[1].content, /Continue exactly where you stopped/);
});

test("the shared Worker's spaces-then-JSON body is read, and errors in the body are plain messages", async () => {
  script = source.replace(/const ASK_SHARED_URL = "[^"]*";/, 'const ASK_SHARED_URL = "https://niv-ask.example.workers.dev/";');
  try {
    const worker = body => async () => ({ ok: true, status: 200, json: async () => JSON.parse(body) });
    const good = load({ nivAskCode: "c" }, worker('     {"response":"**Yes.** It is in chapter 2.\\n- one\\n- two","truncated":false}'));
    assert.equal((await good.ask({ question: "q", context: "doc" }, reader)).answer, "Yes. It is in chapter 2.\n• one\n• two");
    const limit = load({ nivAskCode: "c" }, worker('   {"error":"daily limit","status":429}'));
    assert.match((await limit.ask({ question: "q", context: "doc" }, reader)).error, /today's limit/);
    const failed = load({ nivAskCode: "c" }, worker('  {"error":"model busy","status":502}'));
    assert.match((await failed.ask({ question: "q", context: "doc" }, reader)).error, /Ask could not answer \(model busy\)/);
    const empty = load({ nivAskCode: "c" }, worker(' {"response":""}'));
    assert.match((await empty.ask({ question: "q", context: "doc" }, reader)).error, /empty answer/);
  } finally {
    script = source;
  }
});

test("the system prompt keeps answers grounded in the document, short and plain", async () => {
  let system;
  const { ask } = load({ nivAskProvider: "openai", nivAskKeys: { openai: "k" } },
    async (url, init) => { system = JSON.parse(init.body).messages[0].content; return json({ choices: [{ message: { content: "ok" } }] }); });
  await ask({ question: "q", context: "doc" }, reader);
  assert.match(system, /Answer from the document/);
  assert.match(system, /does not answer it, say so/);
  assert.match(system, /no Markdown/);
  assert.match(system, /language of the question/);
});

test("Settings keep provider keys in local storage only, and show only the chosen provider's fields", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "options.html"), "utf8");
  const options = fs.readFileSync(path.join(__dirname, "..", "options.js"), "utf8");
  assert.match(html, /<details class="more">\s*<summary[^>]*><span class="name">Use your own API key<\/span>/);
  for (const provider of ["cloudflare", "openai", "anthropic", "openrouter"]) assert.match(html, new RegExp(`<option value="${provider}"`));
  assert.match(html, /id="ask-key" type="password"/);
  assert.doesNotMatch(options, /storage\.sync/);
  assert.match(options, /row\.hidden = !row\.dataset\.for\.split\(" "\)\.includes\(provider\)/);
});
