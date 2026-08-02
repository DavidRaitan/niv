(function () {
  if (window.ttsPlayerInjected) return;
  window.ttsPlayerInjected = true;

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

  /* ================= STATE ================= */

  let enabled = false;     // persistent on/off, driven by the toolbar icon
  let isPlaying = false;
  let textQueue = [];
  let currentChunk = 0;
  let utterance = null;

  let speed = 1;
  let voiceIndex = 0;
  let voiceMode = "auto";

  let highlightedMarks = [];
  let speedOpen = false;

  // Drag / position state.
  let dragging = false;
  let dragMoved = false;
  let dragOffsetX = 0;
  let dragOffsetY = 0;
  let snapEligible = false; // pointer is over the default zone during a drag

  // Generation token: every intentional cancel/restart bumps this so the
  // previous utterance's onend/onerror handlers become stale no-ops.
  let speakToken = 0;
  // Position tracking for highlighting so repeated phrases advance forward.
  let searchFrom = 0;      // where to start searching for the current chunk
  let lastMatchEnd = 0;    // end of the current chunk's match (feeds next chunk)
  let restartTimer = null; // debounces speed/voice restarts
  let startToken = 0;      // invalidates stale async start attempts
  let chunkRetryCount = 0;
  let speakStartTimer = null;
  let retryTimer = null;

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

  const SPANISH_COMMON_WORDS = new Set([
    "al", "con", "de", "del", "el", "en", "es", "esta", "este", "esto", "la",
    "las", "los", "mas", "para", "pero", "por", "se", "su", "un", "una", "y"
  ]);
  const SPANISH_STRONG_WORDS = new Set([
    "buenas", "buenos", "como", "dias", "espanol", "gracias", "hola", "mundo",
    "noches", "porque", "puede", "puedo", "que", "quiero", "tambien", "tardes",
    "tiene", "usted", "ustedes"
  ]);

  const VOICE_READY_TIMEOUT_MS = 350;
  const SPEAK_START_TIMEOUT_MS = 1800;
  const SPEAK_PENDING_TIMEOUT_MS = 6000;
  const SPEAK_WATCHDOG_POLL_MS = 1000;
  const CHUNK_RETRY_LIMIT = 2;
  const CHUNK_RETRY_DELAY_MS = 120;

  /* ================= UI ================= */

  function setDisplay(element, value) {
    element.style.setProperty("display", value, "important");
  }

  function setPosition(element, left, top) {
    element.style.setProperty("left", left + "px", "important");
    element.style.setProperty("top", top + "px", "important");
  }

  const player = document.createElement("div");
  player.id = "niv-tts-player";
  Object.assign(player.style, {
    position: "fixed",
    top: "0",
    left: "0",
    width: "54px",
    background: "#222",
    color: "#fff",
    borderRadius: "27px",
    display: "none",            // hidden until enabled
    flexDirection: "column",
    alignItems: "center",
    padding: "6px",
    gap: "4px",
    zIndex: "2147483646",
    fontFamily: "sans-serif",
    userSelect: "none",
    boxShadow: "0 4px 16px rgba(0,0,0,.35)"
  });
  setDisplay(player, "none");

  const playBtn = document.createElement("button");
  playBtn.id = "niv-tts-play-button";
  playBtn.type = "button";
  playBtn.textContent = "▶";
  Object.assign(playBtn.style, {
    width: "34px",
    height: "34px",
    borderRadius: "50%",
    border: "none",
    background: "#444",
    color: "white",
    cursor: "pointer"
  });

  const speedLabel = document.createElement("div");
  speedLabel.id = "niv-tts-speed-label";
  speedLabel.style.fontSize = "12px";
  speedLabel.style.cursor = "pointer";

  const speedSlider = document.createElement("input");
  speedSlider.id = "niv-tts-speed-slider";
  speedSlider.type = "range";
  speedSlider.min = 0.25;
  speedSlider.max = 5;
  speedSlider.step = 0.05;
  speedSlider.style.display = "none";
  speedSlider.style.transform = "rotate(-90deg)";
  speedSlider.style.height = "120px";
  speedSlider.style.margin = "8px 0";
  setDisplay(speedSlider, "none");

  const voiceLabel = document.createElement("div");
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

  player.append(playBtn, speedLabel, speedSlider, voiceLabel, grip);
  const host = document.body || document.documentElement;

  const uiStyle = document.createElement("style");
  uiStyle.textContent = `
    #niv-tts-player {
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
      background: #222 !important;
      color: #fff !important;
      border: 0 !important;
      border-radius: 27px !important;
      font: normal 12px/1.2 Arial, sans-serif !important;
      text-align: center !important;
      text-transform: none !important;
      letter-spacing: normal !important;
      box-shadow: 0 4px 16px rgba(0, 0, 0, .35) !important;
      isolation: isolate !important;
      z-index: 2147483646 !important;
    }
    #niv-tts-play-button,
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
      background: #444 !important;
      color: #fff !important;
      font: normal 16px/1 Arial, sans-serif !important;
      box-shadow: none !important;
    }
    #niv-tts-speed-label,
    #niv-tts-voice-label {
      box-sizing: border-box !important;
      margin: 0 !important;
      padding: 0 !important;
      background: transparent !important;
      color: #fff !important;
      border: 0 !important;
      font: normal 12px/1.2 Arial, sans-serif !important;
      text-align: center !important;
      text-transform: none !important;
      letter-spacing: normal !important;
    }
    #niv-tts-speed-slider {
      box-sizing: border-box !important;
      width: auto !important;
      height: 120px !important;
      margin: 8px 0 !important;
      padding: 0 !important;
      border: 0 !important;
      background: transparent !important;
      accent-color: #4c9aff !important;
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
    #niv-tts-hover-button {
      position: absolute !important;
      width: 26px !important;
      min-width: 26px !important;
      max-width: 26px !important;
      height: 26px !important;
      min-height: 26px !important;
      max-height: 26px !important;
      border: 1px solid rgba(255, 255, 255, .25) !important;
      border-radius: 50% !important;
      background: rgba(70, 70, 70, .30) !important;
      color: rgba(255, 255, 255, .82) !important;
      font: normal 11px/1 Arial, sans-serif !important;
      box-shadow: 0 1px 3px rgba(0, 0, 0, .15) !important;
      z-index: 2147483646 !important;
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
  hoverBtn.textContent = "▶";
  Object.assign(hoverBtn.style, {
    position: "absolute",
    display: "none",
    alignItems: "center",
    justifyContent: "center",
    width: "26px",
    height: "26px",
    borderRadius: "50%",
    border: "1px solid rgba(255,255,255,0.25)",
    background: "rgba(70,70,70,0.30)",   // very faded grey — barely there
    color: "rgba(255,255,255,0.82)",
    fontSize: "11px",
    lineHeight: "1",
    cursor: "pointer",
    zIndex: "2147483646",
    boxShadow: "0 1px 3px rgba(0,0,0,.15)",
    backdropFilter: "blur(1px)",
    padding: "0"
  });
  setDisplay(hoverBtn, "none");
  hoverBtn.title = "Play from here";
  host.appendChild(hoverBtn);

  /* ================= LOAD SETTINGS ================= */

  const settingsReady = (async () => {
    speed = await storage.get("ttsSpeed", 1);
    voiceIndex = await storage.get("ttsVoice", 0);
    voiceMode = await storage.get("ttsVoiceMode", "auto");

    if (voiceIndex < 0 || voiceIndex >= voicesConfig.length) voiceIndex = 0;
    if (voiceMode !== "auto" && voiceMode !== "manual") voiceMode = "auto";
    speedLabel.textContent = speed.toFixed(2) + "x";
    speedSlider.value = speed;
    updateVoiceLabel();
  })();

  // The voice list loads asynchronously; getVoices() is empty on first paint.
  // Resolve only once it's populated so the very first chunk uses the right voice.
  function loadVoices() {
    return new Promise(resolve => {
      const existing = speechSynthesis.getVoices();
      if (existing.length) return resolve(existing);

      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearInterval(poll);
        resolve(speechSynthesis.getVoices());
      };
      speechSynthesis.addEventListener("voiceschanged", done, { once: true });
      // Fallback poll in case the event never fires (up to ~2s).
      let tries = 0;
      const poll = setInterval(() => {
        if (speechSynthesis.getVoices().length || tries++ > 20) done();
      }, 100);
    });
  }

  // Warm up voice loading early so first playback starts faster.
  const voicesReady = loadVoices();

  /* ================= ENABLE / POSITION (PERSISTENT) ================= */

  const DEFAULT_GAP = 4;    // px between the player and the right edge by default
  const SNAP_DIST = 60;     // how close to default counts as "snap to reset"

  // Default position: pinned to the right edge, vertically centered.
  function defaultPos() {
    const w = player.offsetWidth || 54;
    const h = player.offsetHeight || 160;
    return {
      left: Math.max(0, window.innerWidth - w - DEFAULT_GAP),
      top: Math.max(0, (window.innerHeight - h) / 2)
    };
  }

  // Stored position is kept as viewport fractions so it stays sensible when the
  // window is resized (responsive) and across different screens.
  let posFrac = null; // { x, y } in 0..1, or null for default

  function applyPosition() {
    const w = player.offsetWidth || 54;
    const h = player.offsetHeight || 160;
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

  function setEnabled(next) {
    enabled = next;
    setDisplay(player, enabled ? "flex" : "none");
    if (enabled) {
      applyPosition();
    } else {
      if (isPlaying) stopPlayback();
      hideHoverBtn();
    }
  }

  // Initial state from storage, then keep every tab in sync via storage events.
  (async () => {
    enabled = await storage.get("ttsEnabled", false);
    posFrac = await storage.get("ttsPos", null);
    setEnabled(enabled);
  })();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.ttsEnabled) setEnabled(!!changes.ttsEnabled.newValue);
    if (changes.ttsPos) {
      posFrac = changes.ttsPos.newValue || null;
      if (enabled && !dragging) applyPosition();
    }
  });

  window.addEventListener("resize", () => { if (enabled) applyPosition(); });

  // Legacy message path (still fine if something posts it); flips shared state.
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "TOGGLE_PLAYER") storage.set("ttsEnabled", !enabled);
  });

  /* ================= VOICES ================= */

  // Lowercase and strip diacritics so "Mónica" matches "monica".
  function normalize(str) {
    return (str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "");
  }

  function updateVoiceLabel() {
    voiceLabel.textContent = voiceMode === "auto" ? "Auto" : voicesConfig[voiceIndex].label;
    voiceLabel.title = voiceMode === "auto"
      ? "Auto: Hebrew, Spanish, or English male"
      : "Voice: " + voicesConfig[voiceIndex].label;
  }

  function detectLanguage(text) {
    const letters = text.match(/\p{L}/gu) || [];
    const hebrewLetters = text.match(/[֐-׿]/g) || [];
    if (hebrewLetters.length >= 2 && hebrewLetters.length / Math.max(letters.length, 1) >= 0.2) {
      return "he-IL";
    }

    const words = normalize(text).match(/[a-záéíóúüñ]+/g) || [];
    let spanishScore = (text.match(/[áéíóúüñ¿¡]/gi) || []).length * 2;
    for (const word of words) {
      if (SPANISH_STRONG_WORDS.has(word)) spanishScore += 3;
      else if (SPANISH_COMMON_WORDS.has(word)) spanishScore++;
    }

    return spanishScore >= 3 ? "es-ES" : "en-US";
  }

  function getAutoVoiceConfig(text) {
    const language = detectLanguage(text);
    if (language === "he-IL") return voicesConfig[2];
    if (language === "es-ES") return voicesConfig[3];
    return voicesConfig[0];
  }

  function getVoice(text) {
    const voices = speechSynthesis.getVoices();
    const config = voiceMode === "auto"
      ? getAutoVoiceConfig(text)
      : (voicesConfig[voiceIndex] || voicesConfig[0]);
    const wantedNames = config.matchNames.map(normalize);
    const languagePrefix = config.lang.split("-")[0].toLowerCase();
    const matchingName = voice => wantedNames.some(name => normalize(voice.name).includes(name));
    const matchingLanguage = voice => (voice.lang || "").toLowerCase().startsWith(languagePrefix);

    const voice =
      voices.find(candidate => matchingLanguage(candidate) && matchingName(candidate)) ||
      voices.find(matchingLanguage) ||
      voices[0] ||
      null;

    return { voice, lang: config.lang };
  }

  /* ================= TEXT SPLITTING ================= */

  function splitText(text, maxLen = 300) {
    text = text.replace(/\r\n/g, "\n").replace(/\n{2,}/g, "\n");

    const chunks = [];
    let buffer = "";

    for (const char of text) {
      buffer += char;
      const isBreak = ".!?".includes(char) || char === "\n";

      if (isBreak && buffer.length >= maxLen * 0.6) {
        chunks.push(buffer.trim());
        buffer = "";
      } else if (buffer.length >= maxLen) {
        const match = buffer.match(/(.+?[.!?\n])/);
        if (match) {
          chunks.push(match[1].trim());
          buffer = buffer.slice(match[1].length);
        }
      }
    }

    if (buffer.trim()) chunks.push(buffer.trim());
    return chunks;
  }

  function normalizeWhitespace(text) {
    return (text || "").replace(/\s+/g, " ").trim();
  }

  /* ================= HIGHLIGHT ================= */

  function clearHighlight() {
    highlightedMarks.forEach(mark => {
      const parent = mark.parentNode;
      if (!parent) return;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parent.normalize(); // merge the split text nodes back together
    });
    highlightedMarks = [];
  }

  // Build a fresh map of the page's text on each call (the DOM changes as we
  // wrap/unwrap <mark>s). Returns a per-character list of {node, offset}, a
  // whitespace-normalized string, and a map from normalized index -> char index.
  function buildTextMap() {
    const flatMap = [];   // one entry per raw character: { node, offset }
    let normText = "";
    const normMap = [];   // normMap[j] = index into flatMap for normalized char j
    let lastSpace = true; // collapse/trim leading whitespace

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (player.contains(node)) return NodeFilter.FILTER_REJECT; // skip our UI
        return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });

    while (walker.nextNode()) {
      const node = walker.currentNode;
      const val = node.nodeValue;
      for (let i = 0; i < val.length; i++) {
        const flatIndex = flatMap.length;
        flatMap.push({ node, offset: i });
        if (/\s/.test(val[i])) {
          if (!lastSpace) { normText += " "; normMap.push(flatIndex); lastSpace = true; }
        } else {
          normText += val[i]; normMap.push(flatIndex); lastSpace = false;
        }
      }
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

  function wrapRange(node, start, end) {
    try {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      const mark = document.createElement("mark");
      mark.style.backgroundColor = "rgba(156, 163, 175, 0.35)";
      mark.style.color = "inherit";
      mark.style.borderRadius = "2px";
      range.surroundContents(mark);
      highlightedMarks.push(mark);
      return mark;
    } catch (e) {
      return null; // range crossed an element boundary awkwardly — skip it
    }
  }

  function highlightChunk(rawChunk) {
    clearHighlight();
    const needle = rawChunk.replace(/\s+/g, " ").trim();
    if (!needle) return;

    const { flatMap, normText, normMap } = buildTextMap();
    const match = findMatch(normText, needle);
    if (!match) { lastMatchEnd = searchFrom; return; }

    const nStart = match.start;
    const nEnd = Math.min(nStart + match.len - 1, normMap.length - 1);
    lastMatchEnd = nStart + match.len; // next chunk searches from here

    // Walk the matched span, wrapping one <mark> per text node it spans.
    let first = null;
    let i = normMap[nStart];
    const endFlat = normMap[nEnd];
    while (i <= endFlat) {
      const node = flatMap[i].node;
      let j = i;
      while (j + 1 <= endFlat && flatMap[j + 1].node === node) j++;
      const mark = wrapRange(node, flatMap[i].offset, flatMap[j].offset + 1);
      if (mark && !first) first = mark;
      i = j + 1;
    }
    if (first) first.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  /* ================= TTS CORE ================= */

  // Strip characters that the speech engine reads aloud by name (quotation
  // marks of every style, Hebrew geresh/gershayim, and other stray symbols).
  // The highlight still uses the original text — only the spoken audio is cleaned.
  function cleanForSpeech(text) {
    return text
      .replace(/["'“”„‟‘’‛«»‹›′″׳״`]/g, "")   // quotation-like marks -> skip
      .replace(/[*_#~|^§¶•]/g, " ")            // symbols read aloud by name
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  function stopPlayback() {
    isPlaying = false;
    startToken++;               // cancel any in-flight startup pipeline
    speakToken++;                // invalidate any in-flight utterance handlers
    clearTimeout(speakStartTimer);
    speakStartTimer = null;
    clearTimeout(retryTimer);
    retryTimer = null;
    chunkRetryCount = 0;
    speechSynthesis.cancel();
    playBtn.textContent = "▶";
    clearHighlight();
  }

  function advance() {
    clearTimeout(retryTimer);
    retryTimer = null;
    searchFrom = lastMatchEnd;   // move the highlight cursor past this chunk
    currentChunk++;
    chunkRetryCount = 0;
    setTimeout(speakCurrentChunk, 15); // small gap; also avoids deep recursion
  }

  function retryCurrentChunk(myToken) {
    clearTimeout(speakStartTimer);
    speakStartTimer = null;
    if (myToken !== speakToken || !isPlaying) return;

    if (chunkRetryCount >= CHUNK_RETRY_LIMIT) {
      speakToken++;
      speechSynthesis.cancel();
      advance();
      return;
    }

    chunkRetryCount++;
    const retryToken = ++speakToken;
    speechSynthesis.cancel();
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (retryToken !== speakToken || !isPlaying) return;
      speakCurrentChunk();
    }, CHUNK_RETRY_DELAY_MS);
  }

  function speakCurrentChunk() {
    if (!isPlaying) return;
    if (currentChunk >= textQueue.length) { stopPlayback(); return; }

    const chunk = textQueue[currentChunk];

    const spoken = cleanForSpeech(chunk);
    if (!spoken) {
      highlightChunk(chunk);
      advance();
      return;
    } // nothing speakable (e.g. only quotes)

    const myToken = ++speakToken;
    clearTimeout(speakStartTimer);
    speakStartTimer = null;

    const voiceChoice = getVoice(spoken);
    utterance = new SpeechSynthesisUtterance(spoken);
    utterance.voice = voiceChoice.voice;
    utterance.lang = voiceChoice.lang;
    utterance.rate = speed;

    let started = false;
    utterance.onstart = () => {
      if (myToken !== speakToken || !isPlaying) return;
      started = true;
      clearTimeout(speakStartTimer);
      speakStartTimer = null;
      chunkRetryCount = 0;
    };

    utterance.onend = () => {
      clearTimeout(speakStartTimer);
      speakStartTimer = null;
      if (myToken !== speakToken || !isPlaying) return; // stale — ignore
      advance();
    };
    utterance.onerror = () => {
      clearTimeout(speakStartTimer);
      speakStartTimer = null;
      if (myToken !== speakToken || !isPlaying) return; // canceled on purpose
      retryCurrentChunk(myToken);
    };

    const queuedAt = Date.now();
    const checkSpeechStarted = () => {
      if (myToken !== speakToken || !isPlaying || started) return;

      if (speechSynthesis.speaking) {
        started = true;
        chunkRetryCount = 0;
        speakStartTimer = null;
        return;
      }

      if (speechSynthesis.pending && Date.now() - queuedAt < SPEAK_PENDING_TIMEOUT_MS) {
        speakStartTimer = setTimeout(checkSpeechStarted, SPEAK_WATCHDOG_POLL_MS);
        return;
      }

      retryCurrentChunk(myToken);
    };
    speakStartTimer = setTimeout(checkSpeechStarted, SPEAK_START_TIMEOUT_MS);

    speechSynthesis.speak(utterance);

    // Highlight after speech starts so long pages don't delay first audio.
    requestAnimationFrame(() => {
      if (myToken !== speakToken || !isPlaying) return;
      highlightChunk(chunk);
    });
  }

  // Re-speak the current chunk (used when speed/voice changes) without double
  // scheduling: bumping the token neutralizes the canceled utterance's handlers.
  function restartCurrentChunk() {
    if (!isPlaying) return;
    speakToken++;
    clearTimeout(speakStartTimer);
    speakStartTimer = null;
    clearTimeout(retryTimer);
    retryTimer = null;
    chunkRetryCount = 0;
    speechSynthesis.cancel();
    clearTimeout(restartTimer);
    restartTimer = setTimeout(speakCurrentChunk, 80);
  }

  // Read the whole page text, excluding the player's own labels.
  function readPageText() {
    const prevDisplay = player.style.display;
    setDisplay(player, "none");
    const text = document.body.innerText;
    setDisplay(player, prevDisplay || "flex");
    return text;
  }

  async function startPlayback(text, startFromNorm = 0, maxVoiceWaitMs = VOICE_READY_TIMEOUT_MS) {
    const myStart = ++startToken;
    playBtn.textContent = "…";

    // Load settings first, then wait only briefly for voices to avoid laggy starts.
    await settingsReady;
    if (myStart !== startToken) return;
    await Promise.race([
      voicesReady,
      new Promise(resolve => setTimeout(resolve, Math.max(0, maxVoiceWaitMs)))
    ]);
    if (myStart !== startToken) return;

    textQueue = splitText(text);
    if (!textQueue.length) {
      isPlaying = false;
      playBtn.textContent = "▶";
      return;
    }
    currentChunk = 0;
    searchFrom = startFromNorm;
    lastMatchEnd = startFromNorm;
    chunkRetryCount = 0;
    isPlaying = true;
    playBtn.textContent = "⏸";

    speakCurrentChunk();
  }

  function collectTextFromElement(el) {
    const blocks = Array.from(document.querySelectorAll(READABLE))
      .filter(node => !node.querySelector(READABLE));
    let index = blocks.indexOf(el);
    if (index === -1) index = blocks.findIndex(node => el.contains(node));

    if (index !== -1) {
      const text = blocks
        .slice(index)
        .map(node => (node.innerText || "").trim())
        .filter(Boolean)
        .join("\n");
      if (text) return text;
    }

    const from = document.createRange();
    from.selectNodeContents(document.body);
    from.setStartBefore(el);
    return from.toString();
  }

  function normalizedOffsetBeforeElement(el) {
    const range = document.createRange();
    range.selectNodeContents(document.body);
    range.setEndBefore(el);
    return normalizeWhitespace(range.toString()).length;
  }

  // Play from a specific paragraph/element to the end of the page.
  async function playFromElement(el) {
    if (isPlaying) stopPlayback();

    const text = collectTextFromElement(el);
    if (!text || !text.trim()) return;
    const startFromNorm = normalizedOffsetBeforeElement(el);

    // Fast start for paragraph-play: avoid the extra full-page pre-scan and keep
    // voice wait tiny so audio begins quickly from the hover play button.
    await startPlayback(text, startFromNorm, 50);
  }

  /* ================= CONTROLS ================= */

  playBtn.onclick = async () => {
    if (isPlaying) { stopPlayback(); return; }
    const selection = window.getSelection().toString();
    await startPlayback(selection || readPageText(), 0);
  };

  /* ---- SPEED UI ---- */

  speedLabel.onclick = (e) => {
    e.stopPropagation();
    speedOpen = !speedOpen;
    setDisplay(speedSlider, speedOpen ? "block" : "none");
  };

  speedSlider.oninput = async (e) => {
    speed = parseFloat(e.target.value);
    speedLabel.textContent = speed.toFixed(2) + "x";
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
    const w = player.offsetWidth, h = player.offsetHeight;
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

  const READABLE = "p, li, blockquote, h1, h2, h3, h4, h5, h6";
  const HOVER_SIZE = 26;
  const HOVER_MARGIN = 60;  // generous zone so you can roam off the text line to click
  let hoverEl = null;
  let hoverHideTimer = null;

  function cancelHide() { if (hoverHideTimer) { clearTimeout(hoverHideTimer); hoverHideTimer = null; } }
  // Arm at most one timer; repeated calls while roaming outside must not keep resetting it.
  function scheduleHide() { if (!hoverHideTimer) hoverHideTimer = setTimeout(hideHoverBtn, 320); }

  function hideHoverBtn() {
    cancelHide();
    setDisplay(hoverBtn, "none");
    hoverEl = null;
  }

  // Right-to-left text (e.g. Hebrew) reads from the right, so the button belongs on
  // the right; left gutter otherwise.
  function isRTL(el) {
    try { if (getComputedStyle(el).direction === "rtl") return true; } catch (e) {}
    return /[֐-׿؀-ۿ܀-߿]/.test(el.innerText || "");
  }

  function positionHoverBtn(el) {
    const rect = el.getBoundingClientRect();
    const viewLeft = window.scrollX;
    const viewRight = window.scrollX + document.documentElement.clientWidth;
    let left;
    if (isRTL(el)) {
      left = rect.right + window.scrollX + 6;                       // right gutter
      if (left + HOVER_SIZE > viewRight - 2) left = rect.right + window.scrollX - HOVER_SIZE - 4;
    } else {
      left = rect.left + window.scrollX - HOVER_SIZE - 6;           // left gutter
      if (left < viewLeft + 2) left = rect.left + window.scrollX + 4;
    }
    setPosition(hoverBtn, left, rect.top + window.scrollY + 2);
  }

  function showHoverBtnFor(el) {
    if (((el.innerText || "").trim()).length < 12) return; // skip tiny blocks
    cancelHide();
    hoverEl = el;
    positionHoverBtn(el);
    setDisplay(hoverBtn, "flex");
  }

  function nearRect(rect, x, y, m) {
    return x >= rect.left - m && x <= rect.right + m && y >= rect.top - m && y <= rect.bottom + m;
  }

  document.addEventListener("mouseover", (e) => {
    if (!enabled || dragging) return;
    if (e.target === hoverBtn || player.contains(e.target)) { cancelHide(); return; }
    const el = e.target.closest && e.target.closest(READABLE);
    if (el && el !== hoverEl) showHoverBtnFor(el);
  });

  // Keep the button alive while the pointer stays within a margin of the paragraph
  // OR the button, so moving off the text line to reach the button doesn't lose it.
  document.addEventListener("mousemove", (e) => {
    if (!enabled || dragging || !hoverEl) return;
    const near = nearRect(hoverEl.getBoundingClientRect(), e.clientX, e.clientY, HOVER_MARGIN) ||
                 nearRect(hoverBtn.getBoundingClientRect(), e.clientX, e.clientY, HOVER_MARGIN);
    if (near) cancelHide(); else scheduleHide();
  });

  hoverBtn.addEventListener("mouseenter", () => {
    cancelHide();
    hoverBtn.style.setProperty("background", "rgba(70,70,70,0.55)", "important");
    hoverBtn.style.setProperty("color", "rgba(255,255,255,0.95)", "important");
  });
  hoverBtn.addEventListener("mouseleave", () => {
    hoverBtn.style.setProperty("background", "rgba(70,70,70,0.30)", "important");
    hoverBtn.style.setProperty("color", "rgba(255,255,255,0.82)", "important");
  });

  hoverBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const el = hoverEl;
    hideHoverBtn();
    if (el) playFromElement(el);
  });

  /* ---- CLOSE MENUS ON OUTSIDE CLICK ---- */

  document.addEventListener("click", () => {
    speedOpen = false;
    setDisplay(speedSlider, "none");
  });

})();
