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
  // Highlights and memory (1.15): the end-of-chapter card and the panel's
  // "From your reading" cards a day.
  const chapterPrompt = document.getElementById("chapter-prompt");
  chrome.storage.local.get(["nivChapterPrompt", "nivReviewPerDay"]).then(values => {
    chapterPrompt.checked = values.nivChapterPrompt !== false;
    const perDay = String(values.nivReviewPerDay ?? 1);
    for (const radio of document.querySelectorAll('input[name="review-per-day"]')) radio.checked = radio.value === perDay;
  });
  chapterPrompt.onchange = () => chrome.storage.local.set({ nivChapterPrompt: chapterPrompt.checked });
  for (const radio of document.querySelectorAll('input[name="review-per-day"]')) {
    radio.onchange = () => { if (radio.checked) chrome.storage.local.set({ nivReviewPerDay: Number(radio.value) }); };
  }
  speed.oninput = () => {
    showSpeed(speed.value);
    chrome.storage.local.set({ ttsSpeed: Number(speed.value) });
  };
  // Settings → Color (nivAccent, accent.js) and Strength (nivHoverStrength):
  // how strong the reading highlight, the ▶ and tinted rows look. Graphite +
  // Subtle is the default; "Reset to default" shows only when they differ.
  const HOVER_ALPHA = { subtle: 0.30, medium: 0.60, strong: 0.88 };
  const accentColors = $("accent-colors"), accentName = $("accent-name"), lookSample = $("look-sample");
  const lookChunk = $("look-chunk"), lookWord = $("look-word"), lookReset = $("look-reset");
  for (const color of NivAccent.ACCENTS) {
    const swatch = document.createElement("label");
    swatch.className = "swatch";
    swatch.title = color.label;
    swatch.style.setProperty("--swatch-light", color.light);
    swatch.style.setProperty("--swatch-dark", color.dark);
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "accent";
    input.value = color.id;
    input.setAttribute("aria-label", color.label);
    swatch.append(input);
    accentColors.append(swatch);
  }
  const radios = name => [...document.querySelectorAll(`input[name="${name}"]`)];
  function showLook({ nivHoverStrength, nivAccent }) {
    const strength = NivAccent.strength(nivHoverStrength);
    const color = NivAccent.find(nivAccent), look = NivAccent.look(color.id, strength);
    radios("hover-strength").forEach(input => { input.checked = input.value === strength; });
    radios("accent").forEach(input => { input.checked = input.value === color.id; });
    accentName.textContent = color.label;
    lookSample.style.background = `rgba(${look.hoverRgb}, ${HOVER_ALPHA[strength]})`;
    lookChunk.style.background = look.chunk;
    lookWord.style.background = look.word;
    lookWord.style.color = look.wordInk;
    lookReset.hidden = NivAccent.isDefault(color.id, strength);
  }
  const loadLook = async () => showLook(await chrome.storage.local.get(NivAccent.KEYS));
  loadLook();
  for (const [name, key] of [["hover-strength", "nivHoverStrength"], ["accent", "nivAccent"]]) {
    radios(name).forEach(input => input.addEventListener("change", async () => {
      await chrome.storage.local.set({ [key]: input.value });
      await loadLook();
    }));
  }
  lookReset.addEventListener("click", async () => {
    await chrome.storage.local.remove(NivAccent.KEYS);
    await loadLook();
    radios("accent").find(input => input.checked)?.focus();
  });

  // Settings → Toolbar icon (nivToolbarIcon): Match Chrome (default), Black or
  // White. background.js applies it; this page also reports Chrome's light/dark
  // mode, so going back to Match Chrome always has a fresh reading.
  chrome.runtime.sendMessage({ type: "NIV_THEME", dark: matchMedia("(prefers-color-scheme: dark)").matches })?.catch?.(() => {});
  const TOOLBAR_ICON_CHOICES = ["auto", "black", "white"];
  chrome.storage.local.get("nivToolbarIcon").then(({ nivToolbarIcon }) => {
    const choice = TOOLBAR_ICON_CHOICES.includes(nivToolbarIcon) ? nivToolbarIcon : "auto";
    radios("toolbar-icon").forEach(input => { input.checked = input.value === choice; });
  });
  radios("toolbar-icon").forEach(input => input.addEventListener("change", () => {
    chrome.storage.local.set({ nivToolbarIcon: input.value });
  }));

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

  // Your notes: back up everything in Niv's store (niv-store.js) to one JSON
  // file, and restore one by merging (the newer version of each note wins).
  const notesState = $("notes-state");
  const tell = text => { notesState.textContent = text; };
  $("notes-backup").onclick = async () => {
    try {
      await NivStore.ready();
      const data = await NivStore.backup();
      const count = data.stores.notes.filter(note => !note.deleted).length;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
      link.download = `niv-notes-backup-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      tell(`Saved ${count} note${count === 1 ? "" : "s"}.`);
    } catch (error) {
      tell(`Could not make the backup: ${error.message || error}`);
    }
  };
  const restoreFile = $("notes-restore-file");
  $("notes-restore").onclick = () => restoreFile.click();
  restoreFile.onchange = async () => {
    const file = restoreFile.files?.[0];
    restoreFile.value = "";
    if (!file) return;
    try {
      await NivStore.ready();
      const result = await NivStore.restore(JSON.parse(await file.text()));
      const changed = result.notes.added + result.notes.updated;
      tell(changed ? `Restored ${changed} note${changed === 1 ? "" : "s"}.` : "Nothing new: every note in the file is already here.");
    } catch (error) {
      tell(error instanceof SyntaxError ? "This is not a Niv backup file." : `Could not restore: ${error.message || error}`);
    }
  };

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
