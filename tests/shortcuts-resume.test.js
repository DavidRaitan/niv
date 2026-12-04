const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const player = fs.readFileSync(path.join(root, "tts-player.js"), "utf8");
const backgroundScript = fs.readFileSync(path.join(root, "background.js"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));

function declaration(name) {
  const start = player.search(new RegExp(`  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return player.slice(start, player.indexOf("\n  }", start) + 4);
}

function skipper(text, currentOffset) {
  const restarts = [];
  const context = vm.createContext({
    Intl, restarts,
    followController: { getCurrentOffset: () => currentOffset, resumeFollow() {} },
    restartFromPlaybackOffset: offset => restarts.push(offset)
  });
  vm.runInContext(`let isPlaying = true, playbackSourceText = ${JSON.stringify(text)}, playbackSourceStart = 0;
    ${declaration("getSentenceRange")}
    ${declaration("skipSentence")}`, context);
  return { skip: direction => vm.runInContext(`skipSentence(${direction})`, context), restarts };
}

const TEXT = "First sentence here. Second one is a bit longer. Third and last.";

test("next sentence jumps to the start of the following sentence, and stops at the last", () => {
  const a = skipper(TEXT, 3);
  a.skip(1);
  assert.deepEqual([...a.restarts], [TEXT.indexOf("Second")]);
  const b = skipper(TEXT, TEXT.indexOf("last"));
  b.skip(1);
  assert.deepEqual([...b.restarts], []);
});

test("previous restarts this sentence, or goes back one when it just started", () => {
  const midway = skipper(TEXT, TEXT.indexOf("bit"));
  midway.skip(-1);
  assert.deepEqual([...midway.restarts], [TEXT.indexOf("Second")]);
  const justStarted = skipper(TEXT, TEXT.indexOf("Second") + 2);
  justStarted.skip(-1);
  assert.deepEqual([...justStarted.restarts], [0]);
});

test("Niv's reader resumes at the start of the saved sentence, but not near either end", async () => {
  const body = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} of the document.`).join(" ");
  const run = async offset => {
    const context = vm.createContext({ Intl, statuses: [] });
    vm.runInContext(`const RESUME_STORE = "ttsResumeSpots", RESUME_MARGIN = 200;
      const storage = { get: async () => ({ doc: { offset: ${offset}, savedAt: 1 } }) };
      function readerDocumentKey() { return "doc"; }
      function showReaderStatus(m) { statuses.push(m); }
      function normalizeWhitespace(t) { return t.replace(/\\s+/g, " ").trim(); }
      ${declaration("getSentenceRange")}
      ${declaration("resumeStartFor")}`, context);
    return vm.runInContext(`resumeStartFor({ text: ${JSON.stringify(body)}, root: {} })`, context);
  };
  const middle = body.indexOf("number 20") + 3;
  const resumed = await run(middle);
  assert.equal(resumed.start, body.indexOf("Sentence number 20"));
  assert.ok(resumed.text.startsWith("Sentence number 20"));
  assert.equal(await run(50), null);
  assert.equal(await run(body.length - 20), null);
});

function eventSlot() {
  return { listener: null, addListener(listener) { this.listener = listener; } };
}

async function background(enabled) {
  const badges = [];
  const sent = [];
  const chrome = {
    runtime: { onMessage: eventSlot(), onInstalled: eventSlot(), onStartup: eventSlot(), getURL: v => `chrome-extension://niv/${v}` },
    tabs: {
      sendMessage: async (tabId, message, options) => sent.push({ tabId, message, frameId: options?.frameId }),
      query: async () => [{ id: 7 }], onRemoved: eventSlot(), onUpdated: eventSlot()
    },
    webRequest: { onHeadersReceived: eventSlot() },
    tts: { stop() {}, getVoices: async () => [], speak() {} },
    storage: { local: { get: async () => ({ ttsEnabled: enabled }), set: async () => {} }, onChanged: eventSlot() },
    contextMenus: { removeAll(cb) { cb(); }, create() {}, update() {}, onClicked: eventSlot() },
    commands: { onCommand: eventSlot() },
    action: {
      onClicked: eventSlot(),
      setBadgeText: async value => badges.push(value.text),
      setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {}, setTitle: async () => {}
    }
  };
  const context = vm.createContext({ chrome, URL, URLSearchParams, AbortSignal, TextDecoder, console, importScripts() {} });
  context.globalThis = context;
  vm.runInContext(backgroundScript, context);
  await new Promise(resolve => setImmediate(resolve));
  return { chrome, badges, sent };
}

test("the toolbar icon shows ON while Niv is switched on", async () => {
  const on = await background(true);
  assert.deepEqual(on.badges, ["ON"]);
  on.chrome.storage.onChanged.listener({ ttsEnabled: { newValue: false } }, "local");
  assert.deepEqual(on.badges, ["ON", ""]);
  const off = await background(false);
  assert.deepEqual(off.badges, [""]);
});

test("play/pause goes to the page in front; sentence skips need something playing", async () => {
  const bg = await background(true);
  bg.chrome.commands.onCommand.listener("next-sentence");
  bg.chrome.commands.onCommand.listener("play-pause");
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(JSON.parse(JSON.stringify(bg.sent)), [{ tabId: 7, message: { type: "NIV_SHORTCUT", action: "toggle" }, frameId: 0 }]);
});

test("new shortcuts ship without default keys; old popup files are gone; version 1.1", () => {
  for (const name of ["play-pause", "previous-sentence", "next-sentence"]) {
    assert.ok(manifest.commands[name], name);
    assert.equal(manifest.commands[name].suggested_key, undefined);
  }
  assert.equal(manifest.version, "1.1");
  for (const file of ["popup.html", "popup.js", "content.js"]) assert.equal(fs.existsSync(path.join(root, file)), false, file);
});
