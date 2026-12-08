const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../tts-player.js"), "utf8");
const background = fs.readFileSync(require.resolve("../background.js"), "utf8");

function declaration(name) {
  const start = source.search(new RegExp(`  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n  }", start) + 4);
}

// A chat page with answers whose text and streaming state the test controls.
function page({ site = "chatgpt", existing = [] } = {}) {
  const roots = existing.map(props => ({ isConnected: true, ...props }));
  const started = [];
  const context = vm.createContext({
    roots, started,
    isGemini: site === "gemini", isGoogleAiMode: false,
    isClaude: site === "claude", isChatGPT: site === "chatgpt",
    enabled: true, isPlaying: false, isStarting: false, remotePlaybackActive: false,
    siteAdapter: { responseRoots: () => roots.filter(root => root.isConnected) },
    readRootText: root => root.text,
    answerSite: site,
    answerStream: {
      signal: root => root.streaming ? "on" : "off",
      readyEnd: text => { let end = 0; for (const m of text.matchAll(/[.!?](?=\s)/g)) end = m.index + 1; return end; }
    },
    startPlayback: async (text, from, root, follow) => { started.push({ text, root, follow }); }
  });
  const constants = source.match(/  const AUTO_READ_GROW_MS[\s\S]*?const autoReadCandidates = new Map\(\);\n/)[0];
  vm.runInContext(constants + declaration("autoReadScan") +
    "autoReadOn = true; autoReadSeen = new WeakSet(siteAdapter.responseRoots());", context);
  const add = props => { const root = { isConnected: true, ...props }; roots.push(root); return root; };
  const scan = now => vm.runInContext(`autoReadScan(${now})`, context);
  return { context, add, scan, started };
}

test("a new streaming answer is read once its first sentence is complete", () => {
  const p = page();
  p.add({ text: "An old answer that was already here when the page opened.", streaming: false });
  p.scan(0);
  const answer = p.add({ text: "", streaming: true });
  p.scan(100);
  assert.equal(p.started.length, 0);
  answer.text = "Hello there";
  p.scan(600);
  assert.equal(p.started.length, 0, "waits for a complete sentence");
  answer.text = "Hello there. More is coming";
  p.scan(1100);
  assert.equal(p.started.length, 1);
  assert.equal(p.started[0].root, answer);
  assert.equal(p.started[0].follow, true, "keeps following the answer as it is written");
  p.scan(1600);
  assert.equal(p.started.length, 1, "each answer is read once");
});

test("answers already on the page, or an older chat loading whole, are never read", () => {
  const p = page({ existing: [{ text: "Yes.", streaming: false }] });
  p.scan(0);
  p.add({ text: "Sure.", streaming: false });
  p.add({ text: "An older chat answer that loaded in one piece. Nothing streams here.", streaming: false });
  for (let now = 100; now < 6000; now += 500) p.scan(now);
  assert.equal(p.started.length, 0);
});

test("auto-read never interrupts what is already playing", () => {
  const p = page();
  p.scan(0);
  p.context.isPlaying = true;
  const answer = p.add({ text: "", streaming: true });
  p.scan(100);
  answer.text = "First sentence. Second";
  p.scan(600);
  assert.equal(p.started.length, 0);
});

test("Gemini answers are read once the text stops changing, then followed", () => {
  const p = page({ site: "gemini" });
  p.scan(0);
  const answer = p.add({ text: "" });
  p.scan(100);
  answer.text = "Gemini is writing";
  p.scan(600);
  answer.text = "Gemini is writing a full answer.";
  p.scan(1100);
  assert.equal(p.started.length, 0, "still changing");
  p.scan(2400);
  assert.equal(p.started.length, 1);
  assert.equal(p.started[0].follow, true, "and keeps reading if Gemini writes more");
});

test("the icon menu has an off-by-default auto-read checkbox and settings wins in Auto", () => {
  assert.match(background, /title: "Read new AI answers aloud",\s*type: "checkbox",\s*checked: false,\s*contexts: \["action"\]/);
  assert.match(background, /ttsAutoRead: !!info\.checked/);
  assert.match(background, /settings\.ttsPreferredVoices\?\.\[languagePrefix\]/);
  const manifest = JSON.parse(fs.readFileSync(require.resolve("../manifest.json"), "utf8"));
  assert.equal(manifest.options_ui.page, "options.html");
  // David: settings open as a normal tab, not the small box inside chrome://extensions.
  assert.equal(manifest.options_ui.open_in_tab, true);
});
