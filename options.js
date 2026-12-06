// Niv settings: a normal tab, opened from the Niv panel, the icon menu or the reader sidebar.
// Everything here is stored in chrome.storage.local, which the player and the
// background read and follow live, so changes apply without a reload.
(function () {
  "use strict";

  const LANGUAGES = [
    { code: "en", language: "en-US", label: "English", sample: "This is how Niv will read English." },
    { code: "he", language: "he-IL", label: "Hebrew", sample: "כך ניב יקרא טקסט בעברית." },
    { code: "es", language: "es-ES", label: "Spanish", sample: "Así leerá Niv un texto en español." }
  ];

  const $ = id => document.getElementById(id);
  const autoRead = $("auto-read");
  const pdfAutoOpen = $("pdf-auto-open");
  const speed = $("speed");
  const speedValue = $("speed-value");
  const voiceRows = $("voice-rows");

  // Better voices first: Chrome's online voices and the downloadable
  // Enhanced / Premium versions sound far more natural than the defaults.
  function quality(voice) {
    const name = String(voice.voiceName || "");
    if (/premium|neural|natural/i.test(name)) return 0;
    if (/enhanced/i.test(name)) return 1;
    if (/^google /i.test(name)) return 2;
    return 3;
  }

  function voicesFor(voices, code) {
    return voices
      .filter(voice => String(voice.lang || "").toLowerCase().startsWith(code))
      .sort((a, b) => quality(a) - quality(b) || a.voiceName.localeCompare(b.voiceName));
  }

  function showSpeed(value) {
    speedValue.textContent = Number(Number(value).toFixed(2)) + "×";
  }

  async function render() {
    const settings = await chrome.storage.local.get(["ttsAutoRead", "nivPdfAutoOpen", "ttsSpeed", "ttsPreferredVoices"]);
    autoRead.checked = !!settings.ttsAutoRead;
    pdfAutoOpen.checked = settings.nivPdfAutoOpen !== false; // on unless turned off
    speed.value = Number.isFinite(settings.ttsSpeed) ? settings.ttsSpeed : 1;
    showSpeed(speed.value);

    const preferred = settings.ttsPreferredVoices || {};
    const voices = await chrome.tts.getVoices();
    voiceRows.textContent = "";
    for (const language of LANGUAGES) {
      const options = voicesFor(voices, language.code);
      if (!options.length) continue;
      const row = document.createElement("div");
      row.className = "voice";
      const id = "voice-" + language.code;
      const label = document.createElement("label");
      label.htmlFor = id;
      label.textContent = language.label;
      const select = document.createElement("select");
      select.id = id;
      select.append(new Option("Niv's choice", ""));
      for (const voice of options) select.append(new Option(voice.voiceName, voice.voiceName));
      select.value = options.some(voice => voice.voiceName === preferred[language.code])
        ? preferred[language.code] : "";
      select.onchange = async () => {
        const current = (await chrome.storage.local.get("ttsPreferredVoices")).ttsPreferredVoices || {};
        if (select.value) current[language.code] = select.value;
        else delete current[language.code];
        await chrome.storage.local.set({ ttsPreferredVoices: current });
        preview(language);
      };
      const play = document.createElement("button");
      play.type = "button";
      play.className = "preview";
      play.textContent = "▶";
      play.title = "Hear this voice";
      play.setAttribute("aria-label", "Hear the " + language.label + " voice");
      play.onclick = () => preview(language);
      row.append(label, select, play);
      voiceRows.append(row);
    }
  }

  // The background picks the voice exactly as it will when reading, so the
  // preview always matches (including "Niv's choice").
  function preview(language) {
    chrome.runtime.sendMessage({ type: "PREVIEW_VOICE", text: language.sample, language: language.language })
      .catch(() => {});
  }

  autoRead.onchange = () => chrome.storage.local.set({ ttsAutoRead: autoRead.checked });
  pdfAutoOpen.onchange = () => chrome.storage.local.set({ nivPdfAutoOpen: pdfAutoOpen.checked });
  speed.oninput = () => {
    showSpeed(speed.value);
    chrome.storage.local.set({ ttsSpeed: Number(speed.value) });
  };
  // Read-from-here ▶: strength and color. Same values as hoverLookCss in tts-player.js.
  const HOVER_COLORS = [
    { id: "graphite", label: "Graphite", rgb: "70, 70, 70" },
    { id: "plum", label: "Plum", rgb: "107, 63, 160" },
    { id: "teal", label: "Teal", rgb: "15, 118, 110" },
    { id: "amber", label: "Amber", rgb: "180, 83, 9" },
    { id: "rose", label: "Rose", rgb: "190, 18, 60" }
  ];
  const HOVER_ALPHA = { subtle: 0.30, medium: 0.60, strong: 0.88 };
  const hoverColors = $("hover-colors"), lookSample = $("look-sample");
  for (const color of HOVER_COLORS) {
    const swatch = document.createElement("label");
    swatch.className = "swatch";
    swatch.title = color.label;
    swatch.style.setProperty("--swatch", `rgb(${color.rgb})`);
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "hover-color";
    input.value = color.id;
    input.setAttribute("aria-label", color.label);
    swatch.append(input);
    hoverColors.append(swatch);
  }
  const radios = name => [...document.querySelectorAll(`input[name="${name}"]`)];
  function showHoverLook({ nivHoverStrength = "subtle", nivHoverColor = "graphite" }) {
    const strength = HOVER_ALPHA[nivHoverStrength] ? nivHoverStrength : "subtle";
    const color = HOVER_COLORS.find(item => item.id === nivHoverColor) || HOVER_COLORS[0];
    radios("hover-strength").forEach(input => { input.checked = input.value === strength; });
    radios("hover-color").forEach(input => { input.checked = input.value === color.id; });
    lookSample.style.background = `rgba(${color.rgb}, ${HOVER_ALPHA[strength]})`;
  }
  chrome.storage.local.get(["nivHoverStrength", "nivHoverColor"]).then(showHoverLook);
  for (const [name, key] of [["hover-strength", "nivHoverStrength"], ["hover-color", "nivHoverColor"]]) {
    radios(name).forEach(input => input.addEventListener("change", async () => {
      await chrome.storage.local.set({ [key]: input.value });
      showHoverLook(await chrome.storage.local.get(["nivHoverStrength", "nivHoverColor"]));
    }));
  }

  // "Use your own API key" for Ask (optional): Cloudflare (nivCloudflare) or a
  // key for OpenAI / Anthropic / OpenRouter (nivAskKeys). Keys stay in
  // chrome.storage.local and background.js sends each only to its provider.
  const cfAccount = $("cf-account"), cfToken = $("cf-token"), cfState = $("cf-state");
  const askProvider = $("ask-provider"), askKey = $("ask-key"), orModel = $("or-model"), providerNote = $("ask-provider-note");
  const PRIVACY = name => `The key stays on this computer. Your question and the document go only to ${name}, billed to your account; web searches go to DuckDuckGo.`;
  const PROVIDER_NOTES = {
    cloudflare: "Free. In Cloudflare, open AI → Workers AI → “Use REST API” to get both. Your question and the document go to Cloudflare; web searches go to DuckDuckGo.",
    openai: "Get a key at platform.openai.com → API keys. Niv uses GPT-6 Luna, OpenAI’s low-cost model. " + PRIVACY("OpenAI"),
    anthropic: "Get a key at console.anthropic.com → API keys. Niv uses Claude Sonnet 5.5. " + PRIVACY("Anthropic"),
    openrouter: "One key for many models: get it at openrouter.ai → Keys. Leave Model empty for GPT-6 Luna, or paste any model ID from openrouter.ai/models. " + PRIVACY("OpenRouter")
  };
  let askSettings = {};
  const showAskProvider = () => {
    const provider = askProvider.value;
    document.querySelectorAll("[data-for]").forEach(row => { row.hidden = !row.dataset.for.split(" ").includes(provider); });
    const { nivCloudflare = {}, nivAskKeys = {}, nivOpenRouterModel = "" } = askSettings;
    cfAccount.value = nivCloudflare.accountId || "";
    cfToken.value = nivCloudflare.token || "";
    askKey.value = nivAskKeys[provider] || "";
    orModel.value = nivOpenRouterModel;
    const saved = provider === "cloudflare" ? nivCloudflare.accountId && nivCloudflare.token : nivAskKeys[provider];
    cfState.textContent = saved ? "Saved." : "";
    providerNote.textContent = PROVIDER_NOTES[provider] || "";
  };
  const loadAsk = async () => {
    askSettings = await chrome.storage.local.get(["nivAskProvider", "nivCloudflare", "nivAskKeys", "nivOpenRouterModel"]);
    askProvider.value = PROVIDER_NOTES[askSettings.nivAskProvider] ? askSettings.nivAskProvider : "cloudflare";
    showAskProvider();
  };
  loadAsk();
  askProvider.onchange = async () => {
    await chrome.storage.local.set({ nivAskProvider: askProvider.value });
    await loadAsk();
  };
  const saveCloudflare = async () => {
    const accountId = cfAccount.value.trim(), token = cfToken.value.trim();
    await chrome.storage.local.set({ nivCloudflare: { accountId, token } });
    await loadAsk();
  };
  cfAccount.onchange = saveCloudflare;
  cfToken.onchange = saveCloudflare;
  askKey.onchange = async () => {
    const { nivAskKeys = {} } = await chrome.storage.local.get("nivAskKeys");
    await chrome.storage.local.set({ nivAskKeys: { ...nivAskKeys, [askProvider.value]: askKey.value.trim() } });
    await loadAsk();
  };
  orModel.onchange = async () => {
    await chrome.storage.local.set({ nivOpenRouterModel: orModel.value.trim() });
    await loadAsk();
  };
  const askCode = $("ask-code");
  chrome.storage.local.get("nivAskCode").then(({ nivAskCode = "" }) => { askCode.value = nivAskCode; });
  askCode.onchange = () => chrome.storage.local.set({ nivAskCode: askCode.value.trim() });

  // Dictation: default language (empty = from the browser) and, where Chrome
  // offers it, an on-device download so dictation works offline.
  const dictationLang = $("dictation-lang"), offlineRow = $("offline-row"), offlineState = $("offline-state"), offlineGet = $("offline-get");
  const Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
  const chosenLang = () => dictationLang.value || (/^he/i.test(navigator.language) ? "he-IL" : /^es/i.test(navigator.language) ? "es-ES" : "en-US");
  async function showOffline() {
    if (!Recognition?.available || !Recognition?.install) return;
    let status = "unavailable";
    try { status = await Recognition.available({ langs: [chosenLang()], processLocally: true }); } catch {}
    offlineRow.hidden = status === "unavailable";
    offlineGet.hidden = status === "available";
    offlineGet.disabled = status === "downloading";
    offlineState.textContent = status === "available" ? "Downloaded. Dictation in this language works offline."
      : status === "downloading" ? "Downloading…" : "Download this language to your computer so dictation works offline.";
  }
  chrome.storage.local.get("nivDictationLang").then(({ nivDictationLang = "" }) => { dictationLang.value = nivDictationLang; showOffline(); });
  dictationLang.onchange = () => {
    if (dictationLang.value) chrome.storage.local.set({ nivDictationLang: dictationLang.value });
    else chrome.storage.local.remove("nivDictationLang");
    showOffline();
  };
  offlineGet.onclick = async () => {
    offlineGet.disabled = true;
    offlineState.textContent = "Downloading…";
    let ok = false;
    try { ok = await Recognition.install({ langs: [chosenLang()], processLocally: true }); } catch {}
    if (!ok) offlineState.textContent = "Chrome could not download it. Try again later.";
    else showOffline();
    offlineGet.disabled = false;
  };

  $("shortcuts").onclick = () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
  chrome.commands?.getAll?.(commands => {
    // Only shortcuts that have keys are listed; the rest are one line.
    const list = $("shortcut-list");
    list.textContent = "";
    const set = commands.filter(command => command.shortcut && command.description);
    set.forEach((command, index) => {
      if (index) list.append(" · ");
      const key = document.createElement("kbd");
      key.textContent = command.shortcut;
      list.append(`${command.description.replace(/ with Niv$/, "")}: `, key);
    });
    const unset = commands.some(command => !command.shortcut && command.name !== "_execute_action");
    if (unset) list.append(set.length ? ". You can add keys for play/pause and previous/next sentence." : "Add keys for play/pause and previous/next sentence.");
  });

  // Keep the page in step when the icon menu or the player changes a setting.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.ttsAutoRead) autoRead.checked = !!changes.ttsAutoRead.newValue;
    if (changes.nivPdfAutoOpen) pdfAutoOpen.checked = changes.nivPdfAutoOpen.newValue !== false;
    if (changes.ttsSpeed && document.activeElement !== speed) {
      speed.value = changes.ttsSpeed.newValue;
      showSpeed(speed.value);
    }
  });

  render();
})();
