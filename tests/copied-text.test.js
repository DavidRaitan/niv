// The "Read copied text" shortcut (Cmd/Ctrl+Shift+Y) is how Niv reads Chrome's
// own Gemini panel, where extensions cannot inject. It must work with no
// content script at all and on any active tab.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const backgroundScript = fs.readFileSync(require.resolve("../background.js"), "utf8");
const offscreenScript = fs.readFileSync(require.resolve("../offscreen.js"), "utf8");

function eventSlot() {
  return { listener: null, addListener(listener) { this.listener = listener; } };
}

function fixture({ clipboard = "" } = {}) {
  const speaks = [];
  const tabMessages = [];
  const offscreenCreated = [];
  const state = { clipboard, speaking: false, offscreenOpen: false };
  const chrome = {
    runtime: {
      onMessage: eventSlot(),
      onInstalled: eventSlot(),
      onStartup: eventSlot(),
      getURL: value => `chrome-extension://test/${value}`,
      getContexts: async () => (state.offscreenOpen ? [{ contextType: "OFFSCREEN_DOCUMENT" }] : []),
      sendMessage: async message => {
        assert.equal(message.type, "READ_NIV_CLIPBOARD");
        assert.equal(message.target, "offscreen");
        return { text: state.clipboard };
      }
    },
    offscreen: {
      createDocument: async options => {
        offscreenCreated.push(options);
        state.offscreenOpen = true;
      }
    },
    tabs: {
      // No content script anywhere: chrome:// pages, the Web Store, the
      // Gemini panel. Every message to a tab fails.
      sendMessage: async (tabId, message) => {
        tabMessages.push({ tabId, message });
        throw new Error("Could not establish connection. Receiving end does not exist.");
      },
      update: async () => {},
      onRemoved: eventSlot()
    },
    tts: {
      stopCalls: 0,
      stop() { this.stopCalls++; },
      isSpeaking: async () => state.speaking,
      getVoices: async () => [{ voiceName: "Alex", lang: "en-US" }],
      speak(text, options) { speaks.push({ text, options }); state.speaking = true; }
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
  vm.runInContext(backgroundScript, context);
  const press = tab => chrome.commands.onCommand.listener("read-copied-text", tab);
  const finishSpeech = () => {
    state.speaking = false;
    speaks.at(-1).options.onEvent({ type: "end", charIndex: speaks.at(-1).text.length });
  };
  return { chrome, context, state, speaks, tabMessages, offscreenCreated, press, finishSpeech };
}

test("the shortcut reads copied text in the background with no content script", async () => {
  const f = fixture({ clipboard: "Gemini says hello." });
  await f.press(undefined);
  assert.equal(f.offscreenCreated.length, 1);
  assert.deepEqual([...f.offscreenCreated[0].reasons], ["CLIPBOARD", "MATCH_MEDIA"]);
  assert.equal(f.speaks.length, 1);
  assert.equal(f.speaks[0].text, "Gemini says hello.");
  assert.equal(f.tabMessages.length, 0);
});

test("the shortcut still reads when the active tab is a chrome:// page", async () => {
  const f = fixture({ clipboard: "Read me on the extensions page." });
  await f.press({ id: 3, url: "chrome://extensions/" });
  assert.equal(f.speaks.length, 1);
  assert.equal(f.speaks[0].text, "Read me on the extensions page.");
});

test("pressing the shortcut again with the same copied text stops reading", async () => {
  const f = fixture({ clipboard: "A long Gemini answer." });
  await f.press();
  const stopsBefore = f.chrome.tts.stopCalls;
  await f.press();
  assert.equal(f.speaks.length, 1);
  assert.equal(f.chrome.tts.stopCalls, stopsBefore + 1);
  // A third press starts it again.
  f.state.speaking = false;
  await f.press();
  assert.equal(f.speaks.length, 2);
});

test("copying a new answer while reading switches to the new answer", async () => {
  const f = fixture({ clipboard: "First answer." });
  await f.press();
  f.state.clipboard = "Second answer.";
  await f.press();
  assert.equal(f.speaks.length, 2);
  assert.equal(f.speaks[1].text, "Second answer.");
  assert.equal(f.speaks[1].options.enqueue, false);
});

test("after the reading ends, the same copied text can be read again", async () => {
  const f = fixture({ clipboard: "Short answer." });
  await f.press();
  f.finishSpeech();
  await f.press();
  assert.equal(f.speaks.length, 2);
});

test("an interrupted old utterance does not cancel the toggle for the new one", async () => {
  const f = fixture({ clipboard: "First answer." });
  await f.press();
  const first = f.speaks[0];
  f.state.clipboard = "Second answer.";
  await f.press();
  first.options.onEvent({ type: "interrupted" });
  const stopsBefore = f.chrome.tts.stopCalls;
  await f.press();
  assert.equal(f.speaks.length, 2, "the second press on the same text stops instead of restarting");
  assert.equal(f.chrome.tts.stopCalls, stopsBefore + 1);
});

test("an empty clipboard does nothing", async () => {
  const f = fixture({ clipboard: "   " });
  await f.press();
  assert.equal(f.speaks.length, 0);
});

test("Gemini Markdown copies are read as words, with stops between blocks", () => {
  const f = fixture();
  const copied = [
    "## Summary",
    "",
    "Here is **the answer**, see [the docs](https://example.com/docs).",
    "",
    "* First point",
    "* Second point",
    "1. Step one",
    "",
    "| Name | Value |",
    "|---|---|",
    "| a | 1 |",
    "",
    "---",
    "```js",
    "const x = 1;",
    "```",
    "A paragraph wrapped",
    "across two lines"
  ].join("\n");
  assert.equal(f.context.cleanCopiedText(copied),
    "Summary. Here is **the answer**, see the docs. First point. Second point. Step one. " +
    "| Name | Value |. | a | 1 |. const x = 1; A paragraph wrapped across two lines.");
});

test("plain copied text is only whitespace-normalized", () => {
  const f = fixture();
  assert.equal(f.context.cleanCopiedText("שלום עולם.\r\nHello  world"), "שלום עולם. Hello world.");
});

test("text copied from a PDF: a word hyphenated at a line end is joined back", () => {
  const f = fixture();
  assert.equal(f.context.cleanCopiedText("The covenant was effec-\ntive for all of them,\nnot only the first."),
    "The covenant was effective for all of them, not only the first.");
});

function offscreenFixture({ pasteWorks = true, pasteText = "", readText }) {
  const onMessage = eventSlot();
  const appended = [];
  const document = {
    body: { appendChild(node) { appended.push(node); } },
    createElement(tag) {
      assert.equal(tag, "textarea");
      return { value: "", focus() {}, remove() { this.removed = true; } };
    },
    execCommand(command) {
      assert.equal(command, "paste");
      if (!pasteWorks) return false;
      appended.at(-1).value = pasteText;
      return true;
    }
  };
  const context = vm.createContext({
    chrome: { runtime: { onMessage } },
    document,
    navigator: { clipboard: { readText } }
  });
  vm.runInContext(offscreenScript, context);
  const ask = () => new Promise(resolve => {
    const keepAlive = onMessage.listener({ type: "READ_NIV_CLIPBOARD", target: "offscreen" }, {}, resolve);
    assert.equal(keepAlive, true);
  });
  return { ask, appended };
}

test("offscreen reads the clipboard by pasting, which works without focus", async () => {
  const f = offscreenFixture({
    pasteText: "Copied from Gemini",
    readText: async () => { throw new Error("NotAllowedError: Document is not focused."); }
  });
  assert.equal((await f.ask()).text, "Copied from Gemini");
  assert.equal(f.appended[0].removed, true);
});

test("offscreen falls back to navigator.clipboard when paste gives nothing", async () => {
  const f = offscreenFixture({ pasteWorks: false, readText: async () => "From the async API" });
  assert.equal((await f.ask()).text, "From the async API");
});

test("offscreen answers with empty text when the clipboard cannot be read", async () => {
  const f = offscreenFixture({
    pasteWorks: false,
    readText: async () => { throw new Error("Document is not focused."); }
  });
  assert.equal((await f.ask()).text, "");
});

test("other messages are left for other listeners", () => {
  const onMessage = eventSlot();
  vm.runInContext(offscreenScript, vm.createContext({ chrome: { runtime: { onMessage } } }));
  assert.equal(onMessage.listener({ type: "SPEAK_PAGE_TTS" }, {}, () => {}), undefined);
});
