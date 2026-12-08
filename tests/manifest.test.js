const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));

test("loads shared utilities and Docs adapter before the player", () => {
  assert.deepEqual(manifest.content_scripts[0].js,
    ["language-utils.js", "reading-geometry.js", "follow-controller.js", "docs-reader.js", "sites/google-ai.js", "sites/chat-sites.js", "sites/answer-stream.js", "accent.js", "tts-player.js"]);
  const bridge = manifest.content_scripts.find(script => script.js.includes("docs-canvas.js"));
  assert.deepEqual(bridge.matches, ["https://docs.google.com/document/*"]);
  assert.equal(bridge.world, "MAIN");
  assert.equal(bridge.all_frames, true);
  assert.equal(bridge.run_at, "document_start");
});

test("declares clipboard shortcut and offscreen support", () => {
  assert.ok(manifest.permissions.includes("offscreen"));
  assert.ok(manifest.permissions.includes("alarms"), "dev-reload.js checks files every 30 seconds");
  assert.equal(manifest.commands["read-copied-text"].suggested_key.default, "Ctrl+Shift+Y");
  assert.equal(manifest.commands["read-copied-text"].suggested_key.mac, "Command+Shift+Y");
  assert.ok(fs.existsSync(path.join(root, "offscreen.html")));
  assert.ok(fs.existsSync(path.join(root, "offscreen.js")));
});

test("asks only for the permissions Niv uses", () => {
  // activeTab adds nothing: host_permissions already cover every page, and
  // Niv calls no chrome.scripting API.
  assert.ok(manifest.host_permissions.includes("<all_urls>"));
  assert.ok(!manifest.permissions.includes("activeTab"));
  assert.ok(!manifest.permissions.includes("scripting"));
  // clipboardWrite stays: reading a Google Docs selection copies it inside
  // Docs (execCommand("copy")) and puts the user's clipboard back, also from
  // a keyboard shortcut, where the page has no user gesture.
  const player = fs.readFileSync(path.join(root, "tts-player.js"), "utf8");
  assert.match(player, /doc\.execCommand\("copy"\)/);
  assert.match(player, /navigator\.clipboard\.write\(previous\)/);
  assert.ok(manifest.permissions.includes("clipboardWrite"));
  // The Edge voice rule stays in every build (decisions.md, 2026-12-07).
  assert.ok(manifest.permissions.includes("declarativeNetRequestWithHostAccess"));
  assert.equal(manifest.declarative_net_request.rule_resources[0].path, "edge-voice-rules.json");
  // Nothing for Chrome under node_modules (dev tools only).
  assert.doesNotMatch(JSON.stringify(manifest), /node_modules/);
});

test("keeps the page controls icon-only and does not add a Docs button row", () => {
  const player = fs.readFileSync(path.join(root, "tts-player.js"), "utf8");
  assert.doesNotMatch(player, /niv-docs-actions/);
  assert.doesNotMatch(player, /▶ Here/);
  assert.match(player, /hoverGlyph\.textContent = "▶"/);
  assert.match(player, /width: 42px !important/);
  assert.match(player, /width: 26px !important/);
  assert.match(player, /function refreshHoverAtPoint\(x, y, eventTarget = null\)/);
  assert.match(player, /document\.elementFromPoint\(x, y\)/);
  assert.match(player, /\[role='paragraph'\]/);
  assert.match(player, /text\.length < 2/);
  assert.match(player, /requestAnimationFrame\(\(\) => refreshHoverAtPoint/);
  assert.match(player, /insideHoverCorridor/);
  assert.match(player, /hoverPressedEl = hoverEl/);
  assert.match(player, /const INTERACTIVE_SELECTOR =/);
  assert.match(player, /safeButtonPosition/);
  assert.match(player, /NivGeometry\.buttonPosition\([\s\S]*?rect, false, size/);
  assert.match(player, /safeButtonPosition\(rect, HOVER_WIDTH\)/);
  assert.match(player, /safeButtonPosition\(rect, 34\)/);
  assert.match(player, /overlapsPageControl/);
  assert.doesNotMatch(player, /const READABLE = [^\n]*h1/);
});

test("uses safe paragraph controls inside Gemini, Google AI, and Claude response bodies", () => {
  const player = fs.readFileSync(path.join(root, "tts-player.js"), "utf8");
  assert.match(player, /model-response message-content/);
  assert.match(player, /const isClaudeHost =/);
  assert.match(player, /claudeusercontent\\\.com\|claude\\\.site\|artifacts\\\.claude\\\.ai/);
  assert.match(player, /function isClaudeArtifactDocument\(\)/);
  assert.match(player, /getClaudeResponseRoots/);
  assert.match(player, /claudeReadAloudSelector/);
  assert.match(player, /function shouldShowPersistentPlayer\(\)/);
  assert.match(player, /function canOperateReaderHere\(\)/);
  assert.match(player, /function isGeminiSidePanelDocument\(\)/);
  assert.match(player, /START_EMBEDDED_DOCS_PLAYBACK/);
  assert.match(player, /READ_EMBEDDED_DOCS_PAGE/);
  assert.match(player, /function shouldShowPersistentPlayer\(\)[\s\S]*?return true/);
  assert.match(player, /function getClaudeReadAloudActions\(\)/);
  assert.match(player, /findClaudeResponseRootFromAction/);
  assert.match(player, /uniqueVisibleClaudeRoots/);
  assert.match(player, /getAiReadableBlocks/);
  assert.match(player, /const semanticSet = new Set\(semantic\)/);
  assert.match(player, /Prefer the semantic list/);
  assert.match(player, /niv-ai-paragraph-button/);
  assert.match(player, /if \(!enabled \|\| dragging \|\| isGoogleDocs \|\| !usesGenericHover\) return;/);
  assert.match(player, /const usesGenericHover = !isAiSurface \|\| googleAiKind === "overview";/);
  assert.match(player, /MutationObserver\(scheduleAiParagraphRefresh\)/);
  assert.match(player, /niv-ai-paragraph-button-visible/);
  assert.match(player, /opacity: 0 !important/);
  assert.match(player, /transition: none !important/);
  assert.match(player, /insideActiveAiCorridor/);
});

test("uses speech word boundaries for follow-along highlighting with a chunk fallback", () => {
  const player = fs.readFileSync(path.join(root, "tts-player.js"), "utf8");
  assert.match(player, /message\.eventType === "word"/);
  assert.match(player, /highlightBoundaryWord\([\s\S]*?message\.charIndex,[\s\S]*?message\.length/);
  assert.match(player, /if \(!activePageSpeechRequest\?\.receivedWordBoundary\) highlightChunk\(chunk\)/);
  assert.match(player, /dataset\.nivHighlight = kind/);
  assert.match(player, /kind === "word"/);
  assert.match(player, /CSS\.highlights\.set/);
  assert.match(player, /if \(kind === "word"\) clearWordHighlight\(\)/);
  assert.match(player, /highlightNormalizedRange\(activeChunkMatch\.start, activeChunkMatch\.len, "chunk"\)/);
});

test("lets active playback seek to a clicked word", () => {
  const player = fs.readFileSync(path.join(root, "tts-player.js"), "utf8");
  assert.match(player, /granularity: "sentence"/);
  assert.match(player, /function seekToClickedWord\(event\)/);
  assert.match(player, /normalizedOffsetToBoundary\(playbackRoot, caret\.node, caret\.offset, false\)/);
  assert.match(player, /normalizedOffsetBeforeElement\(clickedBlock, playbackRoot\)/);
  assert.match(player, /restartFromPlaybackOffset\(getWordStart\(playbackSourceText, localOffset\)\)/);
  assert.match(player, /document\.addEventListener\("click", seekToClickedWord, true\)/);
});

test("runs page speech outside the tab and rejects stale chunk events", () => {
  const player = fs.readFileSync(path.join(root, "tts-player.js"), "utf8");
  const background = fs.readFileSync(path.join(root, "background.js"), "utf8");
  assert.match(player, /let isStarting = false/);
  assert.match(player, /type: "SPEAK_PAGE_TTS"/);
  assert.match(player, /type === "PAGE_TTS_EVENT"/);
  assert.match(player, /message\.requestId !== request\.requestId/);
  assert.doesNotMatch(player, /speechSynthesis\.speak/);
  assert.doesNotMatch(player, /retryCurrentChunk/);
  assert.match(player, /function stopPlayback\(notifyOwner = true\)[\s\S]*?isStarting = false/);
  assert.match(player, /type: "CLAIM_PAGE_TTS"/);
  assert.match(player, /if \(remotePlaybackActive && !isStarting && !isPlaying\)[\s\S]*?stopRemotePlayback/);
  assert.match(background, /const pagePlaybackOwners = new Map\(\)/);
  assert.match(background, /let activePagePlaybackOwner = null/);
  assert.match(background, /async function speakPageChunk/);
  assert.match(background, /onEvent\(event\)/);
  assert.match(background, /type: "PAGE_TTS_STATE"/);
  assert.match(background, /exceptInstanceId: instanceId/);
});

test("keeps shared speed and voice controls synchronized across tabs", () => {
  const player = fs.readFileSync(path.join(root, "tts-player.js"), "utf8");
  assert.match(player, /function setSpeed\(nextSpeed\)/);
  assert.match(player, /speedSlider\.value = String\(speed\)/);
  assert.match(player, /if \(changes\.ttsSpeed\) playbackSettingChanged \|\|= setSpeed\(changes\.ttsSpeed\.newValue\)/);
  assert.match(player, /if \(playbackSettingChanged && isPlaying\) restartCurrentChunk\(\)/);
  assert.match(player, /if \(changes\.ttsVoice \|\| changes\.ttsVoiceMode\) updateVoiceLabel\(\)/);
});

test("keeps the reader UI stable when the page zoom changes", () => {
  const player = fs.readFileSync(path.join(root, "tts-player.js"), "utf8");
  assert.match(player, /const initialDevicePixelRatio = window\.devicePixelRatio \|\| 1/);
  assert.match(player, /function applyUiScale\(\)/);
  assert.match(player, /initialDevicePixelRatio \/ currentRatio/);
  assert.match(player, /function visualSize\(element, fallbackWidth, fallbackHeight\)/);
  assert.match(player, /applyUiScale\(\);\n    if \(enabled\) applyPosition\(\);/);
});
