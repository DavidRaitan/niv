importScripts("language-utils.js");

const READ_SELECTION_MENU = "niv-read-selection";
const STOP_READING_MENU = "niv-stop-reading";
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

async function publishPagePlaybackState(tabId, active, owner = null) {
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

const SPANISH_COMMON_WORDS = new Set([
  "al", "con", "de", "del", "el", "en", "es", "esta", "este", "esto", "la",
  "las", "los", "mas", "para", "pero", "por", "se", "su", "un", "una", "y"
]);
const SPANISH_STRONG_WORDS = new Set([
  "buenas", "buenos", "como", "dias", "espanol", "gracias", "hola", "mundo",
  "noches", "porque", "puede", "puedo", "que", "quiero", "tambien", "tardes",
  "tiene", "usted", "ustedes"
]);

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
    .trim();
}

function getVoiceConfig(text, voiceMode, voiceIndex, detectedLanguage) {
  if (voiceMode === "manual") return VOICES[voiceIndex] || VOICES[0];
  const language = detectedLanguage || NivLanguage.segmentText(text)[0]?.language || "en-US";
  if (language === "he-IL") return VOICES[2];
  if (language === "es-ES") return VOICES[3];
  return VOICES[0];
}

async function getVoiceOptions(text, detectedLanguage) {
  const settings = await chrome.storage.local.get(["ttsSpeed", "ttsVoice", "ttsVoiceMode"]);
  const speed = Number.isFinite(settings.ttsSpeed) ? settings.ttsSpeed : 1;
  const voiceIndex = Number.isInteger(settings.ttsVoice) ? settings.ttsVoice : 0;
  const voiceMode = settings.ttsVoiceMode === "manual" ? "manual" : "auto";
  const config = getVoiceConfig(text, voiceMode, voiceIndex, detectedLanguage);
  const voices = await chrome.tts.getVoices();
  const wantedNames = config.matchNames.map(normalize);
  const languagePrefix = config.lang.split("-")[0].toLowerCase();
  const matchingName = voice => wantedNames.some(name => normalize(voice.voiceName).includes(name));
  const matchingLanguage = voice => (voice.lang || "").toLowerCase().startsWith(languagePrefix);
  const voice =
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

async function readSelection(text, tabId) {
  const settings = await chrome.storage.local.get(["ttsVoiceMode"]);
  const auto = settings.ttsVoiceMode !== "manual";
  const chunks = auto
    ? NivLanguage.buildAdaptiveChunks(cleanForSpeech(text), { maxLength: 2800, probeWords: 0 })
    : splitForChromeTts(text).map(textChunk => ({ text: textChunk, language: null }));
  if (!chunks.length) return;

  await stopActivePagePlayback();
  await stopPagePlayback(tabId);
  chrome.tts.stop();
  for (let index = 0; index < chunks.length; index++) {
    const options = await getVoiceOptions(chunks[index].text, chunks[index].language);
    await chrome.tts.speak(chunks[index].text, {
      ...options,
      enqueue: index > 0
    });
  }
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
    creatingOffscreenDocument = chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["CLIPBOARD"],
      justification: "Read text explicitly copied by the user for text-to-speech playback."
    }).finally(() => { creatingOffscreenDocument = null; });
  }
  await creatingOffscreenDocument;
}

async function readCopiedText() {
  await ensureOffscreenDocument();
  const response = await chrome.runtime.sendMessage({
    type: "READ_NIV_CLIPBOARD",
    target: "offscreen"
  });
  return normalizeWhitespace(response?.text || "");
}

function installContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: READ_SELECTION_MENU,
      title: "Read selected text with Niv",
      contexts: ["selection"]
    });
    chrome.contextMenus.create({
      id: STOP_READING_MENU,
      title: "Stop Niv reading",
      contexts: ["all"]
    });
  });
}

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

if (!chrome.mimeHandler && chrome.webRequest) {
  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      if (nativePdfBypassTabs.delete(details.tabId)) return;
      const contentType = getHeader(details.responseHeaders, "content-type").toLowerCase();
      if (!contentType.includes("application/pdf")) return;
      openPdfReader(details.tabId, details.url);
    },
    { urls: ["<all_urls>"], types: ["main_frame"] },
    ["responseHeaders"]
  );
}

chrome.runtime.onInstalled.addListener(installContextMenus);
chrome.runtime.onStartup.addListener(installContextMenus);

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

  if (info.menuItemId === STOP_READING_MENU) {
    chrome.tts.stop();
    stopActivePagePlayback();
    stopPagePlayback(tab?.id);
  }
});

chrome.commands.onCommand.addListener(async command => {
  if (command !== "read-copied-text") return;
  try {
    const text = await readCopiedText();
    if (text) await readSelection(text);
  } catch (error) {
    console.warn("Niv could not read copied text", error);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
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
  if (message?.type === "OPEN_PDF_READER" && message.url && sender.tab?.id) {
    openPdfReader(sender.tab.id, message.url);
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
  const { ttsEnabled = false } = await chrome.storage.local.get("ttsEnabled");
  await chrome.storage.local.set({ ttsEnabled: !ttsEnabled });
});
