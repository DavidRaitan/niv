importScripts("language-utils.js", "file-formats.js", "accent.js", "ask-passages.js", "niv-store.js", "niv-handoff.js");
// The copy loaded from the GitHub folder reloads itself while files change and
// checks GitHub for a newer Niv. The Chrome Web Store build drops this line and
// these files (npm run package): the Store updates it.
importScripts("dev-reload.js", "update-check.js"); // niv:dev-only

const READ_SELECTION_MENU = "niv-read-selection";
const STOP_READING_MENU = "niv-stop-reading";
const READ_LINKED_FILE_MENU = "niv-read-linked-file";
const OPEN_FILE_MENU = "niv-open-file";
const AUTO_READ_MENU = "niv-auto-read";
const SETTINGS_MENU = "niv-settings";
const nativePdfBypassTabs = new Set();
const pagePlaybackOwners = new Map();
const embeddedDocsFrames = new Map();
let activePagePlaybackOwner = null;
let activePageSpeech = null;

function embeddedDocsIdentity(url) {
  try {
    const parsed = new URL(url);
    const match = parsed.hostname === "docs.google.com" &&
      parsed.pathname.match(/^\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)/);
    return match ? match[1] : "";
  } catch (error) {
    return "";
  }
}

function registerEmbeddedDocsFrame(sender) {
  const tabId = sender.tab?.id;
  const docId = embeddedDocsIdentity(sender.url);
  if (!Number.isInteger(tabId) || !docId || !Number.isInteger(sender.frameId) || sender.frameId === 0) return false;
  let frames = embeddedDocsFrames.get(tabId);
  if (!frames) embeddedDocsFrames.set(tabId, frames = new Map());
  frames.set(sender.frameId, { frameId: sender.frameId, documentId: sender.documentId || "", docId });
  return true;
}

async function startEmbeddedDocsPlayback(sender, documentUrl) {
  const tabId = sender.tab?.id;
  const docId = embeddedDocsIdentity(documentUrl);
  const frames = Number.isInteger(tabId) ? embeddedDocsFrames.get(tabId) : null;
  if (!frames?.size || !docId) return false;
  const target = Array.from(frames.values()).find(frame => frame.docId === docId);
  if (!target) return false;
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: "READ_EMBEDDED_DOCS_PAGE" },
      target.documentId ? { documentId: target.documentId } : { frameId: target.frameId });
    if (response?.accepted) return true;
  } catch (error) {
    // Navigating or closing a document leaves a stale registration. Do not
    // report success and swallow the main player's click in that case.
  }
  frames.delete(target.frameId);
  return false;
}

function samePageOwner(left, right) {
  return !!left && !!right && left.tabId === right.tabId && left.frameId === right.frameId &&
    left.documentId === right.documentId && left.instanceId === right.instanceId;
}

async function sendToFrame(tabId, frameId, message) {
  if (!Number.isInteger(tabId)) return;
  try {
    await chrome.tabs.sendMessage(tabId, message, { frameId: Number.isInteger(frameId) ? frameId : 0 });
  } catch (error) {
  }
}

// "Stop Niv reading" appears in the right-click menu only while Niv is
// reading, so the menu normally holds a single, relevant Niv item.
let stopMenuVisible = false;
function setStopMenuVisible(visible) {
  visible = !!visible;
  if (visible === stopMenuVisible) return;
  stopMenuVisible = visible;
  chrome.contextMenus?.update?.(STOP_READING_MENU, { visible }, () => { void chrome.runtime.lastError; });
}

async function publishPagePlaybackState(tabId, active, owner = null) {
  setStopMenuVisible(active || !!backgroundReading);
  await sendToFrame(tabId, 0, {
    type: "PAGE_TTS_STATE",
    active: !!active,
    ownerInstanceId: owner?.instanceId || ""
  });
}

async function claimPagePlayback(sender, instanceId) {
  const tabId = sender.tab?.id;
  if (!Number.isInteger(tabId) || !instanceId) return false;
  const next = { tabId, instanceId, frameId: sender.frameId ?? 0, documentId: sender.documentId || "" };
  const previous = activePagePlaybackOwner;
  if (previous && !samePageOwner(previous, next)) {
    await sendToFrame(previous.tabId, previous.frameId, {
      type: "STOP_PLAYBACK",
      exceptInstanceId: instanceId
    });
    pagePlaybackOwners.delete(previous.tabId);
    await publishPagePlaybackState(previous.tabId, false);
  }
  activePageSpeech = null;
  chrome.tts.stop();
  pagePlaybackOwners.set(tabId, next);
  activePagePlaybackOwner = next;
  await publishPagePlaybackState(tabId, true, next);
  return true;
}

async function releasePagePlayback(sender, instanceId) {
  const tabId = sender.tab?.id;
  const owner = pagePlaybackOwners.get(tabId);
  if (!Number.isInteger(tabId) || owner?.instanceId !== instanceId) return;
  if (samePageOwner(activePagePlaybackOwner, owner)) {
    activePageSpeech = null;
    activePagePlaybackOwner = null;
    chrome.tts.stop();
  }
  pagePlaybackOwners.delete(tabId);
  await publishPagePlaybackState(tabId, false);
}

async function stopClaimedPagePlayback(sender) {
  const tabId = sender.tab?.id;
  if (!Number.isInteger(tabId)) return;
  const owner = pagePlaybackOwners.get(tabId);
  pagePlaybackOwners.delete(tabId);
  if (owner && samePageOwner(activePagePlaybackOwner, owner)) {
    activePageSpeech = null;
    activePagePlaybackOwner = null;
    chrome.tts.stop();
  }
  if (owner) await sendToFrame(tabId, owner.frameId, { type: "STOP_PLAYBACK" });
  // A Doc may still be exporting text and has not claimed audio yet. Pause
  // must cancel that preparation too, before it can start speaking later.
  for (const frame of embeddedDocsFrames.get(tabId)?.values() || []) {
    if (frame.frameId !== owner?.frameId) await sendToFrame(tabId, frame.frameId, { type: "STOP_PLAYBACK" });
  }
  await publishPagePlaybackState(tabId, false);
}

async function stopActivePagePlayback() {
  const owner = activePagePlaybackOwner;
  if (!owner) return;
  activePageSpeech = null;
  activePagePlaybackOwner = null;
  pagePlaybackOwners.delete(owner.tabId);
  chrome.tts.stop();
  await sendToFrame(owner.tabId, owner.frameId, { type: "STOP_PLAYBACK" });
  await publishPagePlaybackState(owner.tabId, false);
}

const VOICES = [
  {
    matchNames: ["alex", "daniel", "aaron", "fred", "tom", "david", "mark", "male"],
    lang: "en-US"
  },
  { matchNames: ["samantha"], lang: "en-US" },
  { matchNames: ["carmit", "avri", "hila", "hebrew"], lang: "he-IL" },
  { matchNames: ["monica"], lang: "es-ES" }
];

function normalize(value) {
  return (value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function normalizeWhitespace(value) {
  return (value || "").replace(/\s+/g, " ").trim();
}

function cleanForSpeech(value) {
  return normalizeWhitespace(value)
    .replace(/["'“”„‟‘’‛«»‹›′″׳״`]/g, "")
    .replace(/[*_#~|^§¶•]/g, " ")
    .replace(/\s{2,}/g, " ")
    // "word ." (PDF text) can be read aloud as "dot": keep the mark on its word.
    .replace(/ ([.,;:!?…])/g, "$1")
    .trim();
}

function getVoiceConfig(text, voiceMode, voiceIndex, detectedLanguage) {
  if (voiceMode === "manual") return VOICES[voiceIndex] || VOICES[0];
  const language = detectedLanguage || NivLanguage.segmentText(text)[0]?.language || "en-US";
  if (language === "he-IL") return VOICES[2];
  if (language === "es-ES") return VOICES[3];
  return VOICES[0];
}

// Downloaded Enhanced / Premium versions of a voice sound far better; when a
// voice exists in several versions, use the best one.
function voiceQuality(voice) {
  const name = String(voice?.voiceName || "");
  if (/premium|neural|natural/i.test(name)) return 0;
  if (/enhanced/i.test(name)) return 1;
  return 2;
}

async function getVoiceOptions(text, detectedLanguage, forceAuto = false) {
  const settings = await chrome.storage.local.get(["ttsSpeed", "ttsVoice", "ttsVoiceMode", "ttsPreferredVoices"]);
  const speed = Number.isFinite(settings.ttsSpeed) ? settings.ttsSpeed : 1;
  const voiceIndex = Number.isInteger(settings.ttsVoice) ? settings.ttsVoice : 0;
  const voiceMode = !forceAuto && settings.ttsVoiceMode === "manual" ? "manual" : "auto";
  const config = getVoiceConfig(text, voiceMode, voiceIndex, detectedLanguage);
  const voices = [...await chrome.tts.getVoices()].sort((a, b) => voiceQuality(a) - voiceQuality(b));
  const wantedNames = config.matchNames.map(normalize);
  const languagePrefix = config.lang.split("-")[0].toLowerCase();
  const matchingName = voice => wantedNames.some(name => normalize(voice.voiceName).includes(name));
  const matchingLanguage = voice => (voice.lang || "").toLowerCase().startsWith(languagePrefix);
  // A voice the user picked for this language in Niv's settings wins in Auto.
  const preferredName = voiceMode === "auto" ? settings.ttsPreferredVoices?.[languagePrefix] : "";
  const voice =
    (preferredName && voices.find(candidate => candidate.voiceName === preferredName)) ||
    voices.find(candidate => matchingLanguage(candidate) && matchingName(candidate)) ||
    voices.find(matchingLanguage) ||
    voices[0];

  return {
    lang: config.lang,
    rate: speed,
    ...(voice?.voiceName ? { voiceName: voice.voiceName } : {})
  };
}

async function speakPageChunk(sender, message) {
  const tabId = sender.tab?.id;
  const owner = Number.isInteger(tabId) ? pagePlaybackOwners.get(tabId) : null;
  const senderOwner = owner && {
    tabId,
    instanceId: message.instanceId,
    frameId: sender.frameId ?? 0,
    documentId: sender.documentId || ""
  };
  if (!owner || !samePageOwner(owner, senderOwner) || !samePageOwner(owner, activePagePlaybackOwner) ||
      typeof message.requestId !== "string" || !message.requestId ||
      typeof message.text !== "string" || !message.text.trim()) return false;

  const speech = {
    ...owner,
    requestId: message.requestId
  };
  const options = await getVoiceOptions(message.text, message.language || null);
  if (!samePageOwner(owner, activePagePlaybackOwner)) return false;

  // Invalidate the old callback before stopping it. Chrome may synchronously
  // report "interrupted" for that utterance, and it must never reach the page
  // as an error for the new sentence.
  activePageSpeech = null;
  chrome.tts.stop();
  activePageSpeech = speech;
  try {
    await chrome.tts.speak(message.text, {
      ...options,
      enqueue: false,
      onEvent(event) {
        if (activePageSpeech !== speech || !samePageOwner(activePagePlaybackOwner, speech)) return;
        sendToFrame(speech.tabId, speech.frameId, {
          type: "PAGE_TTS_EVENT",
          requestId: speech.requestId,
          eventType: event.type,
          charIndex: event.charIndex,
          length: event.length,
          errorMessage: event.errorMessage || ""
        });
        if (["end", "error", "interrupted", "cancelled"].includes(event.type)) {
          activePageSpeech = null;
        }
      }
    });
  } catch (error) {
    if (activePageSpeech === speech) activePageSpeech = null;
    return false;
  }
  return true;
}

function splitForChromeTts(text, maxLength = 2800) {
  const chunks = [];
  let remaining = cleanForSpeech(text);

  while (remaining.length > maxLength) {
    const windowText = remaining.slice(0, maxLength + 1);
    const sentenceBreak = Math.max(
      windowText.lastIndexOf(". "),
      windowText.lastIndexOf("! "),
      windowText.lastIndexOf("? "),
      windowText.lastIndexOf("\n")
    );
    const spaceBreak = windowText.lastIndexOf(" ");
    const splitAt = sentenceBreak >= Math.floor(maxLength * 0.5)
      ? sentenceBreak + 1
      : Math.max(1, spaceBreak);
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining) chunks.push(remaining);
  return chunks;
}

async function stopPagePlayback(tabId) {
  if (!Number.isInteger(tabId)) return;
  try {
    await chrome.tabs.sendMessage(tabId, { type: "STOP_PLAYBACK" });
  } catch (error) {
  }
}

// Audio-only reading in the background, with no page player: the right-click
// menu and the "Read copied text" shortcut. It is tracked so that pressing the
// shortcut again can stop it, even where no Niv player or right-click menu
// exists (chrome:// pages, the Web Store, Chrome's own Gemini panel).
let backgroundReading = null;

async function readSelection(text, tabId) {
  const settings = await chrome.storage.local.get(["ttsVoiceMode"]);
  const auto = settings.ttsVoiceMode !== "manual";
  const chunks = auto
    ? NivLanguage.buildAdaptiveChunks(cleanForSpeech(text), { maxLength: 2800, probeWords: 0 })
    : splitForChromeTts(text).map(textChunk => ({ text: textChunk, language: null }));
  if (!chunks.length) return;

  await stopActivePagePlayback();
  await stopPagePlayback(tabId);
  const reading = { text };
  backgroundReading = reading;
  setStopMenuVisible(true);
  chrome.tts.stop();
  const lastIndex = chunks.length - 1;
  for (let index = 0; index < chunks.length; index++) {
    const options = await getVoiceOptions(chunks[index].text, chunks[index].language);
    if (backgroundReading !== reading) return;
    await chrome.tts.speak(chunks[index].text, {
      ...options,
      enqueue: index > 0,
      onEvent(event) {
        if (backgroundReading !== reading) return;
        if ((event.type === "end" && index === lastIndex) ||
            ["error", "interrupted", "cancelled"].includes(event.type)) {
          backgroundReading = null;
          setStopMenuVisible(false);
        }
      }
    });
  }
}

// Text from an AI answer's copy button (Gemini, also in Chrome's own Gemini
// panel) often arrives as Markdown. Keep the words and drop the markup. A
// heading, list item or paragraph end gets a stop so it is not run into the
// next line; plain wrapped lines inside a paragraph are just joined.
function cleanCopiedText(value) {
  // A word hyphenated at a line end (PDF text) is joined back: "effec-\ntive".
  const lines = (value || "").replace(/\r\n?/g, "\n").replace(/(\p{L})-\n[ \t]*(?=\p{Ll})/gu, "$1").split("\n");
  const parts = [];
  lines.forEach((raw, index) => {
    if (/^\s*(?:```|~~~)/.test(raw) || /^\s*(?:[-*_]\s*){3,}$/.test(raw) ||
        /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-*:?\s*$/.test(raw)) return;
    const structural = /^\s*(?:#{1,6}\s|>|[-*+•]\s|\d{1,3}[.)]\s|\|)/.test(raw);
    const line = raw
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\((?:https?:|mailto:)[^)]*\)/g, "$1")
      .replace(/^\s*#{1,6}\s+/, "")
      .replace(/^\s*>\s?/, "")
      .replace(/^\s*(?:[-*+•]|\d{1,3}[.)])\s+/, "")
      .trim();
    if (!line) return;
    const next = lines[index + 1];
    const endsBlock = structural || next === undefined || !next.trim() ||
      /^\s*(?:#{1,6}\s|>|[-*+•]\s|\d{1,3}[.)]\s|\||```|~~~)/.test(next);
    const punctuated = /[.!?:;…,]$/.test(line.replace(/[*_`)"'”’\]|]+$/, ""));
    parts.push(endsBlock && !punctuated ? `${line}.` : line);
  });
  return normalizeWhitespace(parts.join(" "));
}

let creatingOffscreenDocument = null;

async function ensureOffscreenDocument() {
  const url = chrome.runtime.getURL("offscreen.html");
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [url]
  });
  if (contexts.length) return;
  if (!creatingOffscreenDocument) {
    // One offscreen page does both jobs (only one may be open): reading the
    // clipboard, and telling the worker when Chrome turns light or dark.
    creatingOffscreenDocument = chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["CLIPBOARD", "MATCH_MEDIA"],
      justification: "Read text explicitly copied by the user for text-to-speech playback, and follow Chrome's light or dark mode for the toolbar icon."
    }).finally(() => { creatingOffscreenDocument = null; });
  }
  await creatingOffscreenDocument;
}

// Toolbar icon: the manifest's light set by default, the white-fill set on a
// dark toolbar. The worker has no matchMedia, so offscreen.js (and the popup
// and Settings, as a backup) send NIV_THEME. Settings → Toolbar icon
// (nivToolbarIcon) can pin it: "auto" (Match Chrome, the default) follows
// NIV_THEME, "black" always uses the light set, "white" always the white-fill
// set (for dark Chrome themes, which matchMedia cannot see). setIcon does not
// last past a browser restart, so it is applied again on startup and install.
const TOOLBAR_ICONS = {
  light: { 16: "icons/icon16.png", 32: "icons/icon32.png", 48: "icons/icon48.png", 128: "icons/icon128.png" },
  dark: { 16: "icons/icon16-dark.png", 32: "icons/icon32-dark.png", 48: "icons/icon48-dark.png", 128: "icons/icon128-dark.png" }
};

function toolbarIconPaths(dark) {
  return dark ? TOOLBAR_ICONS.dark : TOOLBAR_ICONS.light;
}

async function setToolbarTheme(dark) {
  await chrome.action.setIcon({ path: toolbarIconPaths(!!dark) });
}

const TOOLBAR_ICON_CHOICES = ["auto", "black", "white"];
let chromeIsDark = null; // Chrome's light/dark mode from the last NIV_THEME

function toolbarIconChoice(value) {
  return TOOLBAR_ICON_CHOICES.includes(value) ? value : "auto";
}

async function applyToolbarIcon() {
  const { nivToolbarIcon } = (await chrome.storage.local.get("nivToolbarIcon")) || {};
  const choice = toolbarIconChoice(nivToolbarIcon);
  if (choice !== "auto") return setToolbarTheme(choice === "white");
  if (chromeIsDark === null) {
    // The worker may have restarted since the last NIV_THEME.
    const saved = await chrome.storage.session?.get("nivChromeDark")?.catch?.(() => ({}));
    if (typeof saved?.nivChromeDark === "boolean") chromeIsDark = saved.nivChromeDark;
  }
  return setToolbarTheme(!!chromeIsDark);
}

function onChromeTheme(dark) {
  chromeIsDark = !!dark;
  chrome.storage.session?.set({ nivChromeDark: chromeIsDark })?.catch?.(() => {});
  return applyToolbarIcon();
}

function watchToolbarTheme() {
  applyToolbarIcon().catch(error => console.warn("Niv could not set the toolbar icon", error));
  return ensureOffscreenDocument().catch(error => console.warn("Niv could not follow light/dark mode", error));
}

async function readCopiedText() {
  await ensureOffscreenDocument();
  const response = await chrome.runtime.sendMessage({
    type: "READ_NIV_CLIPBOARD",
    target: "offscreen"
  });
  if (response?.error && !response.text) console.warn("Niv could not read the clipboard", response.error);
  return cleanCopiedText(response?.text || "");
}

// Cmd/Ctrl+Shift+Y. Needs no content script, so it works whatever the active
// tab is, and for answers copied from Chrome's own Gemini panel, where
// extensions cannot run. Pressing it again while the same copied text is being
// read stops the reading.
async function handleReadCopiedTextCommand() {
  const text = await readCopiedText();
  if (backgroundReading && typeof chrome.tts.isSpeaking === "function" &&
      !(await chrome.tts.isSpeaking())) {
    backgroundReading = null;
  }
  if (backgroundReading && (!text || text === backgroundReading.text)) {
    backgroundReading = null;
    chrome.tts.stop();
    return;
  }
  if (text) await readSelection(text);
}

function installContextMenus() {
  chrome.contextMenus.removeAll(() => {
    stopMenuVisible = false;
    // Page menu: one short, specific item for what was right-clicked.
    chrome.contextMenus.create({
      id: READ_SELECTION_MENU,
      title: "Read “%s” aloud",
      contexts: ["selection"]
    });
    const linkPatterns = globalThis.NivFileFormats?.linkUrlPatterns() || [];
    if (linkPatterns.length) {
      chrome.contextMenus.create({
        id: READ_LINKED_FILE_MENU,
        title: "Read this file aloud with Niv",
        contexts: ["link"],
        targetUrlPatterns: linkPatterns
      });
    }
    chrome.contextMenus.create({
      id: STOP_READING_MENU,
      title: "Stop reading",
      contexts: ["all"],
      visible: false
    });
    // Niv icon menu: open a file, the optional auto-read switch, settings.
    chrome.contextMenus.create({
      id: OPEN_FILE_MENU,
      title: "Open a file to read aloud…",
      contexts: ["action"]
    });
    chrome.contextMenus.create({ id: "niv-separator", type: "separator", contexts: ["action"] });
    // Off unless the user ticks it; the same switch is in Niv's settings.
    chrome.contextMenus.create({
      id: AUTO_READ_MENU,
      title: "Read new AI answers aloud",
      type: "checkbox",
      checked: false,
      contexts: ["action"]
    });
    chrome.contextMenus.create({
      id: SETTINGS_MENU,
      title: "Voice and speed settings…",
      contexts: ["action"]
    });
    chrome.storage.local.get("ttsAutoRead").then(syncAutoReadMenu).catch(() => {});
  });
}

function syncAutoReadMenu(settings) {
  chrome.contextMenus.update(AUTO_READ_MENU, { checked: !!settings?.ttsAutoRead }, () => {
    void chrome.runtime.lastError;
  });
}

chrome.storage.onChanged?.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.ttsAutoRead) syncAutoReadMenu({ ttsAutoRead: changes.ttsAutoRead.newValue });
  if (changes.nivToolbarIcon) applyToolbarIcon().catch(error => console.warn("Niv could not set the toolbar icon", error));
});

function getHeader(headers, name) {
  const header = (headers || []).find(item => item.name?.toLowerCase() === name.toLowerCase());
  return header?.value || "";
}

function isPdfUrl(url) {
  try {
    const parsed = new URL(url);
    return /\.pdf$/i.test(parsed.pathname);
  } catch (error) {
    return false;
  }
}

function getPdfReaderUrl(url) {
  return chrome.runtime.getURL("pdf-viewer.html") + "?url=" + encodeURIComponent(url);
}

async function openPdfReader(tabId, url) {
  if (!Number.isInteger(tabId) || !url) return;
  await chrome.tabs.update(tabId, { url: getPdfReaderUrl(url) });
}

// Settings → "Open PDFs in Niv automatically" (nivPdfAutoOpen). On unless the
// user turns it off; when off, web PDFs stay in Chrome's viewer and the READ
// badge still offers Niv from the toolbar panel.
async function pdfAutoOpenOn() {
  const settings = await chrome.storage.local.get("nivPdfAutoOpen").catch(() => ({}));
  return settings?.nivPdfAutoOpen !== false;
}

async function autoOpenPdfReader(tabId, url) {
  if (await pdfAutoOpenOn()) await openPdfReader(tabId, url);
}

// Text-family files (.txt, .md, .csv, .srt, ...) open in Niv's file viewer,
// the same way PDFs open in the PDF viewer.
function getFileReaderUrl(url = "", kind = "") {
  const viewer = chrome.runtime.getURL("file-viewer.html");
  if (!url) return viewer;
  const params = new URLSearchParams({ url });
  if (kind) params.set("kind", kind);
  return `${viewer}?${params}`;
}

async function openFileReader(tabId, url, kind = "") {
  if (!Number.isInteger(tabId) || !url) return;
  await chrome.tabs.update(tabId, { url: getFileReaderUrl(url, kind) });
}

function handleMainFrameHeaders(details) {
  if (details.tabId < 0) return;
  const contentType = getHeader(details.responseHeaders, "content-type").toLowerCase();
  if (contentType.includes("application/pdf")) {
    if (nativePdfBypassTabs.delete(details.tabId)) return;
    autoOpenPdfReader(details.tabId, details.url).catch(() => {});
    return;
  }
  // Local files are handled in tabs.onUpdated (file:// has no real headers).
  if (/^file:/i.test(details.url)) return;
  if (nativePdfBypassTabs.delete(details.tabId)) return;
  const formats = globalThis.NivFileFormats;
  if (!formats?.shouldAutoOpenResponse({
    url: details.url,
    method: details.method,
    statusCode: details.statusCode,
    contentType,
    contentDisposition: getHeader(details.responseHeaders, "content-disposition")
  })) return;
  const kind = formats.detectFileKind(details.url, contentType);
  // Books follow the same setting as PDFs ("Open PDFs and books in Niv").
  if (formats.isBookKind?.(kind)) {
    pdfAutoOpenOn().then(on => on && openFileReader(details.tabId, details.url, kind)).catch(() => {});
    return;
  }
  openFileReader(details.tabId, details.url, kind);
}

if (chrome.webRequest) {
  chrome.webRequest.onHeadersReceived.addListener(
    handleMainFrameHeaders,
    { urls: ["<all_urls>"], types: ["main_frame"] },
    ["responseHeaders"]
  );
}

// file:// URLs are only visible here after the user turns on "Allow access to
// file URLs" for Niv; without it Chrome shows the raw file as usual.
function handleLocalFileNavigation(tabId, changeInfo) {
  const url = changeInfo?.url || "";
  if (!/^file:/i.test(url)) return;
  const formats = globalThis.NivFileFormats;
  const kind = formats?.detectFileKind(url, "") || "";
  if (!formats?.shouldAutoOpen(kind)) return;
  if (nativePdfBypassTabs.delete(tabId)) return;
  openFileReader(tabId, url, kind);
}

chrome.tabs.onUpdated?.addListener((tabId, change, tab) => {
  handleLocalFileNavigation(tabId, change, tab);
  if (change.status === "complete" || change.url) syncReadableBadge(tabId, tab?.url || change.url).catch(() => {});
});

// Toolbar click on a raw file page (including JSON and code, which do not open
// automatically) opens it in the file viewer.
async function readableFileKindForTab(url) {
  const formats = globalThis.NivFileFormats;
  if (!formats || !url) return "";
  const guess = formats.detectFileKind(url, "");
  if (!formats.isViewerKind(guess)) return "";
  if (/^file:/i.test(url)) return guess;
  if (!/^https?:/i.test(url)) return "";
  try {
    const response = await fetch(url, {
      method: "HEAD",
      credentials: "include",
      cache: "no-store",
      signal: AbortSignal.timeout(4000)
    });
    const kind = formats.detectFileKind(url, response.headers.get("content-type") || "");
    return formats.isViewerKind(kind) ? kind : "";
  } catch (error) {
    return "";
  }
}

// "READ" on the Niv icon while the tab shows a PDF or a file Niv can open in
// its reader, so it is clear there is something to click (David, 2026-12-04).
async function syncReadableBadge(tabId, url) {
  if (!chrome.action?.setBadgeText || !Number.isInteger(tabId)) return;
  let readable = false;
  if (url && !url.startsWith(chrome.runtime.getURL(""))) {
    readable = isPdfUrl(url) || !!(await readableFileKindForTab(url));
  }
  await chrome.action.setBadgeText({ tabId, text: readable ? "READ" : null }).catch(() => {});
  if (readable) await chrome.action.setBadgeBackgroundColor?.({ tabId, color: "#1d1d1f" })?.catch?.(() => {});
}

async function onNivStart() {
  // The GitHub copy turned its menus off for the Store copy (niv-handoff.js).
  let paused = false;
  try { paused = !!(await chrome.storage.local.get("nivHandoff")).nivHandoff?.pausedAt; } catch {}
  if (!paused) installContextMenus();
  watchToolbarTheme();
  // Notes, chats and reading spots from before 1.13 move to Niv's store
  // (niv-store.js); the readers also do this on open, whichever runs first.
  globalThis.NivStore?.migrate().catch(() => {});
}
globalThis.NivHandoff?.install(chrome, { store: globalThis.NivStore, menus: { off: () => chrome.contextMenus.removeAll() } });
chrome.runtime.onInstalled.addListener(onNivStart);
chrome.runtime.onStartup.addListener(onNivStart);

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === READ_SELECTION_MENU && info.selectionText) {
    // The document may be the page itself or embedded in another page.
    const docsFrame = /^https:\/\/docs\.google\.com\/document\//.test(info.frameUrl || "")
      ? info.frameId : /^https:\/\/docs\.google\.com\/document\//.test(tab?.url || "") ? 0 : null;
    if (Number.isInteger(docsFrame) && Number.isInteger(tab?.id)) {
      try {
        const response = await chrome.tabs.sendMessage(tab.id,
          { type: "READ_DOCS_SELECTION", text: info.selectionText }, { frameId: docsFrame });
        if (response?.accepted) return;
      } catch (_) {}
    }
    readSelection(info.selectionText, tab?.id);
    return;
  }

  if (info.menuItemId === READ_LINKED_FILE_MENU && /^(https?|file):/i.test(info.linkUrl || "")) {
    const viewerUrl = isPdfUrl(info.linkUrl) ? getPdfReaderUrl(info.linkUrl) : getFileReaderUrl(info.linkUrl);
    const placement = Number.isInteger(tab?.index) ? { index: tab.index + 1, openerTabId: tab.id } : {};
    await chrome.tabs.create({ url: viewerUrl, ...placement });
    return;
  }

  if (info.menuItemId === SETTINGS_MENU) {
    chrome.runtime.openOptionsPage();
    return;
  }
  if (info.menuItemId === AUTO_READ_MENU) {
    await chrome.storage.local.set({ ttsAutoRead: !!info.checked });
    return;
  }
  if (info.menuItemId === OPEN_FILE_MENU) {
    await chrome.tabs.create({ url: getFileReaderUrl() });
    return;
  }

  if (info.menuItemId === STOP_READING_MENU) {
    setStopMenuVisible(false);
    chrome.tts.stop();
    stopActivePagePlayback();
    stopPagePlayback(tab?.id);
  }
});

// Optional shortcuts (no keys by default; set them in chrome://extensions/shortcuts).
const PLAYER_SHORTCUTS = { "play-pause": "toggle", "previous-sentence": "previous", "next-sentence": "next" };

async function handlePlayerShortcut(action) {
  if (action === "toggle" && backgroundReading) {
    backgroundReading = null;
    setStopMenuVisible(false);
    chrome.tts.stop();
    return;
  }
  // Control what is already playing (any tab); otherwise the page in front.
  const owner = activePagePlaybackOwner;
  if (owner) {
    await sendToFrame(owner.tabId, owner.frameId, { type: "NIV_SHORTCUT", action });
    return;
  }
  if (action !== "toggle") return;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id) await sendToFrame(tab.id, 0, { type: "NIV_SHORTCUT", action });
}

chrome.commands.onCommand.addListener(async command => {
  if (PLAYER_SHORTCUTS[command]) {
    handlePlayerShortcut(PLAYER_SHORTCUTS[command]).catch(() => {});
    return;
  }
  if (command !== "read-copied-text") return;
  try {
    await handleReadCopiedTextCommand();
  } catch (error) {
    console.warn("Niv could not read copied text", error);
  }
});


// "Ask" in Niv's reader sidebar: Cloudflare Workers AI, either with the user's
// own key (nivCloudflare in storage) or with an access code through Niv's shared
// Worker (worker/niv-ask; ASK_SHARED_URL is set once David deploys it).
// Gemma 4 (open model, 256k-token window) costs about a third of the Neurons
// Llama 4 Scout did, so the free daily allowance answers ~3x more questions
// (David, 2026-12-05). GLM-4.7-Flash (open, 131k) is the fallback.
const ASK_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const ASK_FALLBACK_MODEL = "@cf/zai-org/glm-4.7-flash";
const ASK_SHARED_URL = "https://niv-ask.workpages.workers.dev";

// "Use your own API key" (David, 2026-12-06): OpenAI, Anthropic or OpenRouter.
// The key lives only in chrome.storage.local (nivAskKeys) and goes only to that
// provider. Models checked against each provider's docs on 2026-12-06.
const ASK_PROVIDERS = {
  openai: { name: "OpenAI", url: "https://api.openai.com/v1/chat/completions", model: "gpt-6-luna" },
  anthropic: { name: "Claude", url: "https://api.anthropic.com/v1/messages", model: "claude-sonnet-5-5" },
  openrouter: { name: "OpenRouter", url: "https://openrouter.ai/api/v1/chat/completions", model: "openai/gpt-6-luna" }
};

function decodeHtml(text) {
  return String(text || "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
}

function parseSearchResults(html, limit = 5) {
  const results = [];
  const pattern = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  for (const match of html.matchAll(pattern)) {
    let url = match[1].replace(/&amp;/g, "&");
    const target = url.match(/[?&]uddg=([^&]+)/);
    if (target) url = decodeURIComponent(target[1]);
    if (url.startsWith("//")) url = `https:${url}`;
    if (/duckduckgo\.com\/y\.js|[?&]ad_/.test(url)) continue;
    results.push({ title: decodeHtml(match[2]), url, snippet: decodeHtml(match[3]) });
    if (results.length >= limit) break;
  }
  return results;
}

async function searchWeb(query) {
  const response = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`);
  if (!response.ok) throw new Error("Web search did not answer. Try again without it.");
  return parseSearchResults(await response.text());
}

// Ask: the model answers from the document, and decides by itself when a web
// search would help (it replies "SEARCH: <query>"; Niv searches and asks again).
// David, 2026-12-04: no "Search the web" checkbox; that is Niv's call.
// Answers can run long, so each call gets room for a full answer (thinking off
// where the model allows it), and an answer cut at the limit is continued once.
// Before 2026-12-06 Ask sent max_tokens 700 with thinking on: Gemma and GLM
// often spent all 700 tokens thinking and returned nothing ("No answer came back").
const ASK_MAX_TOKENS = 1200;
const ASK_TIMEOUT_MS = 90000;
const ASK_CONTINUE = "Continue exactly where you stopped. Do not repeat anything.";

function askFetch(url, init) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ASK_TIMEOUT_MS) }).catch(error => {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") throw new Error("Ask took too long to answer. Try again, or ask a shorter question.");
    throw new Error("Ask could not reach the AI service. Check the connection and try again.");
  });
}

// Each run* returns { text, cut }: cut means the answer stopped at the token limit.
async function runCloudflare(nivCloudflare, model, messages) {
  const response = await askFetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(nivCloudflare.accountId)}/ai/run/${model}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${nivCloudflare.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messages, max_tokens: ASK_MAX_TOKENS, chat_template_kwargs: { enable_thinking: false } })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) {
    const reason = data.errors?.[0]?.message || `HTTP ${response.status}`;
    const error = new Error(response.status === 401 || response.status === 403
      ? "Cloudflare refused the key. Check the Account ID and token in Niv's settings."
      : `Cloudflare could not answer (${reason}).`);
    error.refused = response.status === 401 || response.status === 403;
    throw error;
  }
  const choice = data.result?.choices?.[0];
  const text = answerText(choice?.message?.content ?? data.result?.response);
  if (!text) throw new Error("Cloudflare sent back an empty answer. Try again.");
  return { text, cut: choice?.finish_reason === "length" };
}

// Niv's shared Worker answers at once with spaces while the model works (so
// Chrome does not stop Niv's background worker), then JSON. Errors found after
// that start come in the body as { error, status }. It continues cut answers itself.
async function runShared(code, messages) {
  const response = await askFetch(ASK_SHARED_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, messages, max_tokens: ASK_MAX_TOKENS })
  });
  const data = await response.json().catch(() => ({}));
  const status = data.error ? Number(data.status) || response.status : response.status;
  if (status === 401) throw new Error("That access code is not valid. Check it in Niv's settings.");
  if (status === 429) throw new Error("Ask has reached today's limit. Try again tomorrow.");
  if (!response.ok || data.error) throw new Error(`Ask could not answer (${data.error || `HTTP ${response.status}`}). Try again.`);
  const text = answerText(data.response);
  if (!text) throw new Error("Ask sent back an empty answer. Try again.");
  return { text: data.truncated ? `${text} …` : text, cut: false };
}

function providerError(provider, response, reason) {
  const name = ASK_PROVIDERS[provider].name;
  const refused = response.status === 401 || response.status === 403;
  const error = new Error(refused ? `${name} refused the key. Check it in Niv's settings.`
    : response.status === 402 ? `${name} says the account is out of credit.`
    : response.status === 429 ? `${name} is busy or the account has reached its limit. Try again soon.`
    : `${name} could not answer (${reason || `HTTP ${response.status}`}).`);
  error.refused = refused;
  return error;
}

// OpenAI and OpenRouter take the same chat messages Niv builds.
async function runChatCompletions(access, messages) {
  const provider = ASK_PROVIDERS[access.provider];
  const body = access.provider === "openai"
    // GPT-6 Luna is a reasoning model: no reasoning keeps answers fast and cheap.
    ? { model: provider.model, messages, max_completion_tokens: 1500, reasoning_effort: "none" }
    // The reader's OpenRouter model may think first; leave it room.
    : { model: access.model || provider.model, messages, max_tokens: 2500 };
  const headers = { Authorization: `Bearer ${access.key}`, "Content-Type": "application/json" };
  if (access.provider === "openrouter") headers["X-OpenRouter-Title"] = "Niv";
  const response = await askFetch(provider.url, { method: "POST", headers, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw providerError(access.provider, response, data.error?.message);
  const choice = data.choices?.[0];
  const text = answerText(choice?.message?.content);
  if (!text) throw new Error(`${provider.name} sent back an empty answer. Try again.`);
  return { text, cut: choice?.finish_reason === "length" };
}

// Anthropic's Messages API: the system prompt is its own field, the conversation
// must start with the reader, and a browser extension has to say it calls
// directly (anthropic-dangerous-direct-browser-access).
async function runAnthropic(access, messages) {
  const system = messages.filter(m => m.role === "system").map(m => m.content).join("\n\n");
  const turns = messages.filter(m => m.role !== "system");
  while (turns.length && turns[0].role !== "user") turns.shift();
  const response = await askFetch(ASK_PROVIDERS.anthropic.url, {
    method: "POST",
    headers: {
      "x-api-key": access.key,
      "anthropic-version": "2026-10-21",
      "anthropic-dangerous-direct-browser-access": "true",
      "anthropic-beta": "server-side-fallback-2026-07-01",
      "content-type": "application/json"
    },
    // Low effort keeps thinking short for a quick answer; thinking counts toward
    // max_tokens, so leave room beyond the answer itself.
    body: JSON.stringify({ model: ASK_PROVIDERS.anthropic.model, max_tokens: 3000, system, messages: turns,
      output_config: { effort: "low" }, fallbacks: "default" })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw providerError("anthropic", response, data.error?.message);
  if (data.stop_reason === "refusal") throw new Error("Claude declined to answer this question.");
  const text = answerText((data.content || []).filter(block => block.type === "text").map(block => block.text).join(""));
  if (!text) throw new Error("Claude sent back an empty answer. Try again.");
  return { text, cut: data.stop_reason === "max_tokens" };
}

function answerText(value) {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object") return String(value.content ?? value.text ?? JSON.stringify(value)).trim();
  return "";
}

async function runAskOnce(access, messages) {
  if (access.code) return runShared(access.code, messages);
  if (access.provider === "anthropic") return runAnthropic(access, messages);
  if (access.provider) return runChatCompletions(access, messages);
  try {
    return await runCloudflare(access, ASK_MODEL, messages);
  } catch (error) {
    if (error.refused) throw error;
    // Older accounts, a busy model or an empty answer: the other model, with a shorter document.
    const shorter = messages.map(m => (m.role === "system" ? { ...m, content: m.content.slice(0, 14000) } : m));
    return runCloudflare(access, ASK_FALLBACK_MODEL, shorter);
  }
}

// The bubble shows plain text and answers are read aloud, so Markdown marks go.
function plainAnswer(text) {
  return String(text)
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, "$1$2")
    .replace(/^\s*[*-]\s+/gm, "• ")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function runAskModel(access, messages) {
  const first = await runAskOnce(access, messages);
  if (!first.cut) return plainAnswer(first.text);
  // Cut at the token limit: ask once to go on from where it stopped.
  const more = await runAskOnce(access, [...messages, { role: "assistant", content: first.text }, { role: "user", content: ASK_CONTINUE }])
    .catch(() => null);
  const joiner = /^[\s.,;:!?)]/.test(more?.text || "") ? "" : " ";
  return plainAnswer(more ? first.text + joiner + more.text + (more.cut ? " …" : "") : `${first.text} …`);
}

// Which way Ask answers: the provider picked in Settings when its key is saved,
// else the user's own Cloudflare key, else the shared access code.
function askAccess({ nivAskProvider, nivAskKeys, nivOpenRouterModel, nivCloudflare, nivAskCode } = {}) {
  const key = String(nivAskKeys?.[nivAskProvider] || "").trim();
  if (ASK_PROVIDERS[nivAskProvider] && key) {
    return { provider: nivAskProvider, key, model: nivAskProvider === "openrouter" ? String(nivOpenRouterModel || "").trim() : "" };
  }
  if (nivCloudflare?.accountId && nivCloudflare?.token) return nivCloudflare;
  return ASK_SHARED_URL && nivAskCode ? { code: nivAskCode } : null;
}

async function askAboutDocument({ question, context, title, history }) {
  const access = askAccess(await chrome.storage.local.get(["nivAskProvider", "nivAskKeys", "nivOpenRouterModel", "nivCloudflare", "nivAskCode"]));
  if (!access) return { needsSetup: true };
  const base = [
    "You are Niv's reading assistant. The reader is reading the document below and asks about it.",
    [
      "How to answer:",
      "- Answer from the document. Start with the direct answer in one or two sentences, then add only what helps: a few short points or a short paragraph. Answer fully, but keep it short.",
      "- No preamble, no repeating the question, no closing offers or questions.",
      "- When it helps, say where in the document the answer is (the section, or a short quote).",
      "- If the document does not answer it, say so in one sentence, then answer from general knowledge and say that part is not from the document.",
      "- Answer in the language of the question.",
      "- Plain text only, because the answer is shown as plain text and may be read aloud: no Markdown, no ** or # marks, no tables. For a list, put each item on its own line starting with \"• \"."
    ].join("\n"),
    "Marks in the document: [Selected by the reader] is what they highlighted; when the question says \"this\", \"here\" or \"it\", it means the selection, or else the text after [The reader is here]. Use the rest of the document for background. [… left out …] marks parts not included.",
    // Only the passages that matter for this question (ask-passages.js): fewer tokens, more free answers.
    `Document "${String(title || "").slice(0, 200)}":\n${NivAskPassages.pick(String(context || "").slice(0, 60000), [question, ...(Array.isArray(history) ? history.slice(-4).filter(m => m?.role === "user").map(m => m.content) : [])].join(" "))}`
  ];
  const turns = (Array.isArray(history) ? history.slice(-6) : [])
    .filter(m => m && /^(user|assistant)$/.test(m.role))
    .map(m => ({ role: m.role, content: String(m.content).slice(0, 2000) }));
  const ask = { role: "user", content: String(question).slice(0, 2000) };
  const decide = [
    ...base,
    "Answer from the document when it holds the answer. If answering well needs outside knowledge the document lacks (a technical term or concept to explain, facts, people, events, or anything recent), reply with exactly one line: SEARCH: <a short web search query> and nothing else. Do not search when the document is enough."
  ].join("\n\n");
  const first = await runAskModel(access, [{ role: "system", content: decide }, ...turns, ask]);
  const wanted = first.match(/^\s*SEARCH:\s*(.+)$/im);
  if (!wanted) return { answer: first, sources: [] };
  // (The second call below never offers a search, so it always answers.)
  const query = wanted[1].trim().slice(0, 200);
  const sources = await searchWeb(query).catch(() => []);
  const withWeb = [
    ...base,
    sources.length
      ? "Use the document first, then these web results; cite them as [1], [2].\nWeb results:\n" + sources.map((s, i) => `[${i + 1}] ${s.title} (${s.url}): ${s.snippet}`).join("\n")
      : "The web search found nothing; answer from the document and say what is missing."
  ].join("\n\n");
  const answer = await runAskModel(access, [{ role: "system", content: withWeb }, ...turns, ask]);
  const clean = answer.replace(/^\s*SEARCH:.*$/gim, "").trim();
  return { answer: clean || "I could not find an answer to that. Try asking it another way.", sources, searched: query };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Chrome's light/dark mode, from offscreen.js, the popup or Settings (never a
  // web page). A Black or White choice in Settings still wins.
  if (message?.type === "NIV_THEME") {
    if (sender.url?.startsWith(chrome.runtime.getURL(""))) {
      onChromeTheme(message.dark).catch(error => console.warn("Niv could not set the toolbar icon", error));
    }
    return;
  }
  // Messages from Niv's toolbar panel (popup.html).
  if (message?.type?.startsWith("NIV_POPUP_") && sender.url?.startsWith(chrome.runtime.getURL("popup.html"))) {
    (async () => {
      if (message.type === "NIV_POPUP_OPEN_FILE") await chrome.tabs.create({ url: getFileReaderUrl() });
      if (message.type === "NIV_POPUP_READER_KIND") {
        return { kind: isPdfUrl(message.url) ? "pdf" : await readableFileKindForTab(message.url) };
      }
      if (message.type === "NIV_POPUP_OPEN_READER" && Number.isInteger(message.tabId)) {
        if (isPdfUrl(message.url)) await openPdfReader(message.tabId, message.url);
        else {
          const kind = await readableFileKindForTab(message.url);
          if (kind) await openFileReader(message.tabId, message.url, kind);
        }
      }
      return { ok: true };
    })().then(sendResponse).catch(error => sendResponse({ error: String(error.message || error) }));
    return true;
  }
  if (message?.type === "NIV_ASK") {
    // Only Niv's own reader pages may use the stored key.
    if (!sender.url?.startsWith(chrome.runtime.getURL(""))) return;
    // An answer can take 10-40 s. Chrome stops an idle background worker after
    // 30 s, which would drop the reply, so a cheap extension call keeps it awake.
    const awake = setInterval(() => chrome.runtime.getPlatformInfo?.().catch(() => {}), 20000);
    askAboutDocument(message).then(sendResponse)
      .catch(error => sendResponse({ error: String(error.message || error) }))
      .finally(() => clearInterval(awake));
    return true;
  }
  if (message?.type === "REGISTER_EMBEDDED_DOCS_FRAME") {
    sendResponse({ registered: registerEmbeddedDocsFrame(sender) });
    return;
  }
  if (message?.type === "START_EMBEDDED_DOCS_PLAYBACK") {
    startEmbeddedDocsPlayback(sender, message.documentUrl).then(accepted => sendResponse({ accepted }))
      .catch(error => sendResponse({ accepted: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === "CLAIM_PAGE_TTS") {
    claimPagePlayback(sender, message.instanceId).then(claimed => sendResponse({ claimed }))
      .catch(error => sendResponse({ claimed: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === "RELEASE_PAGE_TTS") {
    releasePagePlayback(sender, message.instanceId).then(() => sendResponse({ released: true }))
      .catch(error => sendResponse({ released: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === "STOP_PAGE_TTS") {
    stopClaimedPagePlayback(sender).then(() => sendResponse({ stopped: true }))
      .catch(error => sendResponse({ stopped: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === "SPEAK_PAGE_TTS") {
    speakPageChunk(sender, message).then(accepted => sendResponse({ accepted }))
      .catch(error => sendResponse({ accepted: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === "STOP_BACKGROUND_TTS") chrome.tts.stop();
  // Settings page: hear a language's voice exactly as Niv will choose it.
  if (message?.type === "PREVIEW_VOICE" && typeof message.text === "string" &&
      String(sender.url || "").startsWith(chrome.runtime.getURL("options.html"))) {
    getVoiceOptions(message.text, message.language || null, true).then(options => {
      chrome.tts.stop();
      chrome.tts.speak(message.text.slice(0, 200), options);
    }).catch(() => {});
    return false;
  }
  // Reader sidebar: read an Ask answer aloud with Niv's voice choice.
  if (message?.type === "NIV_SPEAK_ANSWER" && typeof message.text === "string" &&
      String(sender.url || "").startsWith(chrome.runtime.getURL(""))) {
    const tabId = sender.tab?.id;
    getVoiceOptions(message.text, null, true).then(options => {
      chrome.tts.stop();
      chrome.tts.speak(message.text.slice(0, 6000), { ...options, onEvent: event => {
        if (/^(end|interrupted|cancelled|error)$/.test(event.type) && Number.isInteger(tabId)) {
          chrome.tabs.sendMessage(tabId, { type: "NIV_ANSWER_DONE" }).catch(() => {});
        }
      } });
    }).catch(() => {});
    return false;
  }
  if (message?.type === "OPEN_PDF_READER" && message.url && sender.tab?.id) {
    openPdfReader(sender.tab.id, message.url);
  }
  if (message?.type === "OPEN_NATIVE_FILE" && /^(https?|file):/i.test(message.url || "") && sender.tab?.id &&
    (sender.url || "").startsWith(chrome.runtime.getURL(""))) {
    if (message.bypass) nativePdfBypassTabs.add(sender.tab.id);
    chrome.tabs.update(sender.tab.id, { url: message.url });
  }
  if (message?.type === "OPEN_NATIVE_PDF" && message.url && sender.tab?.id) {
    nativePdfBypassTabs.add(sender.tab.id);
    chrome.tabs.update(sender.tab.id, { url: message.url });
  }
  if (message?.type === "GET_GOOGLE_DOC_TEXT" && /^[A-Za-z0-9_-]+$/.test(message.docId || "")) {
    const docId = message.docId;
    const senderUrl = new URL(sender.url || sender.tab?.url || "https://invalid.local");
    if (senderUrl.hostname !== "docs.google.com" || !senderUrl.pathname.includes(`/d/${docId}/`)) {
      sendResponse({ text: "" });
      return;
    }
    const params = new URLSearchParams({ format: "txt" });
    if (/^[A-Za-z0-9_.-]+$/.test(message.tabId || "")) params.set("tab", message.tabId);
    if (/^\d+$/.test(message.authUser || "")) params.set("authuser", message.authUser);
    const account = /^\d+$/.test(message.authUser || "") ? message.authUser : "0";
    const urls = [
      `https://docs.google.com/document/d/${docId}/export?${params}`,
      `https://docs.google.com/document/u/${account}/d/${docId}/export?${params}`
    ];
    fetchGoogleDocText(urls).then(sendResponse);
    return true;
  }
});

// Try each export URL and report a specific reason when none works, so the
// page can tell the user what to do instead of a vague failure. Long
// documents can take well over 6 seconds to export.
async function fetchGoogleDocText(urls, timeout = 25000) {
  let error = "network";
  const rank = ["network", "timeout", "notfound", "signin", "forbidden"];
  const note = reason => { if (rank.indexOf(reason) > rank.indexOf(error)) error = reason; };
  for (const url of urls) {
    try {
      const response = await fetch(url, { credentials: "include", cache: "no-store", signal: AbortSignal.timeout(timeout) });
      if (!response.ok) {
        note(response.status === 403 ? "forbidden" : response.status === 401 ? "signin" : response.status === 404 ? "notfound" : "network");
        continue;
      }
      const text = await response.text();
      // A sign-in or "no access" page comes back as HTML.
      if (/^\s*</.test(text)) { note("signin"); continue; }
      return text ? { text } : { text: "", error: "empty" };
    } catch (failure) {
      const timedOut = failure?.name === "TimeoutError";
      note(timedOut ? "timeout" : "network");
      if (timedOut) break; // the other address would only double the wait
    }
  }
  return { text: "", error };
}

chrome.tabs.onRemoved.addListener(tabId => {
  embeddedDocsFrames.delete(tabId);
  const owner = pagePlaybackOwners.get(tabId);
  pagePlaybackOwners.delete(tabId);
  if (owner && samePageOwner(activePagePlaybackOwner, owner)) {
    activePageSpeech = null;
    activePagePlaybackOwner = null;
    chrome.tts.stop();
  }
});

chrome.action.onClicked.addListener(async (tab) => {
  if (tab?.id && tab.url && isPdfUrl(tab.url)) {
    await openPdfReader(tab.id, tab.url);
    return;
  }
  const fileKind = tab?.id ? await readableFileKindForTab(tab.url) : "";
  if (fileKind) {
    await openFileReader(tab.id, tab.url, fileKind);
    return;
  }
  const { ttsEnabled = false } = await chrome.storage.local.get("ttsEnabled");
  await chrome.storage.local.set({ ttsEnabled: !ttsEnabled });
});
