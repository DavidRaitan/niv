// Notes for Niv's PDF and file reader: a quiet side panel, hidden until the
// toolbar "Notes" button opens it. Saved per document in storage.local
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
  toggle.textContent = "Notes";
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", "niv-notes");
  actions.prepend(toggle);

  const panel = document.createElement("aside");
  panel.id = "niv-notes";
  panel.hidden = true;
  panel.setAttribute("data-niv-ignore", "");
  panel.setAttribute("aria-label", "Notes");
  panel.innerHTML = `
    <div class="notes-head">
      <strong>Notes</strong>
      <span class="notes-state" role="status"></span>
      <button type="button" class="notes-close" aria-label="Hide notes">✕</button>
    </div>
    <textarea spellcheck="true" placeholder="Write anything about this document. Notes save as you type and stay with this file."></textarea>
    <div class="notes-foot"><button type="button" class="notes-download">Download notes</button></div>`;
  document.body.append(panel);
  const area = panel.querySelector("textarea");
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

  function show(open, remember = true) {
    panel.hidden = !open;
    document.body.classList.toggle("notes-open", open);
    toggle.setAttribute("aria-expanded", String(open));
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
  toggle.addEventListener("click", () => show(panel.hidden));
  panel.querySelector(".notes-close").addEventListener("click", () => show(false));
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

  load().catch(() => {});
  chrome.storage.local.get(OPEN_KEY).then(value => { if (value[OPEN_KEY]) show(true, false); }).catch(() => {});
})();
