const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const script = fs.readFileSync(require.resolve("../background.js"), "utf8");

function eventSlot() {
  return { listener: null, addListener(listener) { this.listener = listener; } };
}

function fixture() {
  const sent = [];
  const speaks = [];
  const runtimeMessages = eventSlot();
  const removed = eventSlot();
  const chrome = {
    runtime: {
      onMessage: runtimeMessages,
      onInstalled: eventSlot(),
      onStartup: eventSlot(),
      getURL: value => `chrome-extension://test/${value}`
    },
    tabs: {
      sendMessage: async (tabId, message, options) => sent.push({ tabId, message, options }),
      update: async () => {},
      onRemoved: removed
    },
    tts: {
      stopCalls: 0,
      stop() { this.stopCalls++; },
      getVoices: async () => [{ voiceName: "Alex", lang: "en-US" }],
      speak(text, options) { speaks.push({ text, options }); }
    },
    storage: { local: { get: async () => ({ ttsSpeed: 1, ttsVoice: 0, ttsVoiceMode: "auto" }), set: async () => {} } },
    contextMenus: { removeAll() {}, create() {}, onClicked: eventSlot() },
    commands: { onCommand: eventSlot() },
    action: { onClicked: eventSlot() },
    mimeHandler: {}
  };
  const context = vm.createContext({
    chrome,
    importScripts() {},
    NivLanguage: {
      segmentText: () => [{ language: "en-US" }],
      buildAdaptiveChunks: text => [{ text, language: "en-US" }]
    },
    URL,
    URLSearchParams,
    AbortSignal,
    console
  });
  vm.runInContext(script, context);

  function dispatch(message, sender) {
    return new Promise(resolve => {
      const keepAlive = runtimeMessages.listener(message, sender, resolve);
      if (keepAlive !== true) resolve(undefined);
    });
  }
  const tick = () => new Promise(resolve => setImmediate(resolve));
  return { chrome, sent, speaks, dispatch, tick };
}

test("page TTS survives tab switching and ignores superseded engine events", async () => {
  const f = fixture();
  const sender = { tab: { id: 7 }, frameId: 0, documentId: "doc-a" };
  assert.equal((await f.dispatch({ type: "CLAIM_PAGE_TTS", instanceId: "owner-a" }, sender)).claimed, true);

  assert.equal((await f.dispatch({
    type: "SPEAK_PAGE_TTS",
    instanceId: "owner-a",
    requestId: "sentence-1",
    text: "First sentence.",
    language: "en-US"
  }, sender)).accepted, true);
  const first = f.speaks[0];

  assert.equal((await f.dispatch({
    type: "SPEAK_PAGE_TTS",
    instanceId: "owner-a",
    requestId: "sentence-2",
    text: "Second sentence.",
    language: "en-US"
  }, sender)).accepted, true);
  first.options.onEvent({ type: "end", charIndex: 15 });
  f.speaks[1].options.onEvent({ type: "word", charIndex: 0, length: 6 });
  await f.tick();

  const events = f.sent.filter(item => item.message.type === "PAGE_TTS_EVENT");
  assert.equal(events.length, 1);
  assert.equal(events[0].message.requestId, "sentence-2");
  assert.equal(events[0].message.eventType, "word");
});

test("a new playback owner stops the previous tab instead of overlapping it", async () => {
  const f = fixture();
  await f.dispatch({ type: "CLAIM_PAGE_TTS", instanceId: "owner-a" },
    { tab: { id: 7 }, frameId: 0, documentId: "doc-a" });
  await f.dispatch({ type: "CLAIM_PAGE_TTS", instanceId: "owner-b" },
    { tab: { id: 8 }, frameId: 0, documentId: "doc-b" });

  const stop = f.sent.find(item => item.tabId === 7 && item.message.type === "STOP_PLAYBACK");
  assert.ok(stop);
  assert.equal(stop.message.exceptInstanceId, "owner-b");
});

test("voice lookup failures return a response instead of leaving Play waiting", async () => {
  const f = fixture();
  const sender = { tab: { id: 7 }, frameId: 0, documentId: "doc-a" };
  await f.dispatch({ type: "CLAIM_PAGE_TTS", instanceId: "owner-a" }, sender);
  f.chrome.tts.getVoices = async () => { throw new Error("Voices unavailable"); };
  const response = await f.dispatch({ type: "SPEAK_PAGE_TTS", instanceId: "owner-a",
    requestId: "speech-1", text: "Read this." }, sender);
  assert.equal(response.accepted, false);
  assert.equal(response.error, "Voices unavailable");
});

test("a stale embedded Doc does not swallow the main player click", async () => {
  const f = fixture();
  const documentUrl = "https://docs.google.com/document/d/doc-a/edit";
  await f.dispatch({ type: "REGISTER_EMBEDDED_DOCS_FRAME" },
    { tab: { id: 7 }, frameId: 12, documentId: "old-doc", url: documentUrl });
  let sends = 0;
  f.chrome.tabs.sendMessage = async () => { sends++; throw new Error("No receiving end"); };
  const sender = { tab: { id: 7 }, frameId: 0 };
  assert.equal((await f.dispatch({ type: "START_EMBEDDED_DOCS_PLAYBACK", documentUrl }, sender)).accepted, false);
  assert.equal((await f.dispatch({ type: "START_EMBEDDED_DOCS_PLAYBACK", documentUrl }, sender)).accepted, false);
  assert.equal(sends, 1);
});

test("Pause cancels embedded Doc preparation before any audio claim exists", async () => {
  const f = fixture();
  await f.dispatch({ type: "REGISTER_EMBEDDED_DOCS_FRAME" },
    { tab: { id: 7 }, frameId: 12, documentId: "doc-a",
      url: "https://docs.google.com/document/d/doc-a/edit" });
  await f.dispatch({ type: "STOP_PAGE_TTS" }, { tab: { id: 7 }, frameId: 0 });
  assert.ok(f.sent.some(item => item.options.frameId === 12 && item.message.type === "STOP_PLAYBACK"));
});
