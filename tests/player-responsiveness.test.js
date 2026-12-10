const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../tts-player.js"), "utf8");

function declaration(name) {
  const start = source.search(new RegExp(`  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0);
  return source.slice(start, source.indexOf("\n  }", start) + 4);
}

test("Pause during page preparation prevents delayed playback from starting", async () => {
  let resolvePage;
  const page = new Promise(resolve => { resolvePage = resolve; });
  let starts = 0, stops = 0;
  const context = vm.createContext({
    playBtn: {}, startFocusedEmbeddedGoogleDoc: async () => false,
    isGoogleDocs: false, isPdfSourcePage: false,
    getSelectionDetails: () => ({ text: "" }), lastSelectedText: "",
    lastSelectionStart: 0, lastSelectionRoot: {}, readPageText: () => page,
    startPlayback: async () => { starts++; }, stopRemotePlayback: async () => { stops++; }
  });
  vm.runInContext(`let isStarting = false, isPlaying = false, remotePlaybackActive = false, startToken = 0;
    function stopPlayback() { isStarting = false; isPlaying = false; startToken++; }
    ${declaration("handlePlayClick")}`, context);
  const first = vm.runInContext("handlePlayClick()", context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.playBtn.textContent, "…");
  await vm.runInContext("handlePlayClick()", context);
  resolvePage({ text: "A delayed response.", root: {} });
  await first;
  assert.equal(starts, 0);
  assert.equal(stops, 1);
});

test("an expired extension connection rejects promptly", async () => {
  const context = vm.createContext({ setTimeout, clearTimeout, Promise,
    chrome: { runtime: { sendMessage() { throw new Error("Extension context invalidated."); } } }
  });
  vm.runInContext(declaration("sendPlayerMessage"), context);
  await assert.rejects(vm.runInContext('sendPlayerMessage({ type: "CLAIM_PAGE_TTS" })', context),
    /context invalidated/);
});

test("an engine that never replies times out instead of freezing the player", async () => {
  const context = vm.createContext({ setTimeout, clearTimeout, Promise,
    chrome: { runtime: { sendMessage: () => new Promise(() => {}) } }
  });
  vm.runInContext(declaration("sendPlayerMessage"), context);
  await assert.rejects(vm.runInContext('sendPlayerMessage({ type: "CLAIM_PAGE_TTS" }, 5)', context),
    /did not respond/);
});

test("speed reads without trailing zeros (1×, 1.25×, 1.7×)", () => {
  const context = vm.createContext({});
  vm.runInContext(declaration("formatSpeed"), context);
  assert.deepEqual(["1", "1.25", "1.7", "0.25", "5"],
    [1, 1.25, 1.7, 0.25, 5].map(value => vm.runInContext(`formatSpeed(${value})`, context)));
  assert.equal(vm.runInContext("formatSpeed(1.7000000001)", context), "1.7");
});

test("player speed and voice are real buttons with spoken names and a focus ring", () => {
  assert.match(source, /const speedLabel = document\.createElement\("button"\)/);
  assert.match(source, /const voiceLabel = document\.createElement\("button"\)/);
  assert.match(source, /playBtn\.setAttribute\("aria-label", "Play"\)/);
  assert.match(source, /#niv-tts-speed-label:focus-visible/);
});

test("read-from-here ▶: Graphite + Subtle keeps the original faded look; Strength and Color change it", () => {
  const context = vm.createContext({});
  vm.runInContext(declaration("hoverLookCss"), context);
  assert.equal(vm.runInContext(`hoverLookCss("subtle", "70, 70, 70")`, context), "");
  assert.equal(vm.runInContext(`hoverLookCss("nope")`, context), "");
  const css = vm.runInContext(`hoverLookCss("strong", "107, 63, 160")`, context);
  assert.match(css, /rgba\(107, 63, 160, 0\.88\)/);
  assert.match(css, /\.niv-ai-paragraph-button > span/);
  // The ▶ follows Settings → Color (accent.js); there is no separate ▶ color any more.
  const accent = require("../accent.js");
  assert.equal(accent.look("graphite").hoverRgb, "70, 70, 70");
  assert.equal(accent.look("plum").hoverRgb, "107, 63, 160");
  // One Strength setting drives the ▶ and the highlight; Graphite is the default color.
  assert.match(source, /const strength = await storage\.get\("nivHoverStrength", "subtle"\)/);
  assert.match(source, /storage\.get\("nivAccent", window\.NivAccent\?\.DEFAULT_ID \|\| "graphite"\)/);
  assert.match(source, /playerCss\(accent, strength\)/);
  assert.match(source, /hoverLookCss\(strength, accentLook\.hoverRgb\)/);
  assert.doesNotMatch(source, /nivHoverColor/);
  assert.doesNotMatch(fs.readFileSync(require.resolve("../options.js"), "utf8"), /nivHoverColor|HOVER_COLORS/);
});
