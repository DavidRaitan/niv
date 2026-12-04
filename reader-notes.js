// Notes for Niv's PDF and file reader: a right sidebar, hidden until the
// sidebar icon at the right end of the toolbar opens it (same icon closes). Saved per document in storage.local
// (nivNotes, newest 100). Niv never reads the panel aloud (data-niv-ignore).
(function () {
  "use strict";
  const STORE = "nivNotes";
  const OPEN_KEY = "nivNotesOpen";
  const actions = document.querySelector(".pdf-actions");
  if (!actions || !globalThis.chrome?.storage?.local) return;

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.id = "notes-toggle";
  toggle.className = "sidebar-toggle";
  toggle.innerHTML = `<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" fill="none"
    stroke="currentColor" stroke-width="1.6"><rect x="2.5" y="3.5" width="15" height="13" rx="3"/>
    <line x1="12.5" y1="3.5" x2="12.5" y2="16.5"/></svg>`;
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", "niv-notes");
  toggle.setAttribute("aria-label", "Show sidebar");
  toggle.title = "Notes";
  actions.append(toggle);

  const panel = document.createElement("aside");
  panel.id = "niv-notes";
  panel.inert = true;
  panel.setAttribute("data-niv-ignore", "");
  panel.setAttribute("aria-label", "Notes");
  panel.innerHTML = `
    <div class="notes-head" role="tablist">
      <button type="button" role="tab" class="side-tab" data-tab="notes" aria-selected="true">Notes</button>
      <button type="button" role="tab" class="side-tab" data-tab="ask" aria-selected="false">Ask</button>
      <span class="notes-state" role="status"></span>
    </div>
    <section class="side-pane" data-pane="notes">
      <textarea class="notes-text" spellcheck="true" placeholder="Write anything about this document. Notes save as you type and stay with this file."></textarea>
      <div class="notes-foot"><button type="button" class="notes-download">Download notes</button></div>
    </section>
    <section class="side-pane" data-pane="ask" hidden>
      <div class="ask-setup" hidden>
        <p>Ask questions about this document with a free Cloudflare AI account.</p>
        <button type="button" class="ask-settings">Add your Cloudflare key</button>
      </div>
      <div class="ask-log" aria-live="polite"></div>
      <form class="ask-form">
        <textarea class="ask-input" rows="2" placeholder="Ask about this document… (select text to ask about just that)"></textarea>
        <div class="ask-row">
          <label class="ask-web-label"><input type="checkbox" class="ask-web"> Search the web</label>
          <button type="submit" class="ask-send">Ask</button>
        </div>
      </form>
    </section>`;
  document.body.append(panel);
  const area = panel.querySelector(".notes-text");
  const state = panel.querySelector(".notes-state");

  const documentKey = () => `${location.pathname}${location.search}|${document.title}`;
  let loadedKey = "";
  let saveTimer = 0;

  async function load() {
    const key = documentKey();
    const notes = (await chrome.storage.local.get(STORE))[STORE] || {};
    loadedKey = key;
    area.value = notes[key]?.text || "";
    state.textContent = "";
    toggle.classList.toggle("has-notes", !!area.value.trim());
  }

  async function save() {
    const key = loadedKey || documentKey();
    const notes = { ...((await chrome.storage.local.get(STORE))[STORE] || {}) };
    const text = area.value;
    if (text.trim()) notes[key] = { text, savedAt: Date.now() };
    else delete notes[key];
    const kept = Object.entries(notes).sort((a, b) => b[1].savedAt - a[1].savedAt).slice(0, 100);
    await chrome.storage.local.set({ [STORE]: Object.fromEntries(kept) });
    state.textContent = "Saved";
    toggle.classList.toggle("has-notes", !!text.trim());
  }

  const isOpen = () => panel.classList.contains("open");
  function show(open, remember = true) {
    panel.classList.toggle("open", open);
    panel.inert = !open;
    document.body.classList.toggle("notes-open", open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Hide sidebar" : "Show sidebar");
    if (open) area.focus({ preventScroll: true });
    if (remember) chrome.storage.local.set({ [OPEN_KEY]: open });
  }

  area.addEventListener("input", () => {
    state.textContent = "";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => save().catch(() => { state.textContent = "Not saved"; }), 400);
  });
  // Keys typed in the notes must not reach page shortcuts or the player.
  area.addEventListener("keydown", event => event.stopPropagation());
  toggle.addEventListener("click", () => show(!isOpen()));
  panel.addEventListener("keydown", event => { if (event.key === "Escape") { show(false); toggle.focus(); } });
  // The sidebar starts right under the toolbar, whatever its height.
  const bar = document.querySelector(".pdf-toolbar");
  const fitUnderToolbar = () => document.documentElement.style.setProperty("--niv-toolbar-h", `${bar?.offsetHeight || 56}px`);
  fitUnderToolbar();
  if (bar && globalThis.ResizeObserver) new ResizeObserver(fitUnderToolbar).observe(bar);
  panel.querySelector(".notes-download").addEventListener("click", () => {
    const name = (document.title || "notes").replace(/\s+—\s+Niv.*$/, "").replace(/[\\/:*?"<>|]+/g, "-");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([area.value], { type: "text/plain" }));
    link.download = `${name} notes.txt`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });

  // A file opened from the picker changes the title: switch to its notes.
  const title = document.querySelector("title");
  if (title) new MutationObserver(() => {
    if (documentKey() === loadedKey) return;
    const pending = saveTimer;
    clearTimeout(saveTimer);
    saveTimer = 0;
    (pending ? save() : Promise.resolve()).catch(() => {}).then(load).catch(() => {});
  }).observe(title, { childList: true, characterData: true, subtree: true });

  // ---- Tabs: Notes | Ask ----
  function selectTab(name) {
    for (const tab of panel.querySelectorAll(".side-tab")) tab.setAttribute("aria-selected", String(tab.dataset.tab === name));
    for (const pane of panel.querySelectorAll(".side-pane")) pane.hidden = pane.dataset.pane !== name;
    state.textContent = "";
    (name === "ask" ? askInput : area).focus({ preventScroll: true });
    if (name === "ask") refreshAskSetup();
  }
  panel.querySelectorAll(".side-tab").forEach(tab => tab.addEventListener("click", () => selectTab(tab.dataset.tab)));

  // ---- Ask: Cloudflare AI about this document (background does the call) ----
  const askLog = panel.querySelector(".ask-log");
  const askForm = panel.querySelector(".ask-form");
  const askInput = panel.querySelector(".ask-input");
  const askWeb = panel.querySelector(".ask-web");
  const askSetup = panel.querySelector(".ask-setup");
  const history = [];

  async function refreshAskSetup() {
    const { nivCloudflare = {} } = await chrome.storage.local.get("nivCloudflare");
    const ready = !!(nivCloudflare.accountId && nivCloudflare.token);
    askSetup.hidden = ready;
    askForm.hidden = !ready;
  }
  panel.querySelector(".ask-settings").addEventListener("click", () => chrome.runtime.openOptionsPage());
  chrome.storage.onChanged?.addListener(changes => { if (changes.nivCloudflare) refreshAskSetup(); });

  function addBubble(role, text, sources = []) {
    const bubble = document.createElement("div");
    bubble.className = `ask-msg ${role}`;
    bubble.textContent = text;
    if (sources.length) {
      const list = document.createElement("ol");
      list.className = "ask-sources";
      for (const source of sources) {
        const item = document.createElement("li");
        const link = document.createElement("a");
        link.href = source.url; link.target = "_blank"; link.rel = "noopener";
        link.textContent = source.title || source.url;
        item.append(link);
        list.append(item);
      }
      bubble.append(list);
    }
    askLog.append(bubble);
    askLog.scrollTop = askLog.scrollHeight;
    return bubble;
  }

  function documentContext() {
    const selected = String(window.getSelection?.() || "").trim();
    if (selected.length > 20) return `(The reader selected this part)\n${selected}`;
    return document.getElementById("niv-pdf-document")?.innerText || "";
  }

  askForm.addEventListener("submit", async event => {
    event.preventDefault();
    const question = askInput.value.trim();
    if (!question) return;
    askInput.value = "";
    addBubble("user", question);
    const pending = addBubble("assistant pending", askWeb.checked ? "Searching and thinking…" : "Thinking…");
    const reply = await chrome.runtime.sendMessage({
      type: "NIV_ASK", question, context: documentContext(), title: document.title,
      history: history.slice(-6), web: askWeb.checked
    }).catch(error => ({ error: String(error.message || error) }));
    pending.remove();
    if (reply?.needsSetup) { refreshAskSetup(); return; }
    if (reply?.error || !reply?.answer) { addBubble("assistant error", reply?.error || "No answer came back. Try again."); return; }
    history.push({ role: "user", content: question }, { role: "assistant", content: reply.answer });
    addBubble("assistant", reply.answer, reply.sources || []);
  });
  askInput.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); askForm.requestSubmit(); }
  });

  load().catch(() => {});
  chrome.storage.local.get(OPEN_KEY).then(value => { if (value[OPEN_KEY]) show(true, false); }).catch(() => {});
})();
