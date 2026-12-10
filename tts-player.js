(function () {
  if (window.ttsPlayerInjected) return;
  window.ttsPlayerInjected = true;

  const ancestorOrigin = location.ancestorOrigins?.[0] || "";
  const isNestedFrame = window.top !== window;
  const isGoogleDocsContext =
    location.hostname === "docs.google.com" && location.pathname.startsWith("/document/");

  // Docs uses internal input/helper frames. Only the actual document frame
  // runs the reader; helper frames must not register as separate readers.
  if (isNestedFrame && ancestorOrigin === "https://docs.google.com" && !isGoogleDocsContext) return;

  /* ================= STORAGE ================= */

  const storage = {
    async get(key, fallback) {
      const res = await chrome.storage.local.get(key);
      return res[key] ?? fallback;
    },
    async set(key, value) {
      await chrome.storage.local.set({ [key]: value });
    }
  };

  function sendPlayerMessage(message, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The speech engine did not respond. Please try Play again.")), timeoutMs);
      try {
        Promise.resolve(chrome.runtime.sendMessage(message)).then(resolve, reject)
          .finally(() => clearTimeout(timer));
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  let playbackNotice = null;
  let playbackNoticeTimer = null;
  function reportPlaybackFailure(error) {
    stopPlayback();
    const detail = String(error?.message || error || "");
    const message = /context invalidated|receiving end|connection|message port/i.test(detail)
      ? "Niv was updated or disconnected. Refresh this page to reconnect the player."
      : detail || "Could not start reading. Please try Play again.";
    if (!playbackNotice?.isConnected) {
      playbackNotice = document.createElement("div");
      playbackNotice.dataset.nivIgnore = "true";
      playbackNotice.setAttribute("role", "status");
      playbackNotice.style.cssText = "position:fixed!important;bottom:24px!important;left:50%!important;transform:translateX(-50%)!important;z-index:2147483647!important;max-width:420px!important;padding:12px 16px!important;border-radius:10px!important;background:#30343b!important;color:white!important;font:14px/1.4 Arial,sans-serif!important;pointer-events:none!important";
      (document.body || document.documentElement).appendChild(playbackNotice);
    }
    playbackNotice.textContent = message;
    setDisplay(playbackNotice, "block");
    clearTimeout(playbackNoticeTimer);
    playbackNoticeTimer = setTimeout(() => setDisplay(playbackNotice, "none"), 9000);
  }

  const playbackInstanceId = crypto.randomUUID?.() ||
    `niv-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  /* ================= STATE ================= */

  let enabled = false;     // persistent on/off, driven by the toolbar icon
  let isPlaying = false;
  // Niv's own reader listens (reader-highlights.js waits for a pause before
  // the end-of-chapter card): data-niv-playing on <html> and niv:playback.
  function announcePlaying() {
    if (!document.getElementById("niv-pdf-document")) return;
    if (document.documentElement.hasAttribute("data-niv-playing") === isPlaying) return;
    document.documentElement.toggleAttribute("data-niv-playing", isPlaying);
    document.dispatchEvent(new CustomEvent("niv:playback", { detail: { playing: isPlaying } }));
  }
  let isStarting = false;
  let ownsPlaybackSession = false;
  let remotePlaybackActive = false;
  let activeClaimId = "";
  let textQueue = [];
  let currentChunk = 0;

  let speed = 1;
  let voiceIndex = 0;
  let voiceMode = "auto";

  let highlightedMarks = [];
  let highlightedWordMarks = [];
  let activeChunkMatch = null;
  // Resume spot in Niv's PDF/file reader (see RESUME below).
  const RESUME_MARGIN = 200;
  let resumeDocKey = "";
  let resumeSavedAt = 0;
  let resumeWrites = Promise.resolve();
  let answerFollow = null; // an AI answer read while the site may still be writing it
  let activeHighlightMap = null;
  let speedOpen = false;

  // Drag / position state.
  let dragging = false;
  let dragMoved = false;
  let dragOffsetX = 0;
  let dragOffsetY = 0;
  let snapEligible = false; // pointer is over the default zone during a drag

  // Generation token: every intentional cancel/restart bumps this so stale
  // browser-level TTS events cannot advance or replay the wrong chunk.
  let speakToken = 0;
  // Position tracking for highlighting so repeated phrases advance forward.
  let searchFrom = 0;      // where to start searching for the current chunk
  let lastMatchEnd = 0;    // end of the current chunk's match (feeds next chunk)
  let restartTimer = null; // debounces speed/voice restarts
  let startToken = 0;      // invalidates stale async start attempts
  let activePageSpeechRequest = null;
  let lastSelectedText = "";
  let lastSelectionStart = 0;
  let lastSelectionRoot = document.body;
  let playbackRoot = document.body;
  let playbackSourceText = "";
  let playbackSourceStart = 0;
  let activeDocsChunkSourceOffset = -1;
  let activeFollowTarget = null;
  let pointerScrollIntent = false;

  const isGoogleDocs = isGoogleDocsContext;
  const isGemini = location.hostname === "gemini.google.com";
  const isClaudeHost = /(^|\.)claude\.ai$/i.test(location.hostname);
  const isClaudeArtifactHost = /(^|\.)(claudeusercontent\.com|claude\.site|artifacts\.claude\.ai)$/i
    .test(location.hostname);
  const isClaude = isClaudeHost && !isClaudeArtifactHost;
  // Google AI answers: AI Mode ("mode") and the AI Overview on ordinary search
  // results ("overview"). Site logic lives in sites/google-ai.js.
  const googleAiKind = globalThis.NivGoogleAi?.pageKind(location) || null;
  const isGoogleAiMode = !!googleAiKind;
  // ChatGPT/Claude message markup lives in sites/chat-sites.js.
  const chatSites = globalThis.NivChatSites?.site ? globalThis.NivChatSites : null;
  const isChatGPT = !!chatSites?.isChatGPT;
  const chatSiteIgnoreSelector = chatSites?.ignoreSelector || "";
  // Answers still being written: markers, finish rule, re-anchoring.
  const answerStream = globalThis.NivAnswerStream || null;
  const answerSite = answerStream?.siteFor(location.hostname) || "other";
  const isPdfSourcePage =
    !document.getElementById("niv-pdf-document") &&
    (document.contentType === "application/pdf" || /\.pdf$/i.test(location.pathname));

  function embeddedGoogleDocsUrl(frame) {
    if (!(frame instanceof HTMLIFrameElement)) return "";
    try {
      const url = new URL(frame.src, location.href);
      return url.hostname === "docs.google.com" && url.pathname.startsWith("/document/") ? url.href : "";
    } catch (error) {
      return "";
    }
  }

  function rememberFocusedEmbeddedGoogleDoc() {
    const url = embeddedGoogleDocsUrl(document.activeElement);
    if (url) lastFocusedEmbeddedDocsUrl = url;
    return url;
  }

  async function startFocusedEmbeddedGoogleDoc() {
    if (isNestedFrame) return false;
    const documentUrl = rememberFocusedEmbeddedGoogleDoc() || lastFocusedEmbeddedDocsUrl;
    if (!documentUrl) return false;
    try {
      const result = await sendPlayerMessage({ type: "START_EMBEDDED_DOCS_PLAYBACK", documentUrl });
      return !!result?.accepted;
    } catch (error) {
      return false;
    }
  }

  document.addEventListener("focusin", event => {
    const url = embeddedGoogleDocsUrl(event.target);
    if (url) lastFocusedEmbeddedDocsUrl = url;
  }, true);
  document.addEventListener("pointerdown", event => {
    // Returning to the chat switches the shared dock back to that surface.
    // Pressing the dock itself retains the last focused embedded document.
    if (!event.target.closest?.("#niv-tts-player") && !embeddedGoogleDocsUrl(event.target)) {
      lastFocusedEmbeddedDocsUrl = "";
    }
  }, true);
  window.addEventListener("blur", () => {
    rememberFocusedEmbeddedGoogleDoc();
  }, true);
  const geminiSurfaceSelectors = [
    "model-response .model-response-text",
    "model-response message-content",
    ".model-response-text",
    "[data-message-author-role='model']",
    "[data-message-author-role='assistant']",
    "message-content"
  ];
  const claudeMessageSelectors = [
    "[data-testid='assistant-message']",
    "[data-testid^='assistant-message-']",
    "[data-is-streaming='true']",
    "[data-testid*='assistant-response' i]",
    "[data-testid*='model-response' i]"
  ];
  const claudeContentSelectors = [
    ".font-claude-response",
    "[class*='font-claude-response']"
  ];
  const claudeReadAloudSelector = [
    "button[aria-label*='read aloud' i]",
    "button[title*='read aloud' i]",
    "[data-testid*='read-aloud' i]"
  ].join(",");
  let lastFocusedEmbeddedDocsUrl = "";

  function hasGeminiSurface() {
    try {
      return geminiSurfaceSelectors.some(selector => document.querySelector(selector));
    } catch (e) {
      return false;
    }
  }

  function isClaudeArtifactDocument() {
    return isClaudeArtifactHost ||
      /\/(artifacts?|design|slides|docs)(?:\/|$)/i.test(location.pathname) ||
      !!document.querySelector?.("[data-testid*='artifact' i], [data-artifact-id]");
  }

  let frameEligibilityObserver = null;

  function isGeminiSidePanelDocument() {
    return isNestedFrame && isGemini && hasGeminiSurface();
  }

  function canRenderPlayerHere() {
    // The outer page owns the dock. Embedded Docs/artifacts keep their text
    // readers and inline controls, but never add another persistent dock.
    return !isNestedFrame || isGeminiSidePanelDocument();
  }

  function canOperateReaderHere() {
    // An embedded Google Doc supplies text and line controls, but its parent
    // page owns the persistent dock so a single player serves both surfaces.
    return canRenderPlayerHere() || isGoogleDocs || isClaudeArtifactDocument();
  }

  function watchForFrameEligibility() {
    if (frameEligibilityObserver || canOperateReaderHere()) return;
    if (!document.documentElement) return;

    frameEligibilityObserver = new MutationObserver(() => {
      if (!canOperateReaderHere()) return;
      if (frameEligibilityObserver) {
        frameEligibilityObserver.disconnect();
        frameEligibilityObserver = null;
      }
      setEnabled(enabled);
    });
    frameEligibilityObserver.observe(document.documentElement, {
      childList: true,
      subtree: true
    });

    setTimeout(() => {
      if (!frameEligibilityObserver) return;
      frameEligibilityObserver.disconnect();
      frameEligibilityObserver = null;
    }, 30000);
  }

  const voicesConfig = [
    {
      label: "Male",
      matchNames: ["alex", "daniel", "aaron", "fred", "tom", "david", "mark", "male"],
      lang: "en-US"
    },
    { label: "Samantha", matchNames: ["samantha"], lang: "en-US" },
    { label: "Hebrew", matchNames: ["carmit", "avri", "hila", "hebrew"], lang: "he-IL" },
    { label: "Monica", matchNames: ["monica"], lang: "es-ES" }
  ];

  /* ================= UI ================= */

  function setDisplay(element, value) {
    element.style.setProperty("display", value, "important");
  }

  function setPosition(element, left, top) {
    element.style.setProperty("left", left + "px", "important");
    element.style.setProperty("top", top + "px", "important");
  }

  // Page zoom changes CSS pixels, but the reader is a utility control rather
  // than page content. Preserve its physical size relative to the zoom level
  // that was active when this document loaded.
  const initialDevicePixelRatio = window.devicePixelRatio || 1;
  let uiScale = 1;

  function applyUiScaleTo(element) {
    if (!element) return;
    element.style.setProperty("transform", `scale(${uiScale})`, "important");
    element.style.setProperty("transform-origin", "top left", "important");
  }

  function applyUiScale() {
    const currentRatio = window.devicePixelRatio || initialDevicePixelRatio;
    uiScale = Math.min(2, Math.max(0.25, initialDevicePixelRatio / currentRatio));
    applyUiScaleTo(player);
    applyUiScaleTo(ghost);
    applyUiScaleTo(hoverBtn);
  }

  function visualSize(element, fallbackWidth, fallbackHeight) {
    const rect = element?.getBoundingClientRect?.();
    return {
      width: rect?.width || fallbackWidth,
      height: rect?.height || fallbackHeight
    };
  }

  const player = document.createElement("div");
  player.id = "niv-tts-player";
  Object.assign(player.style, {
    position: "fixed",
    top: "0",
    left: "0",
    width: "54px",
    background: "#1F1F1F",
    color: "#ECE9E4",
    borderRadius: "27px",
    display: "none",            // hidden until enabled
    flexDirection: "column",
    alignItems: "center",
    padding: "6px",
    gap: "4px",
    zIndex: "2147483646",
    fontFamily: "sans-serif",
    userSelect: "none",
    boxShadow: "0 0 0 1px rgba(255,255,255,.10)"
  });
  setDisplay(player, "none");

  const playBtn = document.createElement("button");
  playBtn.id = "niv-tts-play-button";
  playBtn.type = "button";
  playBtn.textContent = "▶";
  playBtn.setAttribute("aria-label", "Play");
  playBtn.title = "Play";
  // The button shows ▶ / ⏸ / … in many places; keep its spoken name in step.
  const PLAY_NAMES = { "▶": "Play", "⏸": "Pause", "…": "Starting" };
  new MutationObserver(() => {
    const name = PLAY_NAMES[playBtn.textContent] || "Play";
    if (playBtn.getAttribute("aria-label") !== name) {
      playBtn.setAttribute("aria-label", name);
      playBtn.title = name;
    }
  }).observe(playBtn, { childList: true, characterData: true, subtree: true });
  Object.assign(playBtn.style, {
    width: "34px",
    height: "34px",
    borderRadius: "50%",
    border: "none",
    background: "#444",
    color: "white",
    cursor: "pointer"
  });

  const returnBtn = document.createElement("button");
  returnBtn.id = "niv-tts-return-button";
  returnBtn.type = "button";
  returnBtn.textContent = "↩";
  returnBtn.title = "Back to currently reading text";
  returnBtn.setAttribute("aria-label", "Back to currently reading text");
  setDisplay(returnBtn, "none");

  const speedLabel = document.createElement("button");
  speedLabel.type = "button";
  speedLabel.title = "Change speed";
  speedLabel.id = "niv-tts-speed-label";
  speedLabel.style.fontSize = "12px";
  speedLabel.style.cursor = "pointer";

  const speedSlider = document.createElement("input");
  speedSlider.id = "niv-tts-speed-slider";
  speedSlider.type = "range";
  speedSlider.min = 0.25;
  speedSlider.max = 5;
  speedSlider.step = 0.05;
  speedSlider.setAttribute("aria-label", "Speed");
  speedSlider.style.display = "none";
  speedSlider.style.transform = "rotate(-90deg)";
  speedSlider.style.height = "120px";
  speedSlider.style.margin = "8px 0";
  setDisplay(speedSlider, "none");

  const voiceLabel = document.createElement("button");
  voiceLabel.type = "button";
  voiceLabel.id = "niv-tts-voice-label";
  voiceLabel.style.fontSize = "12px";
  voiceLabel.style.cursor = "pointer";

  // Subtle drag handle: faded dots tucked into the bottom corners.
  const grip = document.createElement("div");
  grip.id = "niv-tts-grip";
  Object.assign(grip.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    boxSizing: "border-box",
    padding: "0 3px",
    marginTop: "1px",
    cursor: "grab",
    lineHeight: "1"
  });
  grip.title = "Drag to move";
  for (let k = 0; k < 2; k++) {
    const dot = document.createElement("span");
    dot.textContent = "⠿";
    Object.assign(dot.style, { fontSize: "9px", color: "rgba(255,255,255,0.22)" });
    grip.appendChild(dot);
  }

  player.append(playBtn, returnBtn, speedLabel, speedSlider, voiceLabel, grip);
  // Keep focus in Google Docs when Play is clicked. Moving focus to the
  // extension button can make Docs discard its editor selection before we
  // request its copy payload. Speed and voice are buttons too now.
  for (const control of [playBtn, speedLabel, voiceLabel]) {
    control.addEventListener("mousedown", event => event.preventDefault());
  }
  const host = document.body || document.documentElement;

  const uiStyle = document.createElement("style");
  // Player look: light on a light system, near-black on a dark one (same family
  // as reader-theme.css). Colors are --niv-p-* tokens so accent.js can swap the
  // accent per mode and the theme follows prefers-color-scheme live.
  uiStyle.textContent = `
    #niv-tts-player {
      --niv-p-bg: #FFFFFF;
      --niv-p-raised: #F0F0F2;
      --niv-p-ink: #1D1D1F;
      --niv-p-line: rgb(0 0 0 / .10);
      --niv-p-hover: rgb(0 0 0 / .06);
      --niv-p-faint: rgb(0 0 0 / .28);
      --niv-p-accent: #464646;
      --niv-p-on-accent: #FFFFFF;
      --niv-p-shadow: 0 1px 2px rgb(0 0 0 / .08), 0 6px 20px rgb(0 0 0 / .12);
      box-sizing: border-box !important;
      position: fixed !important;
      top: 0 !important;
      left: 0 !important;
      width: 54px !important;
      min-width: 54px !important;
      max-width: 54px !important;
      margin: 0 !important;
      padding: 6px !important;
      gap: 4px !important;
      flex-direction: column !important;
      align-items: center !important;
      background: var(--niv-p-bg) !important;
      color: var(--niv-p-ink) !important;
      border: 0 !important;
      border-radius: 27px !important;
      font: 500 12px/1.2 -apple-system, BlinkMacSystemFont, system-ui, sans-serif !important;
      text-align: center !important;
      text-transform: none !important;
      letter-spacing: normal !important;
      box-shadow: 0 0 0 1px var(--niv-p-line), var(--niv-p-shadow) !important;
      color-scheme: light dark !important;
      isolation: isolate !important;
      z-index: 2147483646 !important;
    }
    #niv-tts-play-button,
    #niv-tts-return-button,
    #niv-tts-hover-button {
      appearance: none !important;
      -webkit-appearance: none !important;
      box-sizing: border-box !important;
      align-items: center !important;
      justify-content: center !important;
      margin: 0 !important;
      padding: 0 !important;
      text-align: center !important;
      text-decoration: none !important;
      text-transform: none !important;
      letter-spacing: normal !important;
      cursor: pointer !important;
      outline: none !important;
      background-image: none !important;
      filter: none !important;
      opacity: 1 !important;
      overflow: hidden !important;
    }
    #niv-tts-play-button::before,
    #niv-tts-play-button::after,
    #niv-tts-return-button::before,
    #niv-tts-return-button::after,
    #niv-tts-hover-button::before,
    #niv-tts-hover-button::after {
      content: none !important;
      display: none !important;
    }
    #niv-tts-play-button {
      position: static !important;
      width: 34px !important;
      min-width: 34px !important;
      max-width: 34px !important;
      height: 34px !important;
      min-height: 34px !important;
      max-height: 34px !important;
      border: 0 !important;
      border-radius: 50% !important;
      background: var(--niv-p-accent) !important;
      color: var(--niv-p-on-accent) !important;
      font: normal 16px/1 Arial, sans-serif !important;
      box-shadow: none !important;
    }
    /* Caught up with an AI answer that is still being written: a soft ring
       around Pause until the next sentence is ready ("Waiting for more…"). */
    #niv-tts-player[data-niv-waiting] #niv-tts-play-button {
      box-shadow: 0 0 0 3px var(--niv-p-bg), 0 0 0 4.5px var(--niv-p-faint) !important;
    }
    #niv-tts-return-button {
      position: static !important;
      width: 30px !important;
      min-width: 30px !important;
      max-width: 30px !important;
      height: 30px !important;
      min-height: 30px !important;
      max-height: 30px !important;
      border: 1px solid var(--niv-p-line) !important;
      border-radius: 50% !important;
      background: var(--niv-p-raised) !important;
      color: var(--niv-p-ink) !important;
      font: bold 18px/1 Arial, sans-serif !important;
      box-shadow: none !important;
    }
    #niv-tts-speed-label,
    #niv-tts-voice-label {
      appearance: none !important;
      -webkit-appearance: none !important;
      display: block !important;
      box-sizing: border-box !important;
      width: 42px !important;
      min-height: 24px !important;
      margin: 0 !important;
      padding: 3px 0 !important;
      background: transparent !important;
      color: var(--niv-p-ink) !important;
      border: 0 !important;
      border-radius: 12px !important;
      font: 600 13px/1.2 -apple-system, BlinkMacSystemFont, system-ui, sans-serif !important;
      text-align: center !important;
      text-transform: none !important;
      letter-spacing: normal !important;
      cursor: pointer !important;
      outline: none !important;
      box-shadow: none !important;
    }
    #niv-tts-speed-label:hover,
    #niv-tts-voice-label:hover { background: var(--niv-p-hover) !important; }
    #niv-tts-return-button:hover { background: color-mix(in srgb, var(--niv-p-ink) 8%, var(--niv-p-raised)) !important; }
    #niv-tts-play-button:focus-visible,
    #niv-tts-return-button:focus-visible,
    #niv-tts-speed-label:focus-visible,
    #niv-tts-voice-label:focus-visible,
    #niv-tts-speed-slider:focus-visible {
      outline: 2px solid var(--niv-p-accent) !important;
      outline-offset: 2px !important;
    }
    #niv-tts-speed-slider {
      box-sizing: border-box !important;
      width: auto !important;
      height: 120px !important;
      margin: 8px 0 !important;
      padding: 0 !important;
      border: 0 !important;
      background: transparent !important;
      accent-color: var(--niv-p-accent) !important;
      transform: rotate(-90deg) !important;
    }
    #niv-tts-grip,
    #niv-tts-grip span {
      box-sizing: border-box !important;
      background: transparent !important;
      border: 0 !important;
      text-decoration: none !important;
      text-transform: none !important;
      letter-spacing: normal !important;
    }
    #niv-tts-grip span { color: var(--niv-p-faint) !important; }
    @media (prefers-color-scheme: dark) {
      #niv-tts-player {
        --niv-p-bg: #1F1F1F;
        --niv-p-raised: #2C2C2C;
        --niv-p-ink: #ECE9E4;
        --niv-p-line: rgb(255 255 255 / .10);
        --niv-p-hover: rgb(255 255 255 / .08);
        --niv-p-faint: rgb(255 255 255 / .26);
        --niv-p-accent: #9E9E9E;
        --niv-p-on-accent: #1C1C1E;
        --niv-p-shadow: 0 2px 8px rgb(0 0 0 / .28);
      }
    }
    @media (prefers-contrast: more) {
      #niv-tts-player {
        --niv-p-line: var(--niv-p-ink);
        --niv-p-hover: color-mix(in srgb, var(--niv-p-ink) 16%, transparent);
        --niv-p-faint: color-mix(in srgb, var(--niv-p-ink) 60%, transparent);
      }
    }
    @media (prefers-reduced-transparency: reduce) {
      #niv-tts-hover-button { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }
    }
    #niv-tts-hover-button {
      position: fixed !important;
      width: 42px !important;
      min-width: 42px !important;
      max-width: 42px !important;
      height: 42px !important;
      min-height: 42px !important;
      max-height: 42px !important;
      border: 0 !important;
      border-radius: 50% !important;
      background: transparent !important;
      color: rgba(255, 255, 255, .82) !important;
      font: normal 11px/1 Arial, sans-serif !important;
      box-shadow: none !important;
      z-index: 2147483646 !important;
    }
    #niv-tts-hover-button .niv-hover-glyph {
      box-sizing: border-box !important;
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      width: 26px !important;
      height: 26px !important;
      border: 1px solid rgba(255, 255, 255, .25) !important;
      border-radius: 50% !important;
      background: rgba(70, 70, 70, .30) !important;
      color: rgba(255, 255, 255, .82) !important;
      box-shadow: 0 1px 3px rgba(0, 0, 0, .15) !important;
      pointer-events: none !important;
    }
    #niv-tts-hover-button.niv-hover-active .niv-hover-glyph {
      background: rgba(70, 70, 70, .55) !important;
      color: rgba(255, 255, 255, .95) !important;
    }
    .niv-ai-paragraph-button {
      position: fixed !important;
      box-sizing: border-box !important;
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      width: 34px !important;
      min-width: 34px !important;
      max-width: 34px !important;
      height: 34px !important;
      min-height: 34px !important;
      max-height: 34px !important;
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      border-radius: 50% !important;
      background: transparent !important;
      color: rgba(255,255,255,.92) !important;
      cursor: pointer !important;
      z-index: 2147483645 !important;
      box-shadow: none !important;
      appearance: none !important;
      -webkit-appearance: none !important;
      opacity: 0 !important;
      pointer-events: none !important;
      transition: none !important;
    }
    .niv-ai-paragraph-button.niv-ai-paragraph-button-visible {
      opacity: 1 !important;
      pointer-events: auto !important;
    }
    .niv-ai-paragraph-button > span {
      box-sizing: border-box !important;
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      width: 23px !important;
      height: 23px !important;
      border: 1px solid rgba(255,255,255,.28) !important;
      border-radius: 50% !important;
      background: rgba(55,55,55,.58) !important;
      color: rgba(255,255,255,.92) !important;
      font: normal 10px/1 Arial, sans-serif !important;
      pointer-events: none !important;
      box-shadow: 0 1px 3px rgba(0,0,0,.18) !important;
    }
    ::highlight(niv-chunk) {
      background-color: rgba(156, 163, 175, 0.35);
      color: inherit;
    }
    ::highlight(niv-word) {
      background-color: rgba(55, 65, 81, 0.92);
      color: #fff;
      text-shadow: 0 0 0.35px #fff;
    }
  `;
  host.appendChild(uiStyle);
  host.appendChild(player);

  // Ghost outline shown at the default location while dragging.
  const ghost = document.createElement("div");
  ghost.id = "niv-tts-ghost";
  Object.assign(ghost.style, {
    position: "fixed",
    display: "none",
    border: "2px dashed #4c9aff",
    borderRadius: "27px",
    background: "rgba(76,154,255,.12)",
    zIndex: "2147483645",
    pointerEvents: "none",
    boxSizing: "border-box",
    transition: "background .1s, border-color .1s"
  });
  setDisplay(ghost, "none");
  host.appendChild(ghost);

  // Reusable Spotify-style hover play button shown next to a paragraph.
  const hoverBtn = document.createElement("button");
  hoverBtn.id = "niv-tts-hover-button";
  hoverBtn.type = "button";
  const isAiSurface = isGemini || isGoogleAiMode || isClaude || isChatGPT;
  // On search results only the AI Overview gets AI paragraph buttons; the
  // ordinary results keep the generic hover button.
  const usesGenericHover = !isAiSurface || googleAiKind === "overview";
  const hoverGlyph = document.createElement("span");
  hoverGlyph.className = "niv-hover-glyph";
  hoverGlyph.textContent = "▶";
  hoverBtn.appendChild(hoverGlyph);
  hoverBtn.setAttribute("aria-label", "Read from here onward");
  Object.assign(hoverBtn.style, {
    position: "fixed",
    display: "none",
    alignItems: "center",
    justifyContent: "center",
    width: "42px",
    height: "42px",
    borderRadius: "50%",
    border: "0",
    background: "transparent",
    color: "rgba(255,255,255,0.82)",
    fontSize: "11px",
    lineHeight: "1",
    cursor: "pointer",
    zIndex: "2147483646",
    boxShadow: "none",
    backdropFilter: "blur(1px)",
    padding: "0"
  });
  setDisplay(hoverBtn, "none");
  hoverBtn.title = "Read from here onward";
  host.appendChild(hoverBtn);

  // Settings → Color (nivAccent, see accent.js) colors the player, the page
  // highlight and the ▶; Settings → Strength (nivHoverStrength) sets how strong
  // the highlight and the ▶ look. Graphite + Subtle is the default and the
  // original look, and adds no rules.
  const lookStyle = document.createElement("style");
  host.appendChild(lookStyle);
  let accentLook = accentValues(window.NivAccent?.DEFAULT_ID);

  function accentValues(id, strength) {
    return window.NivAccent?.look(id, strength) || { id: "graphite", chunk: "rgba(156, 163, 175, 0.35)",
      word: "rgba(55, 65, 81, 0.92)", wordInk: "#fff", hoverRgb: "70, 70, 70" };
  }

  async function loadHoverLook() {
    const accent = await storage.get("nivAccent", window.NivAccent?.DEFAULT_ID || "graphite");
    const strength = await storage.get("nivHoverStrength", "subtle");
    accentLook = accentValues(accent, strength);
    lookStyle.textContent = (window.NivAccent?.playerCss(accent, strength) || "") + "\n" +
      hoverLookCss(strength, accentLook.hoverRgb);
    docsReader?.setLook?.(accentLook);
  }
  applyUiScale();

  let docsReadToken = 0;
  let docsReader = null;

  function targetRect(target) {
    if (!target) return null;
    try {
      const rect = target.getBoundingClientRect();
      return rect && rect.height > 0 ? rect : null;
    } catch (_) { return null; }
  }

  function targetNode(target) {
    if (!target) return null;
    if (target.nodeType === Node.ELEMENT_NODE) return target;
    const node = target.commonAncestorContainer || target.startContainer;
    return node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  }

  function scrollOwnerFor(target) {
    let element = targetNode(target);
    while (element && element !== document.body && element !== document.documentElement) {
      const style = getComputedStyle(element);
      if (element.scrollHeight > element.clientHeight + 8 && /(auto|scroll|overlay)/.test(style.overflowY)) return element;
      element = element.parentElement;
    }
    return window;
  }

  function revealWebTarget(force = false) {
    const rect = targetRect(activeFollowTarget);
    if (!rect || (!force && !followController.isFollowing())) return false;
    const owner = scrollOwnerFor(activeFollowTarget);
    const ownerRect = owner === window
      ? { top: 0, bottom: innerHeight, height: innerHeight }
      : owner.getBoundingClientRect();
    const upper = ownerRect.top + ownerRect.height * .16;
    // Start the next smooth reveal while there is still room for roughly one
    // or two spoken sentences below the current one. Waiting until 82% made
    // conversation surfaces such as Claude feel like they were scrolling late.
    const lower = ownerRect.top + ownerRect.height * .68;
    if (!force && rect.top >= upper && rect.bottom <= lower) return true;
    followController.markProgrammatic();
    const top = rect.top - (ownerRect.top + ownerRect.height * .35);
    owner.scrollBy({ top, left: 0, behavior: "smooth" });
    return true;
  }

  function updateFollowControl(following) {
    setDisplay(returnBtn, isPlaying && !following ? "flex" : "none");
    docsReader?.setFollowing(following);
  }

  const followController = NivFollowController.create({
    isReading: () => isPlaying,
    onChange: updateFollowControl,
    onReturn: offset => isGoogleDocs
      ? docsReader?.returnToReading(offset)
      : revealWebTarget(true)
  });

  returnBtn.addEventListener("mousedown", event => event.preventDefault());
  returnBtn.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    followController.resumeFollow();
  });

  function isEditableTarget(target) {
    return !!target?.closest?.("input, textarea, select, [contenteditable='true'], [contenteditable='']");
  }
  function manualScrollIntent(event) {
    if (!isPlaying || event?.target && player.contains(event.target)) return;
    followController.suspendFollow();
  }
  function scrollKeyIntent(event) {
    if (!NivFollowController.isScrollKey(event.key, isEditableTarget(event.target))) return;
    manualScrollIntent(event);
  }
  document.addEventListener("wheel", manualScrollIntent, { capture: true, passive: true });
  document.addEventListener("touchmove", manualScrollIntent, { capture: true, passive: true });
  document.addEventListener("keydown", scrollKeyIntent, true);
  document.addEventListener("pointerdown", event => {
    pointerScrollIntent = event.button === 0 && !player.contains(event.target);
  }, true);
  document.addEventListener("pointerup", () => { pointerScrollIntent = false; }, true);
  document.addEventListener("pointercancel", () => { pointerScrollIntent = false; }, true);
  window.addEventListener("scroll", event => {
    if ((pointerScrollIntent || !followController.isProgrammaticScroll()) && !player.contains(event.target)) {
      manualScrollIntent(event);
    }
  }, true);

  docsReader = isGoogleDocs && window.NivDocsReader ? NivDocsReader({
    fetchText: readGoogleDocsExportText,
    copySelection: readGoogleDocsCopiedSelection,
    isPlaying: () => isPlaying,
    suspendFollow: () => followController.suspendFollow(),
    markProgrammaticScroll: () => followController.markProgrammatic(1200),
    stop: stopPlayback,
    start: startGoogleDocsPlayback,
    seek: absoluteOffset => {
      const offset = absoluteOffset - playbackSourceStart;
      if (offset >= 0 && offset < playbackSourceText.length) {
        followController.resumeFollow(false);
        restartFromPlaybackOffset(getWordStart(playbackSourceText, offset));
      }
    }
  }) : null;

  /* ================= LOAD SETTINGS ================= */

  const settingsReady = (async () => {
    setSpeed(await storage.get("ttsSpeed", 1));
    voiceIndex = await storage.get("ttsVoice", 0);
    voiceMode = await storage.get("ttsVoiceMode", "auto");

    if (voiceIndex < 0 || voiceIndex >= voicesConfig.length) voiceIndex = 0;
    if (voiceMode !== "auto" && voiceMode !== "manual") voiceMode = "auto";
    updateVoiceLabel();
  })().catch(reportPlaybackFailure);

  // rgb: "r, g, b" of the accent's light color (accent.js look().hoverRgb).
  function hoverLookCss(strength, rgb = "70, 70, 70") {
    const GRAPHITE = "70, 70, 70";
    // [page ▶ at rest, page ▶ under the pointer, AI answer ▶, glyph]
    const STRENGTHS = { subtle: [0.30, 0.55, 0.58, 0.82], medium: [0.60, 0.78, 0.76, 0.95], strong: [0.88, 0.96, 0.92, 1] };
    const [rest, active, ai, ink] = STRENGTHS[strength] || STRENGTHS.subtle;
    if (rgb === GRAPHITE && rest === STRENGTHS.subtle[0]) return "";
    return `#niv-tts-hover-button .niv-hover-glyph { background: rgba(${rgb}, ${rest}) !important; color: rgba(255, 255, 255, ${ink}) !important; }
    #niv-tts-hover-button.niv-hover-active .niv-hover-glyph { background: rgba(${rgb}, ${active}) !important; color: #fff !important; }
    .niv-ai-paragraph-button > span { background: rgba(${rgb}, ${ai}) !important; color: rgba(255, 255, 255, ${Math.max(ink, 0.92)}) !important; }`;
  }

  // 1×, 1.25×, 1.7×: no trailing zeros.
  function formatSpeed(value) {
    return String(Number(Number(value).toFixed(2)));
  }

  function setSpeed(nextSpeed) {
    const parsed = Number(nextSpeed);
    if (!Number.isFinite(parsed)) return false;
    const clamped = Math.min(5, Math.max(0.25, parsed));
    const changed = speed !== clamped;
    speed = clamped;
    speedLabel.textContent = formatSpeed(speed) + "×";
    speedLabel.setAttribute("aria-label", `Speed ${formatSpeed(speed)} times, change speed`);
    speedSlider.value = String(speed);
    return changed;
  }

  /* ================= ENABLE / POSITION (PERSISTENT) ================= */

  const DEFAULT_GAP = 4;    // px between the player and the right edge by default
  const SNAP_DIST = 60;     // how close to default counts as "snap to reset"

  // Default position: pinned to the right edge, vertically centered.
  function defaultPos() {
    const { width: w, height: h } = visualSize(player, 54, 160);
    return {
      left: Math.max(0, window.innerWidth - w - DEFAULT_GAP),
      top: Math.max(0, (window.innerHeight - h) / 2)
    };
  }

  // Stored position is kept as viewport fractions so it stays sensible when the
  // window is resized (responsive) and across different screens.
  let posFrac = null; // { x, y } in 0..1, or null for default

  function applyPosition() {
    const { width: w, height: h } = visualSize(player, 54, 160);
    let left, top;
    if (posFrac) {
      left = posFrac.x * window.innerWidth;
      top = posFrac.y * window.innerHeight;
    } else {
      ({ left, top } = defaultPos());
    }
    // Clamp fully inside the viewport.
    left = Math.min(Math.max(0, left), Math.max(0, window.innerWidth - w));
    top = Math.min(Math.max(0, top), Math.max(0, window.innerHeight - h));
    setPosition(player, left, top);
  }

  function shouldShowPersistentPlayer() {
    if (!enabled || !canRenderPlayerHere()) return false;
    // Niv's own reader could not read the file: there is nothing to play.
    if (document.documentElement?.dataset?.nivDocumentState === "error") return false;
    // This is the one Niv dock for the enclosing Claude page and any embedded
    // Google Doc. It must remain available before playback too, so the user
    // can start reading without first hovering an inline paragraph control.
    return true;
  }

  function updatePersistentPlayerVisibility() {
    setDisplay(player, shouldShowPersistentPlayer() ? "flex" : "none");
  }
  document.addEventListener("niv:document-ready", updatePersistentPlayerVisibility);

  function setEnabled(next) {
    enabled = next;
    docsReader?.setEnabled(enabled);
    const canOperate = canOperateReaderHere();
    updatePersistentPlayerVisibility();
    if (enabled && canOperate) {
      applyPosition();
      if (isAiSurface) refreshAiParagraphButtons();
    } else {
      if (!enabled) stopPlayback();
      hideHoverBtn();
      clearAiParagraphButtons();
    }
  }

  // Initial state from storage, then keep every tab in sync via storage events.
  (async () => {
    enabled = await storage.get("ttsEnabled", false);
    posFrac = await storage.get("ttsPos", null);
    setEnabled(enabled);
    watchForFrameEligibility();
    setAutoRead(await storage.get("ttsAutoRead", false));
    await loadHoverLook();
  })();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.ttsEnabled) setEnabled(!!changes.ttsEnabled.newValue);
    if (changes.ttsAutoRead) setAutoRead(!!changes.ttsAutoRead.newValue);
    if (changes.nivHoverStrength || changes.nivAccent) loadHoverLook().catch(() => {});
    if (changes.ttsPos) {
      posFrac = changes.ttsPos.newValue || null;
      if (enabled && !dragging) applyPosition();
    }
    let playbackSettingChanged = false;
    if (changes.ttsSpeed) playbackSettingChanged ||= setSpeed(changes.ttsSpeed.newValue);
    if (changes.ttsVoice && Number.isInteger(changes.ttsVoice.newValue)) {
      const nextVoice = changes.ttsVoice.newValue;
      if (nextVoice >= 0 && nextVoice < voicesConfig.length && nextVoice !== voiceIndex) {
        voiceIndex = nextVoice;
        playbackSettingChanged = true;
      }
    }
    if (changes.ttsVoiceMode) {
      const nextMode = changes.ttsVoiceMode.newValue === "manual" ? "manual" : "auto";
      if (nextMode !== voiceMode) {
        voiceMode = nextMode;
        playbackSettingChanged = true;
      }
    }
    if (changes.ttsVoice || changes.ttsVoiceMode) updateVoiceLabel();
    // The tab that changed the control already restarts explicitly below. Any
    // other active player must restart once so its audio matches the global UI.
    if (playbackSettingChanged && isPlaying) restartCurrentChunk();
  });

  window.addEventListener("resize", () => {
    applyUiScale();
    if (enabled) applyPosition();
  });

  // Legacy message path (still fine if something posts it); flips shared state.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "TOGGLE_PLAYER") storage.set("ttsEnabled", !enabled);
    if (msg?.type === "STOP_PLAYBACK" && msg.exceptInstanceId !== activeClaimId) {
      stopPlayback(false);
    }
    if (msg?.type === "PAGE_TTS_STATE") {
      remotePlaybackActive = !!msg.active && msg.ownerInstanceId !== activeClaimId;
      if (remotePlaybackActive && !isPlaying && !isStarting) playBtn.textContent = "⏸";
      else if (!msg.active && !isPlaying && !isStarting) playBtn.textContent = "▶";
    }
    if (msg?.type === "PAGE_TTS_EVENT") handlePageTtsEvent(msg);
    if (msg?.type === "NIV_SHORTCUT" && canOperateReaderHere()) handleShortcut(msg.action);
    if (msg?.type === "READ_DOCS_SELECTION" && docsReader && typeof msg.text === "string") {
      setEnabled(true);
      startGoogleDocsPlayback("selection", null, msg.text);
      sendResponse({ accepted: true });
    }
    if (msg?.type === "READ_EMBEDDED_DOCS_PAGE" && isGoogleDocs && docsReader) {
      setEnabled(true);
      startGoogleDocsPlayback();
      sendResponse({ accepted: true });
    }
  });

  if (isNestedFrame && isGoogleDocs) {
    chrome.runtime.sendMessage({ type: "REGISTER_EMBEDDED_DOCS_FRAME" }).catch(() => {});
  }

  /* ================= VOICES ================= */

  function updateVoiceLabel() {
    voiceLabel.textContent = voiceMode === "auto" ? "Auto" : voicesConfig[voiceIndex].label;
    voiceLabel.title = voiceMode === "auto"
      ? "Auto: Hebrew, Spanish, or English male"
      : "Voice: " + voicesConfig[voiceIndex].label;
    voiceLabel.setAttribute("aria-label", "Voice: " + voiceLabel.textContent + ", change voice");
  }

  /* ================= TEXT SPLITTING ================= */

  function splitText(text, maxLen = 300) {
    text = text.replace(/\r\n/g, "\n").replace(/\n{2,}/g, "\n");

    const chunks = [];
    let buffer = "";

    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      buffer += char;
      // A sentence ends at . ! ? followed by a space, not inside a web
      // address ("watch?v=...") or a number ("4.07").
      // language-utils.js decides real sentence ends (not "Dr.", "J.", "e.g.").
      const next = text[index + 1] || "";
      const shared = globalThis.NivLanguage;
      const isBreak = char === "\n" || (shared?.isSentenceEnd
        ? /[.!?…"'”’»)\]}]/u.test(char) && shared.isSentenceEnd(text, index)
        : ".!?".includes(char) && (!next || /\s/.test(next)));

      if (isBreak && buffer.length >= maxLen * 0.6) {
        chunks.push(buffer.trim());
        buffer = "";
      } else if (buffer.length >= maxLen) {
        const match = buffer.match(/(.+?(?:[.!?](?=\s)|\n))/);
        if (match) {
          chunks.push(match[1].trim());
          buffer = buffer.slice(match[1].length);
        }
      }
    }

    if (buffer.trim()) chunks.push(buffer.trim());
    return chunks;
  }

  function buildPlaybackQueue(text) {
    if (voiceMode !== "auto") {
      return splitText(text).map(chunk => ({ text: chunk, language: null, confidence: 1 }));
    }
    // Short, standalone probe utterances can clip or stutter an opening word
    // on some platform voices. Start with a complete natural chunk instead.
    return NivLanguage.buildAdaptiveChunks(text, { maxLength: 300, probeWords: 0 });
  }

  function normalizeWhitespace(text) {
    return (text || "").replace(/\s+/g, " ").trim();
  }

  function getSentenceRange(text, offset) {
    const safeOffset = Math.max(0, Math.min(offset, text.length));
    if (globalThis.Intl?.Segmenter) {
      const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
      let previous = { start: 0, end: text.length };
      let groupStart = null;
      for (const segment of segmenter.segment(text)) {
        // A real sentence ends before a space. "watch?v=" in a web address
        // is split by the segmenter but must stay one sentence.
        const segmentEnd = segment.index + segment.segment.length;
        if (groupStart === null) groupStart = segment.index;
        if (!/\s$/u.test(segment.segment) && segmentEnd < text.length) continue;
        // Nor after "Dr.", "J." or "e.g." (language-utils.js); a line break always ends one.
        const trailingSpace = segment.segment.match(/\s*$/u)[0];
        const lastMark = segmentEnd - trailingSpace.length - 1;
        if (globalThis.NivLanguage?.isSentenceEnd && segmentEnd < text.length && !trailingSpace.includes("\n") &&
          lastMark >= 0 && !globalThis.NivLanguage.isSentenceEnd(text, lastMark)) continue;
        const piece = text.slice(groupStart, segmentEnd);
        const start = groupStart + (piece.match(/^\s*/u)?.[0].length || 0);
        const trailing = piece.match(/\s*$/u)?.[0].length || 0;
        const end = Math.max(start, segmentEnd - trailing);
        groupStart = null;
        const current = { start, end };
        if (safeOffset <= end) return current;
        previous = current;
      }
      return previous;
    }

    let start = 0;
    const boundary = /[.!?…]+["'”’\])}]*\s+/gu;
    for (const match of text.matchAll(boundary)) {
      const nextStart = match.index + match[0].length;
      if (nextStart > safeOffset) return { start, end: nextStart - (match[0].match(/\s+$/u)?.[0].length || 0) };
      start = nextStart;
    }
    return { start, end: text.length };
  }

  function getWordStart(text, offset) {
    let position = Math.max(0, Math.min(offset, text.length));
    // A browser caret on the right half of a word can land just after its
    // last letter. Keep that word whole rather than starting at the next one.
    if (position > 0 && (position === text.length || /\s/u.test(text[position])) &&
        /[\p{L}\p{N}\p{M}]/u.test(text[position - 1])) position--;
    if (globalThis.Intl?.Segmenter) {
      for (const segment of new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)) {
        if (segment.isWordLike && position >= segment.index &&
            position < segment.index + segment.segment.length) return segment.index;
      }
    }
    // Fallback for environments without word segmentation (including marks
    // and apostrophes so Hebrew vowels and contractions stay intact).
    const words = /[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu;
    for (const match of text.matchAll(words)) {
      if (position >= match.index && position < match.index + match[0].length) return match.index;
    }
    return position;
  }

  function caretAtPoint(x, y) {
    if (document.caretPositionFromPoint) {
      const position = document.caretPositionFromPoint(x, y);
      if (position) return { node: position.offsetNode, offset: position.offset };
    }
    if (document.caretRangeFromPoint) {
      const range = document.caretRangeFromPoint(x, y);
      if (range) return { node: range.startContainer, offset: range.startOffset };
    }
    return null;
  }

  function normalizedOffsetToBoundary(root, endNode, endOffset, trimTrailing = true) {
    try {
      const range = document.createRange();
      range.selectNodeContents(root);
      range.setEnd(endNode, endOffset);
      const text = buildTextMap(range.cloneContents(), false).normText;
      return (trimTrailing ? text.trimEnd() : text).length;
    } catch (e) {
      return 0;
    }
  }

  function getSelectionDetails() {
    try {
      const selection = window.getSelection();
      const text = normalizeWhitespace(selection.toString());
      if (!text || !selection.rangeCount) return { text: "", start: 0 };
      const range = selection.getRangeAt(0);
      const startElement = range.startContainer.nodeType === Node.ELEMENT_NODE
        ? range.startContainer
        : range.startContainer.parentElement;
      const candidateRoot = startElement ? getElementReadingRoot(startElement) : document.body;
      const root = candidateRoot?.contains(range.endContainer) ? candidateRoot : document.body;
      return {
        text,
        root,
        start: normalizedOffsetToBoundary(root, range.startContainer, range.startOffset)
      };
    } catch (e) {
      return { text: "", start: 0, root: document.body };
    }
  }

  function readRootText(root) {
    if (isGoogleAiMode && root?.matches?.("[data-container-id]")) {
      return readGoogleAiResponseText(root);
    }
    return root ? buildTextMap(root, false).normText.trim() : "";
  }

  function getGeminiResponseRoots() {
    return Array.from(document.querySelectorAll("model-response message-content"))
      .filter(root => readRootText(root).length >= 2)
      .filter(root => {
        const rect = root.getBoundingClientRect?.();
        return !rect || (rect.width > 0 && rect.height > 0);
      });
  }

  function getGeminiResponseRootForElement(element) {
    if (!isGemini || !element) return null;
    return element.closest("model-response message-content");
  }

  function getClaudeResponseRoots() {
    if (!isClaude) return [];
    // Current Claude marks every answer as assistant-message; prefer that over
    // the toolbar heuristics below, which can pick a toolbar or the thread.
    const messageRoots = uniqueVisibleClaudeRoots(chatSites?.responseRoots(document) || []);
    if (messageRoots.length) return messageRoots;
    const actionRoots = getClaudeReadAloudActions()
      .map(findClaudeResponseRootFromAction)
      .filter(Boolean);
    // Claude's response-action toolbar belongs to the complete message, unlike
    // transient prose wrappers that may now be one per paragraph.
    // Some responses have no mounted action toolbar yet. Keep their prose
    // surfaces too; finding a toolbar on another message must not hide them.
    let roots = [...actionRoots];
    for (const selector of [...claudeMessageSelectors, ...claudeContentSelectors]) {
      try { roots.push(...document.querySelectorAll(selector)); }
      catch (error) {}
    }
    return uniqueVisibleClaudeRoots(roots);
  }

  function getClaudeReadAloudActions() {
    const explicit = Array.from(document.querySelectorAll(claudeReadAloudSelector));
    // Claude has changed this control's attributes more than once. Its
    // accessible name remains the dependable contract, so accept that too.
    const labelled = Array.from(document.querySelectorAll("button, [role='button']"))
      .filter(element => /read\s+aloud/i.test([
        element.getAttribute("aria-label"),
        element.getAttribute("title"),
        element.textContent
      ].filter(Boolean).join(" ")));
    return Array.from(new Set([...explicit, ...labelled]));
  }

  function uniqueVisibleClaudeRoots(roots) {
    roots = Array.from(new Set(roots))
      .filter(root => readRootText(root).length >= 2)
      .filter(root => {
        const rect = root.getBoundingClientRect?.();
        return !rect || (rect.width > 0 && rect.height > 0);
      });
    // Keep the complete message container, not its nested typography wrapper.
    return roots.filter(root => !roots.some(other => other !== root && other.contains(root)));
  }

  function findClaudeResponseRootFromAction(action) {
    const messageRoot = action.closest([
      "[data-testid*='message' i]",
      "[data-message-id]",
      "[data-message-uuid]",
      "article",
      "[role='article']"
    ].join(","));
    if (messageRoot && readRootText(messageRoot).length >= 2) return messageRoot;

    let fallback = null;
    for (let candidate = action.parentElement;
        candidate && candidate !== document.body && candidate !== document.documentElement;
        candidate = candidate.parentElement) {
      const text = readRootText(candidate);
      if (text.length < 2) continue;
      fallback ||= candidate;
      const blockCount = candidate.querySelectorAll(READABLE).length;
      if (blockCount >= 2 || text.length >= 280) return candidate;
    }
    return fallback;
  }

  function getClaudeResponseRootForElement(element) {
    if (!isClaude || !element) return null;
    // The user's own message is never an answer. Walking up from it used to
    // reach the thread container (it holds every answer's toolbar).
    const known = chatSites?.responseRootFor(element);
    if (known !== undefined) return known;
    // The clicked paragraph and the native Read aloud button share the same
    // assistant-message ancestor. Prefer that direct relationship over a
    // cached selector result, which can be a one-paragraph prose wrapper.
    const readAloudActions = getClaudeReadAloudActions();
    for (let candidate = element.parentElement;
        candidate && candidate !== document.body && candidate !== document.documentElement;
        candidate = candidate.parentElement) {
      if (candidate.querySelector?.(claudeReadAloudSelector) && readRootText(candidate).length >= 2) {
        return candidate;
      }
      if (readAloudActions.some(action => candidate.contains(action)) &&
          readRootText(candidate).length >= 2) return candidate;
    }
    const roots = getClaudeResponseRoots();
    return roots.find(root => root.contains(element)) || null;
  }

  function getChatGptResponseRoots() {
    if (!isChatGPT) return [];
    return uniqueVisibleClaudeRoots(chatSites.responseRoots(document));
  }

  function getChatGptResponseRootForElement(element) {
    if (!isChatGPT || !element) return null;
    return chatSites.responseRootFor(element) || null;
  }

  function getGoogleAiResponseRoots() {
    if (!isGoogleAiMode) return [];
    return NivGoogleAi.responseRoots(document);
  }

  function getGoogleAiResponseRootForElement(element) {
    if (!isGoogleAiMode || !element) return null;
    return NivGoogleAi.responseRootFor(element, document);
  }

  // AI Mode: the latest answer. Search results: the AI Overview, opened if it
  // is collapsed so the highlighted text stays visible.
  function getGoogleAiDefaultRoot() {
    if (!isGoogleAiMode) return null;
    const root = NivGoogleAi.preferredRoot(getGoogleAiResponseRoots(), googleAiKind);
    if (root && googleAiKind === "overview") NivGoogleAi.expandCollapsed(root);
    return root;
  }

  function readGoogleAiResponseText(root) {
    if (!root) return "";
    // UI chrome (action bar, disclaimer, screen-reader-only markers, math
    // annotations) is marked data-niv-ignore, which the text map skips.
    NivGoogleAi.prepare(root);
    return buildTextMap(root, false).normText.trim();
  }

  function getDefaultReadingRoot() {
    if (isGemini) {
      const responses = getGeminiResponseRoots();
      if (responses.length) return responses[responses.length - 1];
    }
    if (isGoogleAiMode) {
      const response = getGoogleAiDefaultRoot();
      if (response) return response;
    }
    if (isClaude || isChatGPT) {
      const responses = isClaude ? getClaudeResponseRoots() : getChatGptResponseRoots();
      if (responses.length) return chatSites?.pickDefaultRoot(responses) || responses[responses.length - 1];
    }

    const pdfRoot = document.getElementById("niv-pdf-document");
    if (pdfRoot) return pdfRoot;
    return document.querySelector("article") || document.querySelector("main") || document.body;
  }

  function getElementReadingRoot(element) {
    const geminiRoot = getGeminiResponseRootForElement(element);
    if (geminiRoot) return geminiRoot;
    const aiModeRoot = getGoogleAiResponseRootForElement(element);
    if (aiModeRoot) return aiModeRoot;
    const claudeRoot = getClaudeResponseRootForElement(element);
    if (claudeRoot) return claudeRoot;
    const chatGptRoot = getChatGptResponseRootForElement(element);
    if (chatGptRoot) return chatGptRoot;

    const pdfRoot = document.getElementById("niv-pdf-document");
    if (pdfRoot?.contains(element)) return pdfRoot;
    return element.closest("article, main") || document.body;
  }

  const siteAdapter = {
    responseRoots() {
      if (isGemini) return getGeminiResponseRoots();
      if (isGoogleAiMode) return getGoogleAiResponseRoots();
      if (isClaude) return getClaudeResponseRoots();
      if (isChatGPT) return getChatGptResponseRoots();
      return [];
    },
    responseRootFor(element) {
      return getGeminiResponseRootForElement(element) || getGoogleAiResponseRootForElement(element) ||
        getClaudeResponseRootForElement(element) || getChatGptResponseRootForElement(element);
    },
    defaultText() {
      const roots = this.responseRoots();
      const root = getGoogleAiDefaultRoot() || roots[roots.length - 1] || getDefaultReadingRoot();
      return { root, text: readRootText(root) };
    }
  };

  async function waitForPreparedDocument() {
    if (document.documentElement.dataset.nivDocumentState !== "loading") return;
    await Promise.race([
      new Promise(resolve => document.addEventListener("niv:document-ready", resolve, { once: true })),
      new Promise(resolve => setTimeout(resolve, 30000))
    ]);
  }

  async function readGoogleDocsCopiedSelection() {
    const frame = document.querySelector(".docs-texteventtarget-iframe");
    let doc;
    try {
      doc = frame?.contentDocument;
      if (!doc) return "";
      const selected = NivGeometry.normalize(doc.getSelection()?.toString());
      if (selected) return selected;
    } catch (_) { return ""; }
    // Used only when Docs reports a real visual selection. Never put a
    // marker onto the clipboard. Docs' own Copy replaces the clipboard, so
    // only copy when the user's clipboard can be saved first, and always put
    // it back (falling back to its plain text if the rich formats are refused).
    let previous, before;
    try {
      before = await navigator.clipboard.readText();
      previous = await navigator.clipboard.read().catch(() => null);
    } catch (_) { return ""; }
    let copied;
    try {
      if (!doc.execCommand("copy")) return "";
      copied = await navigator.clipboard.readText();
    } catch (_) {
      copied = "";
    } finally {
      try {
        const now = await navigator.clipboard.readText();
        if (now !== before) {
          // Put the rich formats back; if they are refused, the plain text.
          if (previous) await navigator.clipboard.write(previous).catch(() => navigator.clipboard.writeText(before));
          else await navigator.clipboard.writeText(before);
        }
      } catch (_) { /* clipboard unavailable: nothing more we can do safely */ }
    }
    // Unchanged text means Copy did nothing; never mistake an old clipboard
    // for the selection.
    return copied === before ? "" : NivGeometry.normalizeLines(copied);
  }

  // Turn the background's export result into document text, or a specific
  // reason the user can act on instead of a generic failure.
  function googleDocsExportError(reason) {
    const messages = {
      forbidden: "Google Docs would not share this document's text with Niv. The owner may have turned off downloading and copying for viewers.",
      signin: "Niv can't open this document's text. Make sure you are signed in to the Google account that can open it, then press Play again.",
      notfound: "Niv could not find this document. Reload the page and press Play again.",
      timeout: "This document took too long to load. Wait a moment and press Play again.",
      network: "Niv could not reach Google Docs. Check your internet connection and press Play again.",
      empty: "This document has no text to read yet."
    };
    return new Error(messages[reason] || "Could not read this document. Reload the page and press Play again.");
  }

  async function readGoogleDocsExportText() {
    const docId = location.pathname.match(/\/document\/(?:u\/\d+\/)?d\/([^/]+)/)?.[1];
    if (!docId) throw googleDocsExportError("notfound");
    const query = new URLSearchParams(location.search);
    let result;
    try {
      result = await chrome.runtime.sendMessage({
        type: "GET_GOOGLE_DOC_TEXT", docId,
        tabId: query.get("tab") || "",
        authUser: query.get("authuser") || location.pathname.match(/\/u\/(\d+)\//)?.[1] || ""
      });
    } catch (error) {
      throw new Error("Niv was updated or restarted. Reload this page, then press Play again.", { cause: error });
    }
    // Keep line breaks: the reader uses them for pauses and paragraph order.
    const text = String(result?.text || "");
    if (!NivGeometry.normalize(text)) throw googleDocsExportError(result?.error || "empty");
    return text;
  }

  async function startGoogleDocsPlayback(mode = "page", anchor = null, selectedText = "") {
    if (!docsReader) return;
    stopPlayback();
    const token = ++docsReadToken;
    isStarting = true;
    playBtn.textContent = "…";
    try {
      const reading = await docsReader.prepare(mode, anchor, selectedText);
      if (token !== docsReadToken) return;
      await startPlayback(reading.text, reading.start, document.body);
    } catch (error) {
      if (token !== docsReadToken) return;
      isStarting = false;
      playBtn.textContent = "▶";
      docsReader.notify(error.message || "Could not read this document. Please try again.");
    }
  }

  /* ================= HIGHLIGHT ================= */

  function unwrapMarks(marks) {
    marks.forEach(mark => {
      const parent = mark.parentNode;
      if (!parent) return;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parent.normalize(); // merge the split text nodes back together
    });
  }

  function clearWordHighlight() {
    globalThis.CSS?.highlights?.delete("niv-word");
    unwrapMarks(highlightedWordMarks);
    highlightedWordMarks = [];
  }

  function clearHighlight() {
    clearWordHighlight();
    globalThis.CSS?.highlights?.delete("niv-chunk");
    unwrapMarks(highlightedMarks);
    highlightedMarks = [];
  }

  function supportsCssHighlights() {
    return !!globalThis.CSS?.highlights && typeof globalThis.Highlight === "function";
  }

  // Build a fresh map of the page's text on each call (the DOM changes as we
  // wrap/unwrap <mark>s). Returns a per-character list of {node, offset}, a
  // whitespace-normalized string, and a map from normalized index -> char index.
  // The PDF reader marks each text change with data-niv-text-version, so a
  // book's map is built once instead of on every sentence.
  let cachedTextMap = null;
  function playbackTextMap(root = playbackRoot) {
    const version = root?.dataset?.nivTextVersion;
    if (version !== undefined && cachedTextMap?.root === root && cachedTextMap.version === version) {
      return cachedTextMap.map;
    }
    const map = buildTextMap(root);
    cachedTextMap = version !== undefined ? { root, version, map } : null;
    return map;
  }

  function buildTextMap(root = playbackRoot, includePositions = true) {
    const flatMap = [];   // one entry per raw character: { node, offset }
    let normText = "";
    const normMap = [];   // normMap[j] = index into flatMap for normalized char j
    let lastSpace = true; // collapse/trim leading whitespace
    let previousNode = null;
    const blockSelector = [
      "p", "li", "blockquote", "pre", "td", "th",
      "h1", "h2", "h3", "h4", "h5", "h6",
      "div", "section", "article", "main", "tr"
    ].join(",");

    const walker = document.createTreeWalker(root || document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (player.contains(node)) return NodeFilter.FILTER_REJECT;
        if (parent.closest([
          "#niv-tts-hover-button",
          "#niv-tts-ghost",
          "[data-niv-ignore]",
          "[hidden]",
          "[aria-hidden='true']",
          "script",
          "style",
          "noscript",
          "template",
          "button",
          "input",
          "textarea",
          "select",
          "option",
          "nav",
          "aside",
          "footer"
        ].join(",")) || (chatSiteIgnoreSelector && parent.closest(chatSiteIgnoreSelector))) {
          return NodeFilter.FILTER_REJECT;
        }
        return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });

    while (walker.nextNode()) {
      const node = walker.currentNode;
      const val = node.nodeValue;
      if (!lastSpace && previousNode) {
        const previousBlock = previousNode.parentElement?.closest(blockSelector);
        const currentBlock = node.parentElement?.closest(blockSelector);
        if (previousBlock !== currentBlock && (previousBlock || currentBlock)) {
          normText += " ";
          if (includePositions) normMap.push(flatMap.length);
          lastSpace = true;
        }
      }
      for (let i = 0; i < val.length; i++) {
        const flatIndex = flatMap.length;
        if (includePositions) flatMap.push({ node, offset: i });
        if (/\s/.test(val[i])) {
          if (!lastSpace) {
            normText += " ";
            if (includePositions) normMap.push(flatIndex);
            lastSpace = true;
          }
        } else {
          normText += val[i];
          if (includePositions) normMap.push(flatIndex);
          lastSpace = false;
        }
      }
      previousNode = node;
    }
    return { flatMap, normText, normMap };
  }

  // Find the chunk in the normalized page text, preferring a match at/after the
  // current reading position so repeated phrases advance instead of sticking.
  function findMatch(normText, needle) {
    let s = normText.indexOf(needle, searchFrom);
    if (s !== -1) return { start: s, len: needle.length };
    s = normText.indexOf(needle);                       // wrap to the start
    if (s !== -1) return { start: s, len: needle.length };

    const prefix = needle.slice(0, Math.min(40, needle.length));
    if (prefix.length >= 8) {                           // tolerate minor text diffs
      s = normText.indexOf(prefix, searchFrom);
      if (s === -1) s = normText.indexOf(prefix);
      if (s !== -1) return { start: s, len: prefix.length };
    }
    return null;
  }

  function wrapRange(node, start, end, kind = "chunk") {
    try {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      const mark = document.createElement("mark");
      mark.dataset.nivHighlight = kind;
      mark.style.backgroundColor = kind === "word" ? accentLook.word : accentLook.chunk;
      mark.style.color = kind === "word" ? accentLook.wordInk : "inherit";
      if (kind === "word") mark.style.fontWeight = "700";
      mark.style.borderRadius = kind === "word" ? "3px" : "2px";
      if (kind === "word") mark.style.boxShadow = "0 0 0 1px rgba(17, 24, 39, 0.25)";
      range.surroundContents(mark);
      cachedTextMap = null;
      if (kind === "word") highlightedWordMarks.push(mark);
      else highlightedMarks.push(mark);
      return mark;
    } catch (e) {
      return null; // range crossed an element boundary awkwardly — skip it
    }
  }

  function highlightNormalizedRange(nStart, length, kind = "chunk") {
    if (kind === "word") clearWordHighlight();
    else clearHighlight();
    const textMap = supportsCssHighlights() && activeHighlightMap
      ? activeHighlightMap
      : playbackTextMap();
    const { flatMap, normMap } = textMap;
    if (!normMap.length || nStart < 0 || nStart >= normMap.length || length <= 0) return null;

    const nEnd = Math.min(nStart + length - 1, normMap.length - 1);
    const startPoint = flatMap[normMap[nStart]];
    const endPoint = flatMap[normMap[nEnd]];
    if (supportsCssHighlights() && startPoint && endPoint) {
      const range = document.createRange();
      range.setStart(startPoint.node, startPoint.offset);
      range.setEnd(endPoint.node, endPoint.offset + 1);
      CSS.highlights.set(kind === "word" ? "niv-word" : "niv-chunk", new Highlight(range));
      activeFollowTarget = range;
      followController.setCurrentOffset(nStart);
      revealWebTarget();
      return range;
    }

    let first = null;
    let i = normMap[nStart];
    const endFlat = normMap[nEnd];
    while (i <= endFlat) {
      const node = flatMap[i].node;
      let j = i;
      while (j + 1 <= endFlat && flatMap[j + 1].node === node) j++;
      const mark = wrapRange(node, flatMap[i].offset, flatMap[j].offset + 1, kind);
      if (mark && !first) first = mark;
      i = j + 1;
    }
    if (first) {
      activeFollowTarget = first;
      followController.setCurrentOffset(nStart);
      revealWebTarget();
    }
    activeHighlightMap = null; // wrapping text nodes invalidates the cached node references
    return first;
  }

  function findChunkMatch(rawChunk) {
    const needle = rawChunk.replace(/\s+/g, " ").trim();
    if (!needle) return null;
    activeHighlightMap = playbackTextMap();
    return findMatch(activeHighlightMap.normText, needle);
  }

  let docsFlatSource = { text: null, flat: "" };
  function locateDocsChunk(rawChunk) {
    const needle = normalizeWhitespace(rawChunk);
    if (!needle || !playbackSourceText) return -1;
    // Chunks are whitespace-normalized; search the same-offset flat copy.
    if (docsFlatSource.text !== playbackSourceText) {
      docsFlatSource = { text: playbackSourceText, flat: playbackSourceText.replace(/\n/g, " ") };
    }
    const flat = docsFlatSource.flat;
    const expected = Math.max(0, searchFrom - playbackSourceStart);
    let offset = flat.indexOf(needle, Math.max(0, expected - 1));
    if (offset === -1) offset = flat.indexOf(needle);
    if (offset === -1) offset = expected;
    activeDocsChunkSourceOffset = offset;
    activeChunkMatch = { start: playbackSourceStart + offset, len: needle.length };
    lastMatchEnd = activeChunkMatch.start + activeChunkMatch.len;
    return offset;
  }

  function highlightDocsPosition(rawChunk, rawWordStart = -1, rawWordEnd = -1) {
    if (!docsReader) return;
    const offset = activeDocsChunkSourceOffset >= 0 ? activeDocsChunkSourceOffset : locateDocsChunk(rawChunk);
    if (offset < 0) return;
    const focus = offset + Math.max(0, rawWordStart);
    followController.setCurrentOffset(playbackSourceStart + focus);
    const sentence = getSentenceRange(playbackSourceText, focus);
    docsReader.highlight(
      { start: playbackSourceStart + sentence.start, end: playbackSourceStart + sentence.end },
      rawWordStart >= 0 ? { start: playbackSourceStart + offset + rawWordStart, end: playbackSourceStart + offset + rawWordEnd } : null
    );
  }

  function highlightChunk(rawChunk) {
    // Docs paints the editor separately from its accessible input. Use
    // document-position overlays instead of wrapping its virtualized DOM.
    if (isGoogleDocs) {
      clearHighlight();
      locateDocsChunk(rawChunk);
      highlightDocsPosition(rawChunk);
      return;
    }
    const needle = rawChunk.replace(/\s+/g, " ").trim();
    if (!needle) return;

    activeHighlightMap = playbackTextMap();
    const match = findMatch(activeHighlightMap.normText, needle);
    activeChunkMatch = match;
    if (!match) {
      clearHighlight();
      lastMatchEnd = searchFrom;
      return;
    }

    lastMatchEnd = match.start + match.len; // next chunk searches from here
    highlightNormalizedRange(match.start, match.len);
  }

  /* ================= TTS CORE ================= */

  // Strip characters that the speech engine reads aloud by name (quotation
  // marks of every style, Hebrew geresh/gershayim, and other stray symbols).
  // The highlight still uses the original text — only the spoken audio is cleaned.
  // A web address is spoken as its site name only ("youtube.com"), never
  // letter by letter. Returns the site name's position inside the address,
  // so the word highlight lands on that part of the link.
  const SPEECH_URL = /(?:https?:\/\/|www\.)[^\s<>"]*[^\s<>".,;:!?)\]}'’”]/giy;
  function speakableUrlAt(text, index) {
    if (index > 0 && !/[\s(\[{<"'“‘]/.test(text[index - 1])) return null;
    SPEECH_URL.lastIndex = index;
    const match = SPEECH_URL.exec(text);
    if (!match) return null;
    const url = match[0];
    const hostStart = url.replace(/^(?:https?:\/\/)?(?:www\.)?/i, "").length;
    const offset = url.length - hostStart;
    const host = url.slice(offset).split(/[\/?#:]/)[0];
    if (!host) return null;
    return { end: index + url.length, hostStart: index + offset, host };
  }

  function buildSpeechProjection(text) {
    const normalized = text.replace(/\s+/g, " ").trim();
    const spokenChars = [];
    const spokenToRaw = [];
    let lastWasSpace = true;

    for (let rawIndex = 0; rawIndex < normalized.length; rawIndex++) {
      const url = /[hw]/i.test(normalized[rawIndex]) ? speakableUrlAt(normalized, rawIndex) : null;
      if (url) {
        for (let offset = 0; offset < url.host.length; offset++) {
          spokenChars.push(url.host[offset]);
          spokenToRaw.push(url.hostStart + offset);
        }
        lastWasSpace = false;
        rawIndex = url.end - 1;
        continue;
      }
      const rawChar = normalized[rawIndex];
      if (/["'“”„‟‘’‛«»‹›′″׳״`]/.test(rawChar)) continue;
      const char = /[*_#~|^§¶•]/.test(rawChar) ? " " : rawChar;
      if (/\s/.test(char)) {
        if (!lastWasSpace) {
          spokenChars.push(" ");
          spokenToRaw.push(rawIndex);
          lastWasSpace = true;
        }
      } else {
        // "word ." (common in PDF text) can be read aloud as "dot": keep the mark on its word.
        if (/[.,;:!?…]/.test(char) && lastWasSpace && spokenChars.length) {
          spokenChars.pop();
          spokenToRaw.pop();
        }
        spokenChars.push(char);
        spokenToRaw.push(rawIndex);
        lastWasSpace = false;
      }
    }

    if (spokenChars[spokenChars.length - 1] === " ") {
      spokenChars.pop();
      spokenToRaw.pop();
    }
    return { spoken: spokenChars.join(""), spokenToRaw };
  }

  function getBoundaryWordRange(spoken, charIndex, charLength) {
    const safeIndex = Math.max(0, Math.min(Number(charIndex) || 0, spoken.length));
    const tail = spoken.slice(safeIndex);
    const match = tail.match(/[\p{L}\p{M}\p{N}]+(?:[’'\-][\p{L}\p{M}\p{N}]+)*/u);
    if (!match) return null;
    const start = safeIndex + (match.index || 0);
    const engineLength = Number(charLength) || 0;
    const length = engineLength > 0 && match.index === 0
      ? Math.min(engineLength, match[0].length)
      : match[0].length;
    return { start, length };
  }

  function highlightBoundaryWord(rawChunk, projection, charIndex, charLength) {
    if (isGoogleDocs) {
      const word = getBoundaryWordRange(projection.spoken, charIndex, charLength);
      if (!word) return;
      const rawStart = projection.spokenToRaw[word.start];
      const rawEnd = projection.spokenToRaw[word.start + word.length - 1];
      if (!Number.isInteger(rawStart) || !Number.isInteger(rawEnd)) return;
      if (activeDocsChunkSourceOffset < 0) locateDocsChunk(rawChunk);
      highlightDocsPosition(rawChunk, rawStart, rawEnd + 1);
      return;
    }
    if (!activeChunkMatch) {
      activeChunkMatch = findChunkMatch(rawChunk);
      if (!activeChunkMatch) return;
      lastMatchEnd = activeChunkMatch.start + activeChunkMatch.len;
      // A boundary can arrive before the initial animation frame. Establish
      // the sentence layer now so the moving word remains visibly inside it.
      highlightNormalizedRange(activeChunkMatch.start, activeChunkMatch.len, "chunk");
    }

    const word = getBoundaryWordRange(projection.spoken, charIndex, charLength);
    if (!word) return;
    const rawStart = projection.spokenToRaw[word.start];
    const rawEnd = projection.spokenToRaw[word.start + word.length - 1];
    if (!Number.isInteger(rawStart) || !Number.isInteger(rawEnd)) return;
    if (rawStart >= activeChunkMatch.len) return;
    const visibleRawEnd = Math.min(rawEnd, activeChunkMatch.len - 1);
    highlightNormalizedRange(
      activeChunkMatch.start + rawStart,
      visibleRawEnd - rawStart + 1,
      "word"
    );
  }

  async function claimPlaybackSession(claimId) {
    activeClaimId = claimId;
    try {
      const response = await sendPlayerMessage({
        type: "CLAIM_PAGE_TTS",
        instanceId: claimId
      });
      if (activeClaimId === claimId) ownsPlaybackSession = !!response?.claimed;
      if (!response?.claimed) throw new Error(response?.error || "Could not connect to the speech engine. Please try Play again.");
    } catch (error) {
      if (activeClaimId === claimId) ownsPlaybackSession = false;
      throw error;
    }
  }

  function releasePlaybackSession() {
    const claimId = activeClaimId;
    const wasOwner = ownsPlaybackSession;
    ownsPlaybackSession = false;
    activeClaimId = "";
    if (!wasOwner || !claimId) return;
    try {
      chrome.runtime.sendMessage({
        type: "RELEASE_PAGE_TTS",
        instanceId: claimId
      }).catch(() => {});
    } catch (error) {
    }
  }

  async function stopRemotePlayback() {
    remotePlaybackActive = false;
    try {
      const result = await sendPlayerMessage({ type: "STOP_PAGE_TTS" });
      if (!result?.stopped) throw new Error(result?.error || "Could not stop reading. Please try again.");
    } catch (error) {
      reportPlaybackFailure(error);
    }
    if (!isPlaying && !isStarting) playBtn.textContent = "▶";
  }

  function stopPlayback(notifyOwner = true) {
    if (resumeDocKey && isPlaying) rememberReadingSpot(true);
    resumeDocKey = "";
    docsReadToken++;
    docsReader?.clear();
    isStarting = false;
    isPlaying = false; announcePlaying();
    updatePersistentPlayerVisibility();
    followController.reset();
    setDisplay(returnBtn, "none");
    startToken++;               // cancel any in-flight startup pipeline
    speakToken++;                // invalidate any in-flight browser TTS events
    clearTimeout(restartTimer);
    restartTimer = null;
    activePageSpeechRequest = null;
    if (notifyOwner) releasePlaybackSession();
    else {
      ownsPlaybackSession = false;
      activeClaimId = "";
    }
    playBtn.textContent = "▶";
    activeChunkMatch = null;
    activeHighlightMap = null;
    activeDocsChunkSourceOffset = -1;
    activeFollowTarget = null;
    endAnswerFollow();
    clearHighlight();
  }

  function advance() {
    searchFrom = lastMatchEnd;   // move the highlight cursor past this chunk
    currentChunk++;
    speakCurrentChunk();
  }

  function handlePageTtsEvent(message) {
    const request = activePageSpeechRequest;
    if (!request || message.requestId !== request.requestId ||
        request.token !== speakToken || !isPlaying) return;

    if (message.eventType === "start") {
      request.started = true;
      return;
    }
    if (message.eventType === "word") {
      request.receivedWordBoundary = true;
      highlightBoundaryWord(
        request.chunk,
        request.projection,
        message.charIndex,
        message.length
      );
      return;
    }
    if (message.eventType === "end") {
      activePageSpeechRequest = null;
      advance();
      return;
    }
    if (["error", "interrupted", "cancelled"].includes(message.eventType)) {
      // Never replay a submitted sentence automatically. In a hidden tab that
      // is exactly what turns a transient engine interruption into a loop.
      activePageSpeechRequest = null;
      if (message.eventType === "error") {
        reportPlaybackFailure(new Error(message.errorMessage || "The speech engine stopped unexpectedly. Please try Play again."));
      } else stopPlayback();
    }
  }

  /* ---- Following an AI answer that is still being written ---- */
  // Play on an AI answer reads its complete sentences, then keeps reading as
  // the site writes more. When playback catches up it waits quietly (the
  // player shows "Waiting for more…") and goes on as soon as the next sentence
  // is complete. It ends once the site's markers have cleared and the text has
  // been still for a grace period (sites/answer-stream.js). A MutationObserver
  // on the answer wakes the wait at once; a slow check runs only while
  // waiting, for markers outside the answer such as the stop button. Pause,
  // Stop, another Play or a new page end it (stopPlayback).
  const FOLLOW_CHECK_MS = 500;

  function isFollowableAnswer(root) {
    return !!answerStream && isAiSurface && !!root?.isConnected &&
      root !== document.body && root !== document.documentElement;
  }

  // The newest answer on the page: only it can own the composer's stop button.
  function isLatestAnswer(answer) {
    let all = [];
    try {
      all = isGemini ? Array.from(document.querySelectorAll("model-response message-content"))
        : chatSites ? chatSites.responseRoots(document) : siteAdapter.responseRoots();
    } catch (error) {}
    const last = all[all.length - 1];
    return !last || last === answer || answer.contains(last) || last.contains(answer);
  }

  function answerSignal(answer) {
    return answerStream.signal(answer, { site: answerSite, latest: () => isLatestAnswer(answer) });
  }

  function observeAnswer(follow) {
    follow.observer?.disconnect();
    follow.observer = new MutationObserver(() => {
      follow.mutatedAt = Date.now();
      if (follow.waiting) scheduleFollowCheck(follow, 60);
    });
    follow.observer.observe(follow.answer, { childList: true, subtree: true, characterData: true });
    // The site may swap the whole answer element: watch its parent's children too.
    if (follow.answer.parentElement) follow.observer.observe(follow.answer.parentElement, { childList: true });
  }

  // Returns true when the answer already looks finished (read it whole).
  function startAnswerFollow(answer) {
    endAnswerFollow();
    const now = Date.now();
    const text = readRootText(answer);
    const settled = answerSignal(answer) !== "on" && answerStream.endsSentence(text);
    answerFollow = {
      answer, text, mutatedAt: 0, waiting: false, timer: 0, due: 0, observer: null,
      // A finished answer counts as long still; otherwise stillness starts now.
      changedAt: settled ? now - answerStream.QUIET_MS : now
    };
    observeAnswer(answerFollow);
    return settled;
  }

  function endAnswerFollow() {
    const follow = answerFollow;
    answerFollow = null;
    if (follow) {
      follow.observer?.disconnect();
      clearTimeout(follow.timer);
    }
    setFollowWaiting(false);
  }

  function setFollowWaiting(waiting) {
    if (answerFollow) answerFollow.waiting = waiting;
    if (player.hasAttribute("data-niv-waiting") === waiting) return;
    player.toggleAttribute("data-niv-waiting", waiting);
    playBtn.title = waiting ? "Waiting for more…" : playBtn.getAttribute("aria-label") || "Play";
  }

  function scheduleFollowCheck(follow, delay) {
    if (answerFollow !== follow || !follow.waiting) return;
    const due = Date.now() + delay;
    if (follow.timer && follow.due <= due) return;
    clearTimeout(follow.timer);
    follow.due = due;
    const token = speakToken;
    follow.timer = setTimeout(() => {
      follow.timer = 0;
      if (answerFollow === follow && follow.waiting && token === speakToken && isPlaying) speakCurrentChunk();
    }, delay);
  }

  // The queue ran out: queue the sentences written since, wait for them, or
  // report the answer finished (false).
  function continueAnswer() {
    const follow = answerFollow;
    if (!follow || !isPlaying) return false;
    const now = Date.now();
    if (!follow.answer.isConnected) {
      // Re-rendered as a new element: find it again by the text being read.
      const answers = siteAdapter.responseRoots();
      const moved = answerStream.findMovedAnswer(answers, playbackSourceText, readRootText) ||
        (!playbackSourceText && answers.length ? { answer: answers[answers.length - 1], start: 0 } : null);
      if (!moved) return false;   // another chat or page: following ends
      follow.answer = playbackRoot = moved.answer;
      playbackSourceStart = moved.start;
      follow.mutatedAt = now;
      observeAnswer(follow);
    }
    const text = readRootText(follow.answer);
    if (text !== follow.text) {
      follow.text = text;
      follow.changedAt = follow.mutatedAt > follow.changedAt ? follow.mutatedAt : now;
    }
    const state = answerSignal(follow.answer);
    const stillMs = now - follow.changedAt;
    const finished = answerStream.isFinished(state, stillMs);
    const plan = answerStream.planNext(text, playbackSourceStart, playbackSourceText, finished);
    playbackSourceStart = plan.start;
    playbackSourceText = plan.read;
    queuedEnd = playbackSourceText.length;
    const queue = plan.next ? buildPlaybackQueue(plan.next) : [];
    if (queue.length) {
      textQueue = queue;
      currentChunk = 0;
      // Highlighting searches on from where the new text starts.
      searchFrom = lastMatchEnd = Math.max(0, plan.start + plan.at - 1);
      setFollowWaiting(false);
      speakCurrentChunk();
      return true;
    }
    if (finished || answerStream.isStalled(state, stillMs)) return false;
    // Caught up with the writing: wait quietly for the next complete sentence.
    setFollowWaiting(true);
    scheduleFollowCheck(follow, Math.max(50, Math.min(FOLLOW_CHECK_MS, answerStream.finishIn(state, stillMs))));
    return true;
  }

  // A whole book is one long text. Chunking it at once blocked the page for
  // seconds, so the queue holds one window of sentences at a time.
  const QUEUE_WINDOW = 6000;
  let queuedEnd = 0;
  let followDocumentGrowth = false;
  let growthWaitStarted = 0;

  function queueWindow(from) {
    const text = playbackSourceText;
    while (from < text.length && /\s/.test(text[from])) from++;
    let end = text.length;
    if (text.length - from > QUEUE_WINDOW * 1.5) {
      const found = NivLanguage.findSentenceEnd?.(text.slice(0, from + QUEUE_WINDOW * 2), from + QUEUE_WINDOW) ?? -1;
      const space = text.indexOf(" ", from + QUEUE_WINDOW);
      end = found > 0 ? found : (space > 0 ? space : text.length);
    }
    queuedEnd = end;
    return from < end ? buildPlaybackQueue(text.slice(from, end)) : [];
  }

  // Next window of the same text, or, in the PDF reader, text that was
  // extracted after Play was pressed.
  function continueQueueWindow() {
    if (!playbackSourceText) return false;
    if (queuedEnd < playbackSourceText.length) {
      const queue = queueWindow(queuedEnd);
      if (queue.length) {
        textQueue = queue;
        currentChunk = 0;
        speakCurrentChunk();
        return true;
      }
    }
    if (!followDocumentGrowth || !playbackRoot?.isConnected) return false;
    const grown = readRootText(playbackRoot).slice(playbackSourceStart).trim();
    if (grown.length > playbackSourceText.length && grown.startsWith(playbackSourceText.slice(0, 200))) {
      playbackSourceText = grown;
      growthWaitStarted = 0;
      return continueQueueWindow();
    }
    if (document.documentElement.dataset.nivDocumentState !== "partial") return false;
    growthWaitStarted ||= Date.now();
    if (Date.now() - growthWaitStarted > 60000) return false;
    const token = speakToken;
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => { if (token === speakToken && isPlaying) speakCurrentChunk(); }, 400);
    return true;
  }

  function speakCurrentChunk() {
    if (!isPlaying) return;
    if (currentChunk >= textQueue.length) {
      if (!continueQueueWindow() && !continueAnswer()) {
        writeResumeSpot(resumeDocKey, null);
        resumeDocKey = "";
        stopPlayback();
      }
      return;
    }
    rememberReadingSpot();

    const queueItem = textQueue[currentChunk];
    const chunk = queueItem.text;

    const projection = buildSpeechProjection(chunk);
    const spoken = projection.spoken;
    if (!spoken) {
      highlightChunk(chunk);
      advance();
      return;
    } // nothing speakable (e.g. only quotes)

    const myToken = ++speakToken;
    const requestId = `${activeClaimId}:${myToken}:${currentChunk}`;
    activeChunkMatch = null;
    activeHighlightMap = null;
    activeDocsChunkSourceOffset = -1;
    activePageSpeechRequest = {
      requestId,
      token: myToken,
      chunk,
      projection,
      started: false,
      receivedWordBoundary: false
    };

    sendPlayerMessage({
      type: "SPEAK_PAGE_TTS",
      instanceId: activeClaimId,
      requestId,
      text: spoken,
      language: queueItem.language
    }).then(response => {
      if (myToken !== speakToken || !isPlaying || requestId !== activePageSpeechRequest?.requestId) return;
      if (!response?.accepted) reportPlaybackFailure(new Error(response?.error || "The speech engine could not start reading. Please try Play again."));
    }).catch(error => {
      if (myToken === speakToken && isPlaying && requestId === activePageSpeechRequest?.requestId) reportPlaybackFailure(error);
    });

    // Highlight after speech starts so long pages don't delay first audio.
    requestAnimationFrame(() => {
      if (myToken !== speakToken || !isPlaying) return;
      if (!activePageSpeechRequest?.receivedWordBoundary) highlightChunk(chunk);
    });
  }

  // Re-speak the current chunk after a setting change. The request token makes
  // the old browser-level event stream stale before the replacement is sent.
  function restartCurrentChunk() {
    if (!isPlaying) return;
    speakToken++;
    activePageSpeechRequest = null;
    clearTimeout(restartTimer);
    restartTimer = setTimeout(speakCurrentChunk, 80);
  }

  function restartFromPlaybackOffset(sourceOffset) {
    const whitespace = playbackSourceText.slice(sourceOffset).match(/^\s*/u)?.[0].length || 0;
    const adjustedOffset = sourceOffset + whitespace;
    const previousEnd = queuedEnd;
    const nextQueue = queueWindow(adjustedOffset);
    if (!nextQueue.length) {
      queuedEnd = previousEnd;
      return;
    }

    startToken++;
    speakToken++;
    activePageSpeechRequest = null;
    clearTimeout(restartTimer);
    restartTimer = null;
    clearHighlight();

    textQueue = nextQueue;
    currentChunk = 0;
    searchFrom = playbackSourceStart + adjustedOffset;
    lastMatchEnd = searchFrom;
    activeChunkMatch = null;
    activeHighlightMap = null;
    isPlaying = true; announcePlaying();
    updatePersistentPlayerVisibility();
    followController.reset();
    docsReader?.setFollowing(true);
    playBtn.textContent = "⏸";
    activeDocsChunkSourceOffset = -1;
    const token = speakToken;
    restartTimer = setTimeout(() => { if (token === speakToken && isPlaying) speakCurrentChunk(); }, 30);
  }

  function seekToClickedWord(event) {
    if (!isPlaying || isGoogleDocs || !playbackSourceText || !playbackRoot?.isConnected) return;
    if (event.defaultPrevented || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : event.target?.parentElement;
    if (!target || !playbackRoot.contains(target)) return;
    if (target.closest([
      "#niv-tts-player",
      "#niv-tts-hover-button",
      "#niv-docs-paragraph-button",
      ".niv-ai-paragraph-button",
      "[data-niv-ignore]",
      "a",
      "button",
      "input",
      "textarea",
      "select",
      "summary"
    ].join(","))) return;
    if (normalizeWhitespace(window.getSelection?.().toString())) return;
    // Clicking a skipped code block or citation (to copy it) must not seek.
    if (chatSiteIgnoreSelector && target.closest(chatSiteIgnoreSelector)) return;

    const caret = caretAtPoint(event.clientX, event.clientY);
    const clickedBlock = target.closest(`${READABLE}, h1, h2, h3, h4, h5, h6, [role='heading']`);
    let absoluteOffset = null;
    if (caret && playbackRoot.contains(caret.node)) {
      absoluteOffset = normalizedOffsetToBoundary(playbackRoot, caret.node, caret.offset, false);
    } else if (clickedBlock && playbackRoot.contains(clickedBlock)) {
      // In paragraph padding there is no clicked word. Use its last word
      // instead of rewinding to the beginning of a sentence.
      const blockStart = normalizedOffsetBeforeElement(clickedBlock, playbackRoot);
      const blockText = readRootText(clickedBlock);
      absoluteOffset = blockStart + (blockStart > 0 ? 1 : 0) + getWordStart(blockText, blockText.length);
    }
    if (!Number.isInteger(absoluteOffset)) return;
    const localOffset = absoluteOffset - playbackSourceStart;
    if (localOffset < 0 || localOffset > playbackSourceText.length) return;
    followController.resumeFollow(false);
    restartFromPlaybackOffset(getWordStart(playbackSourceText, localOffset));
  }

  document.addEventListener("click", seekToClickedWord, true);

  // Read the whole page text, excluding the player's own labels.
  async function readPageText() {
    await waitForPreparedDocument();

    if (isGoogleDocs) {
      const exportedText = await readGoogleDocsExportText().catch(() => "");
      if (exportedText) return { text: NivGeometry.normalizeLines(NivGeometry.cleanDocsExport(exportedText)), root: document.body };

      // Modern Docs paints text into virtualized canvases. Its DOM only holds
      // fragments near the cursor/viewport, so treating it as the document is
      // what caused short, random, or letter-by-letter playback.
      return { text: "", root: document.body };
    }

    if (isGemini || isGoogleAiMode) {
      return siteAdapter.defaultText();
    }

    const root = getDefaultReadingRoot();
    return { text: readRootText(root), root };
  }

  async function startPlayback(text, startFromNorm = 0, root = document.body, followStream = false) {
    stopPlayback();
    const myStart = ++startToken;
    // An AI answer may still be being written: read its complete sentences
    // now and the rest as it arrives (see "Following an AI answer" above).
    if (followStream && isFollowableAnswer(root) && !startAnswerFollow(root)) {
      text = normalizeWhitespace(text);
      text = text.slice(0, answerStream.readyEnd(text));
    }
    isStarting = true;
    updatePersistentPlayerVisibility();
    playBtn.textContent = "…";

    // Settings are stored once and the extension-level engine resolves its own
    // voices in the background, independent of this tab's visibility.
    await settingsReady;
    if (myStart !== startToken) return;

    // Docs keeps paragraph breaks (same offsets as normalizeWhitespace) so
    // headings, list items and table cells are spoken as separate sentences.
    playbackSourceText = isGoogleDocs ? NivGeometry.normalizeLines(text) : normalizeWhitespace(text);
    playbackSourceStart = startFromNorm;
    followDocumentGrowth = !!followStream && root?.id === "niv-pdf-document";
    growthWaitStarted = 0;
    textQueue = queueWindow(0);
    // Following an answer with no complete sentence yet: start by waiting.
    if (!textQueue.length && !answerFollow) {
      isStarting = false;
      isPlaying = false; announcePlaying();
      updatePersistentPlayerVisibility();
      playBtn.textContent = "▶";
      throw new Error("No readable text was found here. Select the text you want, then press Play.");
    }
    currentChunk = 0;
    playbackRoot = root?.isConnected ? root : document.body;
    resumeDocKey = readerDocumentKey(playbackRoot);
    resumeSavedAt = Date.now();
    searchFrom = startFromNorm;
    lastMatchEnd = startFromNorm;
    const claimId = `${playbackInstanceId}:${myStart}`;
    try {
      await claimPlaybackSession(claimId);
    } catch (error) {
      // A failed request from an already-cancelled start must not reset a
      // newer session that the user has since started.
      if (myStart !== startToken) return;
      throw error;
    }
    if (myStart !== startToken) {
      if (activeClaimId === claimId) releasePlaybackSession();
      return;
    }
    isStarting = false;
    isPlaying = true; announcePlaying();
    updatePersistentPlayerVisibility();
    followController.reset();
    docsReader?.setFollowing(true);
    playBtn.textContent = "⏸";

    speakCurrentChunk();
  }

  function collectTextFromElement(el, root) {
    if (root === el) return readRootText(root);
    // Read the actual response suffix, including headings, bold-only blocks,
    // and text between paragraphs. Rebuilding from p/li nodes drops those
    // runs and makes speech offsets disagree with the highlighting map.
    const from = document.createRange();
    from.selectNodeContents(root);
    try {
      from.setStartBefore(el);
    } catch (e) {
      return readRootText(root);
    }
    if (isGoogleAiMode) NivGoogleAi.prepare(root);
    return buildTextMap(from.cloneContents(), false).normText.trim();
  }

  function normalizedOffsetBeforeElement(el, root) {
    if (root === el) return 0;
    const range = document.createRange();
    range.selectNodeContents(root);
    try {
      range.setEndBefore(el);
    } catch (e) {
      return 0;
    }
    return buildTextMap(range.cloneContents(), false).normText.trimEnd().length;
  }

  // Play from a specific paragraph/element to the end of the page.
  async function playFromElement(el) {
    if (isPlaying) stopPlayback();

    let root = getElementReadingRoot(el);
    if (!root?.contains?.(el)) root = el.closest?.("article, main") || document.body;
    const text = collectTextFromElement(el, root);
    if (!text || !text.trim()) return;
    const startFromNorm = normalizedOffsetBeforeElement(el, root);

    // Fast start for paragraph-play: avoid the extra full-page pre-scan and keep
    // voice wait tiny so audio begins quickly from the hover play button.
    await startPlayback(text, startFromNorm, root, true);
  }

  /* ================= CONTROLS ================= */

  playBtn.addEventListener("mousedown", event => event.preventDefault());
  async function handlePlayClick() {
    // A line-start can still be preparing text or voices while `isPlaying` is
    // false. In that phase Pause must cancel, never start another read.
    if (remotePlaybackActive && !isStarting && !isPlaying) {
      await stopRemotePlayback();
      return;
    }
    if (isStarting || isPlaying) {
      const wasPreparing = isStarting;
      stopPlayback();
      if (wasPreparing) await stopRemotePlayback();
      return;
    }
    // Mark preparation before the first await. A second click can cancel even
    // while the page or embedded Doc is still retrieving its text.
    isStarting = true;
    const preparation = ++startToken;
    playBtn.textContent = "…";
    const embeddedStarted = await startFocusedEmbeddedGoogleDoc();
    if (preparation !== startToken) return;
    if (embeddedStarted) {
      isStarting = false;
      remotePlaybackActive = true;
      playBtn.textContent = "⏸";
      return;
    }
    if (isGoogleDocs) {
      await startGoogleDocsPlayback();
      return;
    }
    if (isPdfSourcePage) {
      playBtn.textContent = "…";
      await chrome.runtime.sendMessage({ type: "OPEN_PDF_READER", url: location.href }).catch(() => {});
      if (preparation !== startToken) return;
      isStarting = false;
      playBtn.textContent = "▶";
      return;
    }
    const currentSelection = getSelectionDetails();
    const selection = currentSelection.text || lastSelectedText;
    const selectionStart = currentSelection.text ? currentSelection.start : lastSelectionStart;
    const selectionRoot = currentSelection.text ? currentSelection.root : lastSelectionRoot;
    const useSelection = !!selection;
    if (useSelection) {
      await startPlayback(selection, selectionStart, selectionRoot);
      return;
    }

    const page = await readPageText();
    if (preparation !== startToken) return;
    const resume = await resumeStartFor(page);
    if (preparation !== startToken) return;
    await startPlayback(resume ? resume.text : page.text, resume ? resume.start : 0, page.root, true);
  }

  playBtn.onclick = event => {
    event.preventDefault();
    event.stopPropagation();
    handlePlayClick().catch(reportPlaybackFailure);
  };

  /* ---- KEYBOARD SHORTCUTS (chrome://extensions/shortcuts, none by default) ---- */

  // Previous: back to the start of this sentence, or to the one before when
  // it has only just started (like a music player). Next: the next sentence.
  function skipSentence(direction) {
    if (!isPlaying || !playbackSourceText) return;
    const text = playbackSourceText;
    const current = Math.max(0, Math.min(followController.getCurrentOffset() - playbackSourceStart, text.length));
    const sentence = getSentenceRange(text, current);
    if (!sentence) return;
    let target = sentence.start;
    if (direction > 0) {
      const next = getSentenceRange(text, Math.min(text.length, sentence.end + 1));
      if (!next || next.start <= sentence.start) return;
      target = next.start;
    } else if (current - sentence.start < 12 && sentence.start > 0) {
      target = getSentenceRange(text, sentence.start - 1)?.start ?? sentence.start;
    }
    followController.resumeFollow(false);
    restartFromPlaybackOffset(target);
  }

  function handleShortcut(action) {
    if (action === "previous") return skipSentence(-1);
    if (action === "next") return skipSentence(1);
    if (action !== "toggle") return;
    if (!isPlaying && !isStarting && !remotePlaybackActive && !enabled) setEnabled(true);
    handlePlayClick().catch(reportPlaybackFailure);
  }

  /* ---- RESUME (Niv's own PDF and file reader) ---- */

  // Play in a long PDF or file continues where the last listen stopped.
  // Finishing the document forgets the spot; clicking any word still seeks.

  function readerDocumentKey(root) {
    if (root?.id !== "niv-pdf-document") return "";
    // Text arrives page by page, so its length is no key; the PDF reader
    // gives the file's own fingerprint instead.
    if (root.dataset.nivDocumentKey) return `${location.href}|${root.dataset.nivDocumentKey}`;
    return `${location.href}|${document.title}|${(root.textContent || "").length}`;
  }

  // Spots live in Niv's store ("positions", one record per document, no
  // count limit; before 1.13 chrome.storage.local ttsResumeSpots, newest 25).
  // Only Niv's reader pages load the store; web pages never get a key.
  function writeResumeSpot(key, offset) {
    const store = globalThis.NivStore;
    if (!key || !store) return resumeWrites;
    resumeWrites = resumeWrites.then(() => offset === null
      ? store.remove("positions", key)
      : store.put("positions", {
        id: key, docId: store.docIdFor(location, document.title), offset,
        // The whole text's length, so the library page can show progress.
        length: playbackSourceStart + playbackSourceText.length
      })
    ).catch(() => {});
    return resumeWrites;
  }

  async function readResumeSpot(key) {
    const store = globalThis.NivStore;
    if (!key || !store) return null;
    await store.ready();
    // A spot that came from the library folder (another computer) is kept
    // under "<doc>|niv-folder" until this computer has its own.
    return (await store.get("positions", key))
      || store.get("positions", `${store.docIdFor(location, document.title)}|niv-folder`);
  }

  function rememberReadingSpot(force = false) {
    if (!resumeDocKey || (!force && Date.now() - resumeSavedAt < 3000)) return;
    resumeSavedAt = Date.now();
    writeResumeSpot(resumeDocKey, searchFrom);
  }

  async function resumeStartFor(page) {
    const key = readerDocumentKey(page?.root);
    if (!key) return null;
    const spot = await readResumeSpot(key).catch(() => null);
    let text = normalizeWhitespace(page.text);
    if (!Number.isInteger(spot?.offset) || spot.offset < RESUME_MARGIN) return null;
    if (spot.offset > text.length - RESUME_MARGIN && globalThis.document?.documentElement.dataset.nivDocumentState === "partial") {
      // The spot is in pages not extracted yet.
      await Promise.race([
        new Promise(resolve => document.addEventListener("niv:document-ready", resolve, { once: true })),
        new Promise(resolve => setTimeout(resolve, 30000))
      ]);
      text = normalizeWhitespace(readRootText(page.root));
    }
    if (spot.offset > text.length - RESUME_MARGIN) return null;
    // Look for the sentence start near the spot, not across the whole book.
    const from = Math.max(0, spot.offset - 4000);
    const near = getSentenceRange(text.slice(from, spot.offset + 4000), spot.offset - from);
    const start = near ? from + near.start : spot.offset;
    showReaderStatus("Continuing where you left off");
    return { text: text.slice(start), start };
  }

  function showReaderStatus(message) {
    const status = document.getElementById("file-status") || document.getElementById("pdf-status");
    if (!status) return;
    const previous = status.textContent;
    status.textContent = message;
    setTimeout(() => { if (status.textContent === message) status.textContent = previous; }, 4000);
  }

  /* ---- SPEED UI ---- */

  speedLabel.onclick = (e) => {
    e.stopPropagation();
    speedOpen = !speedOpen;
    setDisplay(speedSlider, speedOpen ? "block" : "none");
  };

  speedSlider.oninput = async (e) => {
    setSpeed(e.target.value);
    await storage.set("ttsSpeed", speed);
    restartCurrentChunk();
  };

  /* ---- VOICE ---- */

  voiceLabel.onclick = async (e) => {
    e.stopPropagation();
    if (voiceMode === "auto") {
      voiceMode = "manual";
      voiceIndex = 0;
    } else if (voiceIndex === voicesConfig.length - 1) {
      voiceMode = "auto";
    } else {
      voiceIndex++;
    }
    updateVoiceLabel();
    await Promise.all([
      storage.set("ttsVoice", voiceIndex),
      storage.set("ttsVoiceMode", voiceMode)
    ]);
    restartCurrentChunk();
  };

  /* ================= AUTO-READ NEW AI ANSWERS ================= */

  // Opt-in (ttsAutoRead, off by default; right-click the Niv icon). Reads an
  // AI answer that starts arriving while the page is open. Answers already on
  // the page, and older chats that load in one piece, are never read, and an
  // answer never interrupts something that is already playing.
  const AUTO_READ_GROW_MS = 2500;   // a new answer starts empty, streams, or grows right after it appears
  const AUTO_READ_SETTLE_MS = 1200; // Gemini / AI Mode: read once the text stops changing
  let autoReadOn = false;
  let autoReadTimer = 0;
  let autoReadObserver = null;
  let autoReadSeen = new WeakSet();
  const autoReadCandidates = new Map();

  function autoReadSupported() {
    return (isGemini || isGoogleAiMode || isClaude || isChatGPT) && canOperateReaderHere();
  }

  function setAutoRead(value) {
    autoReadOn = !!value;
    clearInterval(autoReadTimer);
    autoReadTimer = 0;
    autoReadObserver?.disconnect();
    autoReadObserver = null;
    autoReadCandidates.clear();
    if (!autoReadOn || !autoReadSupported()) return;
    autoReadSeen = new WeakSet(siteAdapter.responseRoots());
    let queued = false;
    autoReadObserver = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      setTimeout(() => { queued = false; autoReadScan(); }, 120);
    });
    autoReadObserver.observe(document.body || document.documentElement, { childList: true, subtree: true });
    autoReadTimer = setInterval(autoReadScan, 500);
  }

  function autoReadScan(now = Date.now()) {
    if (!autoReadOn) return;
    for (const root of siteAdapter.responseRoots()) {
      if (autoReadSeen.has(root)) continue;
      autoReadSeen.add(root);
      const text = readRootText(root);
      const streaming = answerStream?.signal(root, { site: answerSite }) === "on";
      autoReadCandidates.set(root, {
        text, firstText: text, firstSeen: now, changedAt: now,
        fresh: streaming || !text
      });
    }
    for (const [root, candidate] of autoReadCandidates) {
      if (!root.isConnected) { autoReadCandidates.delete(root); continue; }
      const text = readRootText(root);
      if (text !== candidate.text) {
        candidate.text = text;
        candidate.changedAt = now;
        if (now - candidate.firstSeen <= AUTO_READ_GROW_MS) candidate.fresh = true;
      }
      if (!candidate.fresh) {
        if (now - candidate.firstSeen > AUTO_READ_GROW_MS) autoReadCandidates.delete(root);
        continue;
      }
      if (!text) continue;
      // ChatGPT/Claude start at the first complete sentence; Gemini and AI
      // Mode once the text is still. Either way the rest is followed.
      const ready = isClaude || isChatGPT
        ? answerStream.signal(root, { site: answerSite }) !== "on" || answerStream.readyEnd(text) > 0
        : now - candidate.changedAt >= AUTO_READ_SETTLE_MS;
      if (!ready) continue;
      autoReadCandidates.delete(root);
      // Something is already playing (or the user just pressed Play): leave it.
      if (!enabled || isPlaying || isStarting || remotePlaybackActive) continue;
      startPlayback(text, 0, root, true).catch(() => {});
    }
  }

  /* ================= DRAG TO MOVE ================= */

  function showGhost() {
    const d = defaultPos();
    Object.assign(ghost.style, {
      width: player.offsetWidth + "px",
      height: player.offsetHeight + "px"
    });
    setPosition(ghost, d.left, d.top);
    setDisplay(ghost, "block");
  }
  function hideGhost() { setDisplay(ghost, "none"); }

  // Move/up are bound to the document (in capture phase) for the duration of a
  // drag, so tracking never breaks when the pointer leaves the small grip or the
  // page tries to swallow the events.
  function onDragMove(e) {
    if (!dragging) return;
    e.preventDefault();
    dragMoved = true;
    const { width: w, height: h } = visualSize(player, 54, 160);
    const left = Math.min(Math.max(0, e.clientX - dragOffsetX), window.innerWidth - w);
    const top = Math.min(Math.max(0, e.clientY - dragOffsetY), window.innerHeight - h);
    setPosition(player, left, top);

    // Highlight the ghost when the player is close enough to snap to default.
    const d = defaultPos();
    snapEligible = Math.hypot(left - d.left, top - d.top) <= SNAP_DIST;
    ghost.style.borderColor = snapEligible ? "#1db954" : "#4c9aff";
    ghost.style.background = snapEligible ? "rgba(29,185,84,.18)" : "rgba(76,154,255,.12)";
  }

  async function onDragEnd() {
    if (!dragging) return;
    dragging = false;
    grip.style.cursor = "grab";
    hideGhost();
    document.removeEventListener("pointermove", onDragMove, true);
    document.removeEventListener("pointerup", onDragEnd, true);
    document.removeEventListener("pointercancel", onDragEnd, true);
    if (!dragMoved) return;

    if (snapEligible) {
      posFrac = null;                       // forget custom position -> default
      await storage.set("ttsPos", null);
      applyPosition();
    } else {
      const rect = player.getBoundingClientRect();
      posFrac = { x: rect.left / window.innerWidth, y: rect.top / window.innerHeight };
      await storage.set("ttsPos", posFrac); // persists across pages/refresh
    }
  }

  grip.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragging = true;
    dragMoved = false;
    snapEligible = false;
    const rect = player.getBoundingClientRect();
    dragOffsetX = e.clientX - rect.left;
    dragOffsetY = e.clientY - rect.top;
    grip.style.cursor = "grabbing";
    hideHoverBtn();
    showGhost();
    document.addEventListener("pointermove", onDragMove, true);
    document.addEventListener("pointerup", onDragEnd, true);
    document.addEventListener("pointercancel", onDragEnd, true);
  });

  /* ================= HOVER PLAY (SPOTIFY-STYLE) ================= */

  const READABLE = "p, li, blockquote, pre, td, th, [role='paragraph'], [role='listitem']";
  const INTERACTIVE_SELECTOR = [
    "button", "[role='button']", "a[href]", "input", "textarea", "select", "option",
    "summary", "[contenteditable='true']", "[contenteditable='']", "label[for]",
    "audio[controls]", "video[controls]"
  ].join(",");
  const HOVER_EXCLUDED = [
    "[data-niv-ignore]", "nav", "aside", "footer", "menu", "form", "dialog",
    "h1", "h2", "h3", "h4", "h5", "h6", "[role='heading']",
    "[hidden]", "[aria-hidden='true']"
  ].join(",");
  const HOVER_WIDTH = 42;
  // The control intentionally sits away from the letters. Give the pointer a
  // little extra leeway while it crosses that gap, especially on AI pages
  // where the paragraph control only appears on hover.
  const HOVER_CORRIDOR_PADDING = 42;
  const HOVER_HIDE_DELAY = 1000;
  let hoverEl = null;
  let hoverHideTimer = null;
  let hoverPressedEl = null;
  let hoverMoveFrame = null;
  let lastHoverPoint = null;
  let lastHoverTarget = null;

  function cancelHide() { if (hoverHideTimer) { clearTimeout(hoverHideTimer); hoverHideTimer = null; } }
  // Arm at most one timer; repeated calls while roaming outside must not keep resetting it.
  function scheduleHide() { if (!hoverHideTimer) hoverHideTimer = setTimeout(hideHoverBtn, HOVER_HIDE_DELAY); }

  function hideHoverBtn() {
    cancelHide();
    setDisplay(hoverBtn, "none");
    hoverEl = null;
    hoverPressedEl = null;
  }

  function isLikelyTitle(element) {
    if (!element?.matches) return true;
    return element.matches("h1, h2, h3, h4, h5, h6, [role='heading']") ||
      !!element.closest("h1, h2, h3, h4, h5, h6, [role='heading']") ||
      element.matches("[data-testid*='title' i], [class~='title'], [class$='-title'], [class$='_title']");
  }

  function looksLikeProse(element, generic = false) {
    if (!element || isLikelyTitle(element)) return false;
    const text = normalizeWhitespace(element.innerText || element.textContent);
    if (text.length < 2) return false;
    if (!generic) return true;
    const wordCount = (text.match(/[\p{L}\p{N}]+/gu) || []).length;
    return hasOwnReadableText(element) &&
      (text.length >= 40 || wordCount >= 6 || /[.!?…。！？]["'”’\])}]*$/u.test(text));
  }

  // In px, including the 2px margin around the control: at least 4px of
  // real overlap.
  const MIN_CONTROL_OVERLAP = 6;

  // The right edge of the rightmost reachable page control under a gutter
  // control at this position, or null when the spot is free.
  function blockingControlRight(position, size) {
    const candidate = {
      left: position.left - 2,
      right: position.left + size + 2,
      top: position.top - 2,
      bottom: position.top + size + 2
    };
    let blockRight = null;
    for (const control of document.querySelectorAll(INTERACTIVE_SELECTOR)) {
      if (control === hoverBtn || control.closest?.(
        "#niv-tts-player, #niv-tts-hover-button, .niv-ai-paragraph-button"
      )) continue;
      for (const rect of control.getClientRects?.() || []) {
        // A touch at the edge is not a collision: Google AI Mode's sidebar
        // ends a pixel from where the gutter control starts.
        const overlapX = Math.min(candidate.right, rect.right) - Math.max(candidate.left, rect.left);
        const overlapY = Math.min(candidate.bottom, rect.bottom) - Math.max(candidate.top, rect.top);
        if (rect.width > 0 && rect.height > 0 && overlapX >= MIN_CONTROL_OVERLAP &&
            overlapY >= MIN_CONTROL_OVERLAP && controlReachableIn(control, candidate, rect)) {
          blockRight = Math.max(blockRight ?? rect.right, rect.right);
        }
      }
    }
    return blockRight;
  }

  function overlapsPageControl(position, size) {
    return blockingControlRight(position, size) !== null;
  }

  // A control can have a box yet be unreachable: Claude keeps a sidebar
  // "More options" button inside a zero-width, overflow-hidden wrapper right
  // beside the chat column. Only a control the pointer can actually hit in
  // the overlap blocks the gutter. Without hit testing, stay conservative.
  function controlReachableIn(control, candidate, rect) {
    if (typeof document.elementsFromPoint !== "function") return true;
    const x = (Math.max(candidate.left, rect.left) + Math.min(candidate.right, rect.right)) / 2;
    const y = (Math.max(candidate.top, rect.top) + Math.min(candidate.bottom, rect.bottom)) / 2;
    let hits;
    try { hits = document.elementsFromPoint(x, y); } catch (error) { return true; }
    const hit = hits.find(element => !element.closest?.(
      "#niv-tts-player, #niv-tts-hover-button, .niv-ai-paragraph-button"
    ));
    if (!hit) return true;
    return control === hit || control.contains(hit);
  }

  function safeButtonPosition(rect, size) {
    // Inline controls are intentionally always in the left gutter. If that
    // gutter belongs to another page control, omit ours rather than placing it
    // on the right or over a button the user is trying to use.
    const position = NivGeometry.buttonPosition(
      rect, false, size, document.documentElement.clientWidth, innerHeight
    );
    const blockRight = blockingControlRight(position, size);
    if (blockRight === null) return position;
    // A sidebar can end just left of the text (Google AI Mode). If the gap
    // between them still fits the control, move it right into that gap.
    const shifted = { left: Math.ceil(blockRight) + 1, top: position.top };
    if (shifted.left + size > rect.left + 2) return null;
    return overlapsPageControl(shifted, size) ? null : shifted;
  }

  function positionHoverBtn(el) {
    const rect = NivGeometry.firstTextLine(el);
    if (!rect || rect.bottom < 0 || rect.top > innerHeight) { setDisplay(hoverBtn, "none"); return false; }
    const pos = safeButtonPosition(rect, HOVER_WIDTH);
    if (!pos) { setDisplay(hoverBtn, "none"); return false; }
    setPosition(hoverBtn, pos.left, pos.top);
    return true;
  }

  function showHoverBtnFor(el) {
    if (((el.innerText || el.textContent || "").trim()).length < 2) return false;
    cancelHide();
    hoverEl = el;
    if (positionHoverBtn(el)) {
      setDisplay(hoverBtn, "flex");
      return true;
    }
    hoverEl = null;
    return false;
  }

  function getHoverTarget(target) {
    if (!target || !target.closest) return null;
    if (target.closest(HOVER_EXCLUDED) || target.closest(INTERACTIVE_SELECTOR)) return null;
    if (googleAiKind === "overview" && NivGoogleAi.isInAiArea(target)) return null;
    const aiHover = isAiSurface && !usesGenericHover;
    const responseRoot = aiHover ? siteAdapter.responseRootFor(target) : null;
    const block = target.closest(READABLE);
    if (block && looksLikeProse(block) && (!aiHover || responseRoot?.contains(block))) return block;
    if (!responseRoot && !aiHover) {
      for (let candidate = target; candidate && candidate !== document.body && candidate !== document.documentElement;
          candidate = candidate.parentElement) {
        if (candidate.matches?.(INTERACTIVE_SELECTOR) || isLikelyTitle(candidate)) continue;
        if (candidate.closest(HOVER_EXCLUDED)) return null;
        if (!looksLikeProse(candidate, true)) continue;
        try {
          const display = getComputedStyle(candidate).display;
          if (["block", "list-item", "table-cell", "flex", "grid", "inline-block", "flow-root"].includes(display) &&
              NivGeometry.firstTextLine(candidate)) return candidate;
          if (googleAiKind === "overview" && display === "inline") {
            const snippet = getGoogleResultSnippet(candidate);
            if (snippet) return snippet;
          }
        } catch (_) {}
      }
      return null;
    }
    if (!responseRoot) return null;
    const inlineFallback = target.closest("strong, em, mark, code, span");
    if (inlineFallback && responseRoot.contains(inlineFallback) && looksLikeProse(inlineFallback)) return inlineFallback;
    let candidate = target;
    while (candidate?.parentElement && candidate.parentElement !== responseRoot) {
      if (looksLikeProse(candidate, true)) {
        try {
          if (getComputedStyle(candidate).display !== "inline") return candidate;
        } catch (error) {
        }
      }
      candidate = candidate.parentElement;
    }
    return candidate === responseRoot ? null : candidate;
  }

  // Google result snippets keep their sentence in an inline span inside a
  // block div (with a date span beside it). The div is the paragraph.
  function getGoogleResultSnippet(inline) {
    let block = inline.parentElement;
    while (block && block !== document.body && ["inline", "contents"].includes(getComputedStyle(block).display)) {
      block = block.parentElement;
    }
    if (!block || block === document.body || block.closest(HOVER_EXCLUDED) ||
        block.matches(INTERACTIVE_SELECTOR) || isLikelyTitle(block)) return null;
    const own = normalizeWhitespace(inline.innerText || inline.textContent).length;
    const all = normalizeWhitespace(block.innerText || block.textContent).length;
    return all <= own * 2 + 80 && NivGeometry.firstTextLine(block) ? block : null;
  }

  function insideHoverCorridor(x, y) {
    if (!hoverEl) return false;
    const textRect = hoverEl.getBoundingClientRect();
    const buttonRect = hoverBtn.getBoundingClientRect();
    const left = Math.min(textRect.left, buttonRect.left) - HOVER_CORRIDOR_PADDING;
    const right = Math.max(textRect.right, buttonRect.right) + HOVER_CORRIDOR_PADDING;
    const top = Math.min(textRect.top, buttonRect.top) - HOVER_CORRIDOR_PADDING;
    const bottom = Math.max(textRect.bottom, buttonRect.bottom) + HOVER_CORRIDOR_PADDING;
    return x >= left && x <= right && y >= top && y <= bottom;
  }

  function hasActiveSelection() {
    return !!normalizeWhitespace(window.getSelection?.().toString());
  }

  function refreshHoverAtPoint(x, y, eventTarget = null) {
    if (!enabled || dragging || isGoogleDocs || !usesGenericHover) return;
    if (hasActiveSelection()) {
      hideHoverBtn();
      return;
    }
    if (eventTarget && hoverBtn.contains(eventTarget)) {
      if (!hoverEl || !positionHoverBtn(hoverEl)) hideHoverBtn();
      else cancelHide();
      return;
    }
    if (eventTarget && player.contains(eventTarget)) {
      cancelHide();
      return;
    }
    const target = eventTarget?.isConnected ? eventTarget : document.elementFromPoint(x, y);
    const next = getHoverTarget(target);
    if (next) {
      if (next !== hoverEl) showHoverBtnFor(next);
      else {
        cancelHide();
        setDisplay(hoverBtn, "flex");
      }
      return;
    }
    if (hoverEl && insideHoverCorridor(x, y)) cancelHide();
    else scheduleHide();
  }

  // The paragraph, gutter, and button form one protected travel corridor. This
  // also supports diagonal movement from a tall right-to-left paragraph.
  document.addEventListener("mousemove", (e) => {
    if (!enabled || dragging || isGoogleDocs || !usesGenericHover) return;
    lastHoverPoint = { x: e.clientX, y: e.clientY };
    if (hoverPressedEl) { cancelHide(); return; }
    lastHoverTarget = e.composedPath?.().find(node => node instanceof Element) || e.target;
    if (hoverMoveFrame) return;
    hoverMoveFrame = requestAnimationFrame(() => {
      hoverMoveFrame = null;
      if (lastHoverPoint) refreshHoverAtPoint(lastHoverPoint.x, lastHoverPoint.y, lastHoverTarget);
    });
  });

  document.addEventListener("mouseleave", () => scheduleHide(), true);

  window.addEventListener("scroll", () => {
    if (hoverEl && !positionHoverBtn(hoverEl)) hoverEl = null;
  }, true);

  window.addEventListener("resize", () => {
    if (hoverEl && !positionHoverBtn(hoverEl)) hoverEl = null;
  });

  document.addEventListener("selectionchange", () => {
    const selection = getSelectionDetails();
    if (selection.text) {
      lastSelectedText = selection.text;
      lastSelectionStart = selection.start;
      lastSelectionRoot = selection.root;
      hideHoverBtn();
    } else if (lastHoverPoint) {
      requestAnimationFrame(() => refreshHoverAtPoint(lastHoverPoint.x, lastHoverPoint.y));
    }
  }, true);

  hoverBtn.addEventListener("mouseenter", () => {
    cancelHide();
    hoverBtn.classList.add("niv-hover-active");
  });
  hoverBtn.addEventListener("mouseleave", () => {
    hoverBtn.classList.remove("niv-hover-active");
  });

  hoverBtn.addEventListener("pointerdown", (e) => {
    // Capture the intended paragraph before the host page can react to the press.
    // The glyph remains 26px; only the transparent hit area is forgiving.
    hoverPressedEl = hoverEl;
    cancelHide();
    e.preventDefault();
    e.stopPropagation();
  });
  document.addEventListener("pointerup", () => {
    // Let the synchronous click consume the captured target first. If the pointer
    // was released elsewhere, unlock hiding on the next task.
    setTimeout(() => { hoverPressedEl = null; }, 0);
  }, true);
  document.addEventListener("pointercancel", () => {
    hoverPressedEl = null;
    scheduleHide();
  }, true);

  hoverBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const el = hoverPressedEl || hoverEl;
    hideHoverBtn();
    if (el) playFromElement(el).catch(reportPlaybackFailure);
  });

  /* ============= PERSISTENT AI RESPONSE PARAGRAPH CONTROLS ============= */

  const aiParagraphButtons = new Map();
  let aiParagraphRefreshTimer = null;
  let activeAiParagraph = null;
  let scannedAiRoots = new WeakSet();
  let aiHoverFrame = null;
  let aiHoverPoint = null;

  function isAfterAiActionBoundary(element, root) {
    // Google AI answer chrome is marked data-niv-ignore by sites/google-ai.js.
    if (!isGoogleAiMode) return false;
    NivGoogleAi.prepare(root);
    return !!element.closest(`[${NivGoogleAi.IGNORE_ATTR}]`);
  }

  function isAiControlOrCitation(element, root) {
    if (!element || !root.contains(element)) return true;
    if (element.closest(`${INTERACTIVE_SELECTOR}, nav, form, [data-niv-ignore]`)) return true;
    if (chatSiteIgnoreSelector && element.closest(chatSiteIgnoreSelector)) return true;
    if (isAfterAiActionBoundary(element, root)) return true;
    const text = normalizeWhitespace(element.innerText || element.textContent);
    if (!text || text.length < 2) return true;
    return /^(sources?|related|show more|copy|share|thumbs? up|thumbs? down)$/i.test(text);
  }

  function hasOwnReadableText(element) {
    return Array.from(element.childNodes).some(node =>
      node.nodeType === Node.TEXT_NODE && normalizeWhitespace(node.textContent).length >= 2
    );
  }

  function getAiReadableBlocks(root) {
    if (!root) return [];
    const semanticSelector = "p, li, blockquote, pre, td, th, [role='paragraph'], [role='listitem'], h1, h2, h3, h4, h5, h6, [role='heading']";
    const semantic = [
      ...(root.matches?.(semanticSelector) ? [root] : []),
      ...root.querySelectorAll(semanticSelector)
    ].filter(element => normalizeWhitespace(element.innerText || element.textContent).length >= 2);
    // Bold text counts as its own block only when it is the whole line, such
    // as a section label. A bold word inside a sentence is part of that
    // sentence's paragraph; giving it a control would steal the paragraph's.
    const isStandaloneBold = (element, text) => {
      const bold = element.matches?.("strong, b") ? element : element.querySelector?.("strong, b");
      const boldText = normalizeWhitespace(bold?.innerText || bold?.textContent);
      if (!boldText) return false;
      const onlyBold = value => (normalizeWhitespace(value).replace(boldText, "")
        .match(/[\p{L}\p{N}]/gu) || []).length <= 3;
      if (!onlyBold(text)) return false;
      let context = element;
      while (context.parentElement && context !== root) {
        let display = "block";
        try { display = getComputedStyle(context).display; } catch (error) {}
        if (display !== "inline" && display !== "contents") break;
        context = context.parentElement;
      }
      return context === element || onlyBold(context.innerText || context.textContent);
    };
    const generic = Array.from(root.querySelectorAll("div, span, strong, b")).filter(element => {
      // A short bold-only line can be a section label such as “C. Both, a
      // touch longer:”. It is readable inside a response even without a
      // direct text node on its enclosing div.
      const text = normalizeWhitespace(element.innerText || element.textContent);
      const boldOnly = (element.matches?.("strong, b") || element.querySelector("strong, b")) &&
        !element.querySelector("p, li, div, blockquote") && text.length >= 2 &&
        isStandaloneBold(element, text);
      const shortTextBlock = !boldOnly && hasOwnReadableText(element) &&
        !element.querySelector("p, li, div, blockquote, h1, h2, h3, h4, h5, h6");
      // Google AI answers put each paragraph in a div whose text is entirely
      // in inline runs (span, strong, mark) with no direct text node.
      // An inline formula is a div shown inline-block; it does not split them.
      const inlineTextBlock = isGoogleAiMode && !boldOnly && !shortTextBlock &&
        element.matches?.("div") && text.length >= 2 &&
        !Array.from(element.querySelectorAll("p, li, div, blockquote, ul, ol, table, pre, h1, h2, h3, h4, h5, h6"))
          .some(child => {
            // A source chip is a button holding a flex div; it sits inline
            // at the end of the sentence and does not split the paragraph.
            const owner = child.closest(`${INTERACTIVE_SELECTOR}, [data-niv-ignore]`);
            if (owner && element.contains(owner) && owner !== element) return false;
            try {
              const display = getComputedStyle(child).display;
              return display !== "none" && !display.startsWith("inline");
            } catch (error) { return true; }
          });
      if (!looksLikeProse(element, true) && !boldOnly && !shortTextBlock && !inlineTextBlock) return false;
      try {
        const display = getComputedStyle(element).display;
        // Google answers draw inline formulas as inline-block boxes inside a
        // sentence; they belong to that sentence's paragraph.
        if (isGoogleAiMode && !boldOnly && display.startsWith("inline-")) return false;
        // A standalone strong/span is often the entire subtitle. A containing
        // paragraph, when present, wins below to avoid duplicate controls.
        return display !== "none" && (display !== "inline" || boldOnly);
      } catch (error) {
        return true;
      }
    });

    // A Markdown list item can contain a bold lead-in (for example,
    // "What to buy:") wrapped in one or more divs. Prefer the semantic list
    // item over those wrappers. That gives both the bold words and the rest of
    // their sentence one stable, reachable play control.
    const semanticSet = new Set(semantic);
    const candidates = Array.from(new Set([
      ...semantic,
      ...generic.filter(element => !semantic.some(block => block !== element && block.contains(element)))
    ]))
      .filter(element => !isAiControlOrCitation(element, root))
      .filter(element => normalizeWhitespace(element.innerText || element.textContent).length <= 3000);

    // Prefer the deepest meaningful block. Google AI Mode often wraps each
    // paragraph in several generic divs; keeping every wrapper would duplicate
    // controls at the same position.
    const deepest = candidates.filter(element => !candidates.some(other =>
      other !== element && element.contains(other) &&
      normalizeWhitespace(other.innerText || other.textContent).length >= 2 &&
      // Do not replace a real paragraph/list item with an implementation
      // wrapper. Nested semantic reading blocks still get their own control.
      (!semanticSet.has(element) || semanticSet.has(other))
    ));
    return deepest;
  }

  function makeAiParagraphButton(element) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "niv-ai-paragraph-button";
    button.dataset.nivIgnore = "true";
    button.setAttribute("aria-label", "Read from this paragraph onward");
    button.title = "Read from this paragraph onward";
    const glyph = document.createElement("span");
    glyph.textContent = "▶";
    button.appendChild(glyph);
    // Presses are handled by the window-level listeners below, before the page.
    host.appendChild(button);
    return button;
  }

  let pressedAiParagraph = null;
  let pressedAiButton = null;
  let pressedAiRect = null;
  let lastAiButtonActivation = 0;
  // The control that was showing until a moment ago: { element, rect, at }.
  let recentAiControl = null;

  function aiParagraphForButton(button) {
    for (const [element, candidate] of aiParagraphButtons) {
      if (candidate === button) return element;
    }
    return null;
  }

  // Chat apps re-render answers (hover toolbars, focus rings, streaming). If
  // the paragraph behind a pressed button was replaced, read its successor.
  function resolveLiveAiParagraph(element) {
    if (!element || element.isConnected) return element;
    const text = normalizeWhitespace(element.innerText || element.textContent);
    if (!text) return null;
    for (const root of siteAdapter.responseRoots()) {
      const match = getAiReadableBlocks(root)
        .find(block => normalizeWhitespace(block.innerText || block.textContent) === text);
      if (match) return match;
    }
    return null;
  }

  function activateAiParagraph(element) {
    lastAiButtonActivation = Date.now();
    const live = resolveLiveAiParagraph(element);
    if (!live) {
      reportPlaybackFailure(new Error("That paragraph changed on the page. Hover it again and press ▶."));
      return;
    }
    playFromElement(live).catch(reportPlaybackFailure);
  }

  function aiButtonFromEvent(event) {
    const path = event.composedPath?.() || [];
    const node = path.find(item => item instanceof Element) || event.target;
    return node?.closest?.(".niv-ai-paragraph-button") || null;
  }

  function pointInRect(x, y, rect) {
    return !!rect && rect.width > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  // A control is click-through (pointer-events: none) unless its paragraph is
  // the hovered one. When a hover change or a re-render hides it just before
  // the press, the press falls through to the message underneath (on Claude
  // that focuses the whole message). Treat a press on the circle as a press
  // on the control the user was aiming at.
  function aiControlAtPoint(x, y) {
    const button = activeAiParagraph && aiParagraphButtons.get(activeAiParagraph);
    const rect = button?.getBoundingClientRect();
    if (pointInRect(x, y, rect)) return { button, element: activeAiParagraph, rect };
    if (recentAiControl && Date.now() - recentAiControl.at < 700 &&
        pointInRect(x, y, recentAiControl.rect)) {
      return { button: recentAiControl.button, element: recentAiControl.element, rect: recentAiControl.rect };
    }
    return null;
  }

  // Window capture runs before the page's own document/body listeners. Claude
  // reacts to presses over a message (focus ring, re-render) and that could
  // swallow the click, so the press is claimed here and playback starts on
  // release, with the paragraph captured at press time.
  function handleAiButtonPointerDown(event) {
    if (event.button !== 0) return;
    const button = aiButtonFromEvent(event);
    const control = button
      ? { button, element: aiParagraphForButton(button), rect: button.getBoundingClientRect() }
      : aiControlAtPoint(event.clientX, event.clientY);
    if (!control?.element) return;
    pressedAiButton = control.button;
    pressedAiParagraph = control.element;
    pressedAiRect = control.rect;
    lastFocusedEmbeddedDocsUrl = "";
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function handleAiButtonPointerUp(event) {
    if (!pressedAiButton) return;
    const button = pressedAiButton, element = pressedAiParagraph, rect = pressedAiRect;
    pressedAiButton = null;
    pressedAiParagraph = null;
    pressedAiRect = null;
    const onButton = aiButtonFromEvent(event) === button || pointInRect(event.clientX, event.clientY, rect);
    if (!onButton || !element) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    activateAiParagraph(element);
  }

  function handleAiButtonClick(event) {
    const button = aiButtonFromEvent(event);
    if (!button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // A pointer press already started playback; keyboard activation has not.
    if (Date.now() - lastAiButtonActivation < 800) return;
    const element = aiParagraphForButton(button);
    if (element) activateAiParagraph(element);
  }

  function setActiveAiParagraph(element) {
    if (activeAiParagraph === element) return;
    if (activeAiParagraph) {
      const previous = aiParagraphButtons.get(activeAiParagraph);
      if (previous) {
        recentAiControl = { button: previous, element: activeAiParagraph, rect: previous.getBoundingClientRect(), at: Date.now() };
      }
      previous?.classList.remove("niv-ai-paragraph-button-visible");
    }
    activeAiParagraph = element && aiParagraphButtons.has(element) ? element : null;
    if (activeAiParagraph) {
      aiParagraphButtons.get(activeAiParagraph)?.classList.add("niv-ai-paragraph-button-visible");
    }
  }

  function aiParagraphAtTarget(target) {
    if (!target || !target.closest) return null;
    const ownButton = target.closest(".niv-ai-paragraph-button");
    if (ownButton) {
      for (const [element, button] of aiParagraphButtons) {
        if (button === ownButton) return element;
      }
    }
    if (target.closest(INTERACTIVE_SELECTOR)) return null;
    let match = null;
    for (const element of aiParagraphButtons.keys()) {
      if (element.contains(target) && (!match || match.contains(element))) match = element;
    }
    if (!match) {
      // Claude can replace a response wrapper while streaming. Resolve the
      // hovered text against its current response instead of waiting for the
      // asynchronous scan to discover a short subtitle.
      const root = siteAdapter.responseRootFor(target);
      if (root && !scannedAiRoots.has(root)) {
        scannedAiRoots.add(root);
        const blocks = getAiReadableBlocks(root);
        match = blocks.find(element => element.contains(target)) || null;
        if (match && !aiParagraphButtons.has(match)) {
          const button = makeAiParagraphButton(match);
          aiParagraphButtons.set(match, button);
          positionAiParagraphButton(match, button);
        }
      }
    }
    return match;
  }

  function insideActiveAiCorridor(x, y) {
    if (!activeAiParagraph) return false;
    const button = aiParagraphButtons.get(activeAiParagraph);
    if (!button) return false;
    const textRect = activeAiParagraph.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    const padding = 28;
    return x >= Math.min(textRect.left, buttonRect.left) - padding &&
      x <= Math.max(textRect.right, buttonRect.right) + padding &&
      y >= Math.min(textRect.top, buttonRect.top) - padding &&
      y <= Math.max(textRect.bottom, buttonRect.bottom) + padding;
  }

  // A list item's bullet or number sits in the gutter left of its text. Move
  // the control past it instead of covering it.
  function listMarkerInset(element, rect) {
    const item = element.closest?.("li, [role='listitem']");
    if (!item) return 0;
    const itemLine = item === element ? rect : NivGeometry.firstTextLine(item);
    if (!itemLine || Math.abs(itemLine.top - rect.top) > 2) return 0;
    try {
      const style = getComputedStyle(item);
      if (style.listStylePosition === "inside") return 0;
      return Math.round((parseFloat(style.fontSize) || 16) * 1.25);
    } catch (error) {
      return 0;
    }
  }

  function positionAiParagraphButton(element, button) {
    if (!element.isConnected || !button.isConnected) return;
    applyUiScaleTo(button);
    let rect = NivGeometry.firstTextLine(element);
    if (!rect || rect.bottom < 0 || rect.top > innerHeight) {
      setDisplay(button, "none"); return;
    }
    const markerInset = listMarkerInset(element, rect);
    if (markerInset) rect = { left: rect.left - markerInset, right: rect.right - markerInset, top: rect.top, bottom: rect.bottom };
    const pos = safeButtonPosition(rect, 34);
    if (!pos) { setDisplay(button, "none"); return; }
    setDisplay(button, "flex");
    setPosition(button, pos.left, pos.top);
  }

  function clearAiParagraphButtons() {
    if (aiParagraphRefreshTimer) {
      clearTimeout(aiParagraphRefreshTimer);
      aiParagraphRefreshTimer = null;
    }
    activeAiParagraph = null;
    for (const button of aiParagraphButtons.values()) button.remove();
    aiParagraphButtons.clear();
  }

  function refreshAiParagraphButtons() {
    if (!isAiSurface || !enabled || !canOperateReaderHere()) {
      clearAiParagraphButtons();
      return;
    }
    scannedAiRoots = new WeakSet();
    const wanted = new Set(siteAdapter.responseRoots().flatMap(root => {
      scannedAiRoots.add(root);
      return getAiReadableBlocks(root);
    }));
    for (const [element, button] of aiParagraphButtons) {
      // Keep the hovered or pressed paragraph's control while it is on the
      // page, even if a re-render briefly hides it from the scan.
      const inUse = element === activeAiParagraph || element === pressedAiParagraph;
      if (!element.isConnected || (!wanted.has(element) && !inUse)) {
        if (activeAiParagraph === element) {
          recentAiControl = { button, element, rect: button.getBoundingClientRect(), at: Date.now() };
          activeAiParagraph = null;
        }
        button.remove();
        aiParagraphButtons.delete(element);
      }
    }
    for (const element of wanted) {
      let button = aiParagraphButtons.get(element);
      if (!button) {
        button = makeAiParagraphButton(element);
        aiParagraphButtons.set(element, button);
      }
      positionAiParagraphButton(element, button);
    }
  }

  function scheduleAiParagraphRefresh() {
    if (!isAiSurface || aiParagraphRefreshTimer) return;
    aiParagraphRefreshTimer = setTimeout(() => {
      aiParagraphRefreshTimer = null;
      refreshAiParagraphButtons();
    }, 120);
  }

  if (isAiSurface) {
    window.addEventListener("pointerdown", handleAiButtonPointerDown, true);
    window.addEventListener("pointerup", handleAiButtonPointerUp, true);
    window.addEventListener("click", handleAiButtonClick, true);
    window.addEventListener("pointercancel", () => {
      pressedAiButton = null; pressedAiParagraph = null; pressedAiRect = null;
    }, true);
    const aiParagraphObserver = new MutationObserver(scheduleAiParagraphRefresh);
    aiParagraphObserver.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    window.addEventListener("scroll", scheduleAiParagraphRefresh, true);
    window.addEventListener("resize", scheduleAiParagraphRefresh);
    document.addEventListener("mousemove", event => {
      if (!enabled) return;
      if (event.target.closest?.("#niv-tts-player")) return;
      aiHoverPoint = { target: event.target, x: event.clientX, y: event.clientY };
      if (aiHoverFrame) return;
      aiHoverFrame = requestAnimationFrame(() => {
        aiHoverFrame = null;
        if (!enabled || !aiHoverPoint) return;
        const { target, x, y } = aiHoverPoint;
        const isOwnButton = !!target.closest?.(".niv-ai-paragraph-button");
        const paragraph = aiParagraphAtTarget(target);
        if (paragraph) {
          setActiveAiParagraph(paragraph);
          const button = isOwnButton ? aiParagraphButtons.get(paragraph) : null;
          if (button) positionAiParagraphButton(paragraph, button);
        } else if (!insideActiveAiCorridor(x, y)) setActiveAiParagraph(null);
      });
    }, true);
    window.addEventListener("mouseout", event => {
      if (!event.relatedTarget) setActiveAiParagraph(null);
    }, true);
    scheduleAiParagraphRefresh();
  }

  /* ---- CLOSE MENUS ON OUTSIDE CLICK ---- */

  document.addEventListener("click", () => {
    speedOpen = false;
    setDisplay(speedSlider, "none");
  });

})();
