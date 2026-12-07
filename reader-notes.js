// Notes for Niv's PDF and file reader: a right sidebar, hidden until the
// sidebar icon at the right end of the toolbar opens it (same icon closes). Saved per document in Niv's
// store (niv-store.js, IndexedDB "notes", no count limit; before 1.13 it was chrome.storage.local nivNotes,
// moved there once by NivStore.ready()). Niv never reads the panel aloud (data-niv-ignore).
(function () {
  "use strict";
  const OPEN_KEY = "nivNotesOpen";
  const actions = document.querySelector(".pdf-actions");
  const store = globalThis.NivStore;
  if (!actions || !globalThis.chrome?.storage?.local || !store) return;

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
    <div class="notes-resize" role="separator" aria-orientation="vertical" aria-label="Drag to resize the sidebar" title="Drag to resize · double-click for wide" tabindex="0"></div>
    <div class="notes-head">
      <div class="side-tabs" role="tablist">
        <button type="button" role="tab" class="side-tab" data-tab="notes" aria-selected="true">Notes</button>
        <button type="button" role="tab" class="side-tab" data-tab="ask" aria-selected="false">Ask</button>
        <button type="button" role="tab" class="side-tab" data-tab="audio" aria-selected="false">Audiobook</button>
      </div>
      <a class="side-library" href="highlights.html" title="Every highlight, note and chapter summary">Highlights</a>
      <a class="side-library" href="library.html" title="Your library: every book in your library folder">Library</a>
    </div>
    <section class="side-pane" data-pane="notes">
      <div class="fmt">
        <button type="button" class="fmt-toggle" aria-expanded="false" aria-controls="niv-fmt-bar" title="Formatting">
          <span class="fmt-aa">Aa</span><svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6l4 4-4 4"/></svg>
        </button>
        <div class="fmt-bar" id="niv-fmt-bar" role="toolbar" aria-label="Formatting" hidden>
          <div class="fmt-styles" role="group" aria-label="Text style">
            <button type="button" data-style="H1" title="Title">Title</button>
            <span class="fmt-heading">
              <button type="button" data-style="H2" class="fmt-heading-main" title="Heading · hold for more levels">Heading</button><button type="button" class="fmt-more" aria-haspopup="menu" aria-expanded="false" aria-label="Heading levels" title="Heading levels"><svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5l3 3 3-3"/></svg></button>
            </span>
            <button type="button" data-style="H3" class="fmt-wide-only" title="Subheading">Subheading</button>
            <button type="button" data-style="P" title="Body text">Body</button>
          </div>
          <span class="fmt-sep"></span>
          <button type="button" data-cmd="bold" title="Bold (⌘B)"><b>B</b></button>
          <button type="button" data-cmd="italic" title="Italic (⌘I)"><i>I</i></button>
          <button type="button" data-cmd="underline" title="Underline (⌘U)"><u>U</u></button>
          <span class="fmt-sep"></span>
          <button type="button" data-cmd="insertUnorderedList" title="Bulleted list"><svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M8 5.5h8M8 10h8M8 14.5h8"/><circle cx="4.5" cy="5.5" r=".9" fill="currentColor"/><circle cx="4.5" cy="10" r=".9" fill="currentColor"/><circle cx="4.5" cy="14.5" r=".9" fill="currentColor"/></svg></button>
          <button type="button" data-cmd="insertOrderedList" title="Numbered list"><svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 5.5h8M8.5 10h8M8.5 14.5h8M3.5 4.5l1-.5v3"/></svg></button>
          <button type="button" data-block="BLOCKQUOTE" title="Quote"><svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6v8M9 7h7M9 10h7M9 13h5"/></svg></button>
        </div>
      </div>
      <div class="notes-text" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Notes" dir="auto" spellcheck="true"
        data-placeholder="Start writing…"></div>
      <div class="notes-foot">
        <button type="button" class="mic" data-for="notes" aria-pressed="false" aria-label="Dictate a note" title="Dictate"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="7" y="2.5" width="6" height="10" rx="3"/><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5"/></svg></button>
        <button type="button" class="mic-lang" title="Dictation language">EN</button>
        <span class="notes-count" role="status"></span>
        <div class="notes-export-wrap">
          <button type="button" class="notes-download" aria-haspopup="menu" aria-expanded="false">Export</button>
          <div class="notes-menu" role="menu" hidden>
            <button type="button" role="menuitem" data-export="pdf">PDF</button>
            <button type="button" role="menuitem" data-export="doc">Word</button>
            <button type="button" role="menuitem" data-export="txt">Plain text</button>
          </div>
        </div>
      </div>
    </section>
    <section class="side-pane" data-pane="ask" hidden>
      <div class="ask-setup" hidden>
        <p>Ask questions about this document. Add your access code, or your own API key, in Settings.</p>
        <button type="button" class="ask-settings">Open Settings</button>
      </div>
      <div class="ask-log" aria-live="polite"></div>
      <form class="ask-form">
        <div class="ask-box">
          <textarea class="ask-input" dir="auto" rows="1" placeholder="Ask about this document…"></textarea>
          <button type="button" class="mic" data-for="ask" aria-pressed="false" aria-label="Ask by voice" title="Speak"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="7" y="2.5" width="6" height="10" rx="3"/><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5"/></svg></button>
          <button type="submit" class="ask-send" aria-label="Ask" title="Ask"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 16V4M5 9l5-5 5 5"/></svg></button>
        </div>
        <div class="ask-row">
          <span class="ask-hint">Knows where you are reading. Select text to focus on it. Searches the web when it helps.</span>
          <button type="button" class="ask-clear" hidden>Clear chat</button>
        </div>
      </form>
    </section>
    <section class="side-pane" data-pane="audio" hidden></section>`;
  document.body.append(panel);
  const area = panel.querySelector(".notes-text");
  // The words still being heard while dictating sit in the note as a soft span;
  // they are never saved or counted.
  const cleanCopy = () => { const copy = area.cloneNode(true); copy.querySelectorAll(".dictation-interim").forEach(node => node.remove()); copy.querySelectorAll(".quote-flash").forEach(node => { node.classList.remove("quote-flash"); if (!node.classList.length) node.removeAttribute("class"); }); return copy; };
  // innerText is empty while the sidebar is closed (visibility: hidden), and a
  // quote can be saved then: measure a visible copy instead, never "empty".
  const noteText = () => {
    if (!area.querySelector(".dictation-interim") && panel.classList.contains("open")) return area.innerText.replace(/\n{3,}/g, "\n\n");
    const copy = cleanCopy();
    copy.style.cssText = "position:fixed;left:-9999px;white-space:pre-wrap";
    document.body.append(copy);
    const text = copy.innerText;
    copy.remove();
    return text.replace(/\n{3,}/g, "\n\n");
  };
  const escapeHtml = text => String(text).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  // Only problems are shown (briefly, in place of the word count); saving is silent.
  const countLine = panel.querySelector(".notes-count");
  let noticeTimer = 0;
  function notice(text) {
    clearTimeout(noticeTimer);
    countLine.textContent = text;
    countLine.classList.add("notice");
    noticeTimer = setTimeout(() => { countLine.classList.remove("notice"); countWords(); }, 4000);
  }

  // Same id as before 1.13 (reader page + file title), so old notes are found.
  const documentKey = () => store.docIdFor(location, document.title);
  let loadedKey = "";
  let saveTimer = 0;
  let savedHtml = "";

  async function load() {
    const key = documentKey();
    const { migration } = await store.ready();
    let saved = await store.get("notes", key);
    // If the move from chrome.storage.local did not finish, still show the old note.
    if (!saved && migration?.error) {
      saved = ((await chrome.storage.local.get(store.LEGACY.notes))[store.LEGACY.notes] || {})[key] || null;
    }
    if (documentKey() !== key) return;
    loadedKey = key;
    area.innerHTML = saved?.html || (saved?.text ? store.textToHtml(saved.text) : "");
    savedHtml = saved ? cleanCopy().innerHTML : "";
    toggle.classList.toggle("has-notes", !!noteText().trim());
    countWords();
  }
  function countWords() {
    const text = noteText().trim();
    const words = text ? text.split(/\s+/).length : 0;
    if (countLine.classList.contains("notice")) return;
    countLine.textContent = words
      ? `${words.toLocaleString()} word${words === 1 ? "" : "s"}${words >= 200 ? ` · ${Math.round(words / 230)} min read` : ""}` : "";
  }

  // One record per document, written only when the note changed. Clearing a
  // note leaves a tombstone (deleted + time), so a backup or sync knows.
  async function save() {
    const key = loadedKey || documentKey();
    const text = noteText();
    const html = text.trim() ? cleanCopy().innerHTML : "";
    if (html === savedHtml) return;
    if (html) await store.put("notes", { id: key, docId: key, html, text });
    else await store.remove("notes", key);
    savedHtml = html;
    toggle.classList.toggle("has-notes", !!html);
  }
  // Typing is saved 400 ms after the last key; leaving the page saves at once.
  function flushNotes() {
    if (!saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    save().catch(() => {});
  }
  addEventListener("pagehide", flushNotes);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushNotes(); });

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
    countWords();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = 0; save().catch(() => notice("Could not save. Check Chrome storage.")); }, 400);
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
  // ---- Notes editor: formatting bar (collapsible), wide mode, export ----
  document.execCommand("defaultParagraphSeparator", false, "p");
  const fmtToggle = panel.querySelector(".fmt-toggle"), fmtBar = panel.querySelector(".fmt-bar");
  // The tools slide out to the right of "Aa" and slide back the same way.
  function showFormatBar(open, remember = true) {
    fmtToggle.setAttribute("aria-expanded", String(open));
    if (open) { fmtBar.hidden = false; fmtBar.classList.remove("closing"); syncFormatState(); }
    else if (!fmtBar.hidden) {
      fmtBar.classList.add("closing");
      const done = () => { if (fmtBar.classList.contains("closing")) { fmtBar.hidden = true; fmtBar.classList.remove("closing"); } };
      fmtBar.addEventListener("animationend", done, { once: true });
      setTimeout(done, 300);
    }
    if (remember) chrome.storage.local.set({ nivNotesBar: open });
  }
  fmtToggle.addEventListener("click", () => showFormatBar(fmtToggle.getAttribute("aria-expanded") !== "true"));
  chrome.storage.local.get("nivNotesBar").then(value => { if (value.nivNotesBar) showFormatBar(true, false); }).catch(() => {});
  // Text styles, all in view: Title, Heading, Subheading (when there is room)
  // and Body. Hold Heading, or tap its small arrow, for Heading 1 to 6.
  const STYLE_NAMES = { P: "Body", H1: "Title", H2: "Heading", H3: "Subheading" };
  const currentBlock = () => String(document.queryCommandValue("formatBlock") || "p").toUpperCase();
  const headingMain = panel.querySelector(".fmt-heading-main"), moreButton = panel.querySelector(".fmt-more");
  const levelMenu = document.createElement("div");
  levelMenu.className = "fmt-levels";
  levelMenu.setAttribute("role", "menu");
  levelMenu.setAttribute("aria-label", "Heading levels");
  levelMenu.hidden = true;
  levelMenu.innerHTML = [1, 2, 3, 4, 5, 6].map(level =>
    `<button type="button" role="menuitemradio" aria-checked="false" data-level="H${level}"><span class="fmt-check" aria-hidden="true"></span><span class="fmt-level-name lv${level}">Heading ${level}</span></button>`).join("");
  panel.append(levelMenu);
  function showLevels(open) {
    levelMenu.hidden = !open;
    moreButton.setAttribute("aria-expanded", String(open));
    if (!open) return;
    const block = currentBlock();
    for (const item of levelMenu.querySelectorAll("[data-level]")) item.setAttribute("aria-checked", String(item.dataset.level === block));
    // Open from the Heading control, inside the sidebar.
    const anchor = headingMain.getBoundingClientRect(), box = panel.getBoundingClientRect();
    levelMenu.style.top = `${anchor.bottom - box.top + 6}px`;
    levelMenu.style.left = `${Math.max(12, Math.min(anchor.left - box.left, box.width - 200))}px`;
    levelMenu.style.transformOrigin = `${anchor.left - box.left - parseFloat(levelMenu.style.left) + 20}px top`;
  }
  levelMenu.addEventListener("mousedown", event => event.preventDefault());
  levelMenu.addEventListener("click", event => {
    const item = event.target.closest("[data-level]");
    if (!item) return;
    area.focus({ preventScroll: true });
    document.execCommand("formatBlock", false, item.dataset.level);
    showLevels(false);
    area.dispatchEvent(new Event("input"));
    syncFormatState();
  });
  document.addEventListener("pointerdown", event => {
    if (!levelMenu.hidden && !event.target.closest(".fmt-levels, .fmt-more, .fmt-heading-main")) showLevels(false);
  });
  levelMenu.addEventListener("keydown", event => {
    const items = [...levelMenu.querySelectorAll("[data-level]")], at = items.indexOf(document.activeElement);
    if (event.key === "Escape") { event.preventDefault(); showLevels(false); moreButton.focus(); }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
    }
  });
  moreButton.addEventListener("click", () => {
    showLevels(levelMenu.hidden);
    if (!levelMenu.hidden && moreButton.matches(":focus-visible")) levelMenu.querySelector("[data-level]").focus();
  });
  // Long press on Heading opens the levels instead of applying Heading.
  let holdTimer = 0, held = false;
  headingMain.addEventListener("pointerdown", () => {
    held = false;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => { held = true; showLevels(true); }, 450);
  });
  for (const type of ["pointerup", "pointerleave", "pointercancel"]) headingMain.addEventListener(type, () => clearTimeout(holdTimer));
  headingMain.addEventListener("contextmenu", event => { event.preventDefault(); showLevels(true); });

  function toggleQuote() {
    if (currentBlock() === "BLOCKQUOTE") return document.execCommand("formatBlock", false, "P");
    const selection = getSelection();
    const text = selection.toString();
    const block = node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest("p, h1, h2, h3, h4, h5, h6, li, blockquote, div.notes-text");
    const start = block(selection.anchorNode), end = block(selection.focusNode);
    // Part of one paragraph selected: only that part becomes the quote.
    if (text.trim() && start && start === end && start !== area && text.trim() !== start.innerText.trim()) {
      return document.execCommand("insertHTML", false, `<blockquote>${escapeHtml(text.trim())}</blockquote>`);
    }
    document.execCommand("formatBlock", false, "BLOCKQUOTE");
  }
  // Keep the text selection when a format button is pressed.
  fmtBar.addEventListener("mousedown", event => event.preventDefault());
  fmtBar.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    area.focus({ preventScroll: true });
    if (button.classList.contains("fmt-more")) return;
    if (button === headingMain && held) { held = false; return; }
    if (button.dataset.cmd) document.execCommand(button.dataset.cmd);
    if (button.dataset.style) {
      // Tapping the style that is already on turns the line back into Body.
      const tag = button.dataset.style;
      document.execCommand("formatBlock", false, currentBlock() === tag && tag !== "P" ? "P" : tag);
    }
    if (button.dataset.block === "BLOCKQUOTE") toggleQuote();
    area.dispatchEvent(new Event("input"));
    syncFormatState();
  });
  function syncFormatState() {
    if (fmtBar.hidden) return;
    const block = currentBlock();
    for (const button of fmtBar.querySelectorAll("[data-cmd]")) {
      let on = false;
      try { on = document.queryCommandState(button.dataset.cmd); } catch {}
      // Headings are bold by style, not by the B button.
      if (button.dataset.cmd === "bold" && /^H[1-6]$/.test(block)) on = false;
      button.classList.toggle("on", on);
    }
    const wide = panel.querySelector(".fmt-wide-only")?.offsetParent != null;
    const level = /^H([1-6])$/.exec(block)?.[1];
    for (const button of fmtBar.querySelectorAll("[data-style]")) {
      button.classList.toggle("on", button.dataset.style === block || (button.dataset.style === "P" && !level && block !== "BLOCKQUOTE"));
    }
    // Levels without their own button light up Heading and show the level.
    const underHeading = level && (level >= 4 || (level === "3" && !wide));
    headingMain.classList.toggle("on", block === "H2" || !!underHeading);
    headingMain.textContent = underHeading ? `Heading ${level}` : "Heading";
    headingMain.title = underHeading ? STYLE_NAMES[block] || `Heading ${level}` : "Heading · hold for more levels";
    fmtBar.querySelector('[data-block="BLOCKQUOTE"]').classList.toggle("on", block === "BLOCKQUOTE");
  }
  document.addEventListener("selectionchange", () => { if (panel.contains(document.activeElement)) syncFormatState(); });
  // Paste as plain text so notes stay clean.
  area.addEventListener("paste", event => {
    event.preventDefault();
    document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
  });

  // ---- Width: drag the left edge (any size), double-click for narrow/wide,
  // arrow keys on the edge for small steps. The page slides to make room. ----
  const handle = panel.querySelector(".notes-resize");
  const NARROW = 360, WIDE = 680, MIN = 300;
  let width = NARROW;
  const maxWidth = () => Math.max(MIN, innerWidth - 240);
  function setWidth(next, remember = true) {
    width = Math.round(Math.min(maxWidth(), Math.max(MIN, next)));
    document.documentElement.style.setProperty("--niv-notes-w", `${width}px`);
    handle.setAttribute("aria-valuenow", String(width));
    if (remember) chrome.storage.local.set({ nivNotesWidth: width });
  }
  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const grab = innerWidth - event.clientX - width;
    document.body.classList.add("niv-resizing");
    const move = moveEvent => setWidth(innerWidth - moveEvent.clientX - grab, false);
    const end = () => {
      handle.removeEventListener("pointermove", move);
      document.body.classList.remove("niv-resizing");
      setWidth(width);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end, { once: true });
    handle.addEventListener("pointercancel", end, { once: true });
  });
  handle.addEventListener("dblclick", () => setWidth(width < (NARROW + WIDE) / 2 ? WIDE : NARROW));
  handle.addEventListener("keydown", event => {
    if (event.key === "ArrowLeft") setWidth(width + 24);
    else if (event.key === "ArrowRight") setWidth(width - 24);
    else return;
    event.preventDefault();
  });
  addEventListener("resize", () => { if (width > maxWidth()) setWidth(width, false); });
  chrome.storage.local.get(["nivNotesWidth", "nivNotesWide"])
    .then(value => setWidth(value.nivNotesWidth || (value.nivNotesWide ? WIDE : NARROW), false)).catch(() => {});

  const exportButton = panel.querySelector(".notes-download"), exportMenu = panel.querySelector(".notes-menu");
  const showMenu = open => { exportMenu.hidden = !open; exportButton.setAttribute("aria-expanded", String(open)); };
  exportButton.addEventListener("click", () => showMenu(exportMenu.hidden));
  document.addEventListener("click", event => { if (!event.target.closest(".notes-export-wrap")) showMenu(false); });
  const notesName = () => `${(document.title || "Notes").replace(/\s+—\s+Niv.*$/, "").replace(/[\\/:*?"<>|]+/g, "-")} notes`;
  function exportHtml() {
    return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(notesName())}</title><style>
      body { font: 12pt/1.6 "New York", "Iowan Old Style", Georgia, serif; color: #1d1d1f; max-width: 40em; margin: 2.5em auto; padding: 0 1em; }
      h1 { font-size: 22pt; line-height: 1.2; } h2 { font-size: 16pt; } h3 { font-size: 13pt; } h4, h5, h6 { font-size: 11.5pt; } blockquote { margin-left: 0; padding-left: 1em; border-left: 3px solid #ccc; color: #555; }
    </style></head><body dir="auto">${area.innerHTML}</body></html>`;
  }
  function saveFile(blob, filename) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  exportMenu.addEventListener("click", event => {
    const kind = event.target.closest("[data-export]")?.dataset.export;
    if (!kind) return;
    showMenu(false);
    if (kind === "txt") saveFile(new Blob([noteText()], { type: "text/plain" }), `${notesName()}.txt`);
    if (kind === "doc") saveFile(new Blob(["\ufeff", exportHtml()], { type: "application/msword" }), `${notesName()}.doc`);
    if (kind === "pdf") {
      // Print a clean copy; Chrome's print dialog has "Save as PDF".
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;width:0;height:0;border:0;opacity:0";
      document.body.append(frame);
      frame.contentDocument.open();
      frame.contentDocument.write(exportHtml());
      frame.contentDocument.close();
      setTimeout(() => { frame.contentWindow.focus(); frame.contentWindow.print(); setTimeout(() => frame.remove(), 1000); }, 100);
    }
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

  // ---- Tabs: Notes | Ask | Audiobook (audiobook.js fills its pane) ----
  function selectTab(name) {
    for (const tab of panel.querySelectorAll(".side-tab")) tab.setAttribute("aria-selected", String(tab.dataset.tab === name));
    for (const pane of panel.querySelectorAll(".side-pane")) pane.hidden = pane.dataset.pane !== name;
    if (name !== "audio") (name === "ask" ? askInput : area).focus({ preventScroll: true });
    if (name === "ask") refreshAskSetup();
  }
  panel.querySelectorAll(".side-tab").forEach(tab => tab.addEventListener("click", () => selectTab(tab.dataset.tab)));

  // ---- Ask: Cloudflare AI about this document (background does the call) ----
  const askLog = panel.querySelector(".ask-log");
  const askForm = panel.querySelector(".ask-form");
  const askInput = panel.querySelector(".ask-input");
  const askSetup = panel.querySelector(".ask-setup");
  const history = [];
  const askClear = panel.querySelector(".ask-clear");

  // The chat is kept per file, like notes (Niv's store "chats", every file
  // and every message), so reopening a document brings its conversation back.
  let askKey = "", askMessages = [];
  async function loadAsk() {
    const key = documentKey();
    if (key === askKey) return;
    askKey = key;
    await store.ready();
    const saved = await store.get("chats", key);
    if (key !== askKey) return;
    askMessages = saved?.messages || [];
    askLog.replaceChildren();
    history.length = 0;
    for (const message of askMessages) {
      showAnswer(message);
      history.push({ role: message.role, content: message.text });
    }
    askClear.hidden = !askMessages.length;
  }
  async function saveAsk(key, messages) {
    if (messages.length) await store.put("chats", { id: key, docId: key, messages });
    else await store.remove("chats", key);
  }
  function showAnswer(message) {
    const bubble = addBubble(message.role, message.text, message.sources || []);
    if (message.searched) {
      const note = document.createElement("div");
      note.className = "ask-searched";
      note.textContent = `Searched the web for “${message.searched}”`;
      bubble.prepend(note);
    }
    return bubble;
  }
  askClear.addEventListener("click", () => {
    askMessages = [];
    history.length = 0;
    askLog.replaceChildren();
    askClear.hidden = true;
    saveAsk(askKey, []).catch(() => {});
    askInput.focus();
  });
  if (title) new MutationObserver(() => loadAsk().catch(() => {})).observe(title, { childList: true, characterData: true, subtree: true });

  async function refreshAskSetup() {
    const { nivCloudflare = {}, nivAskCode = "", nivAskProvider = "", nivAskKeys = {} } =
      await chrome.storage.local.get(["nivCloudflare", "nivAskCode", "nivAskProvider", "nivAskKeys"]);
    const ready = !!((nivCloudflare.accountId && nivCloudflare.token) || nivAskCode || String(nivAskKeys[nivAskProvider] || "").trim());
    askSetup.hidden = ready;
    askForm.hidden = !ready;
  }
  panel.querySelector(".ask-settings").addEventListener("click", () => chrome.runtime.openOptionsPage());
  chrome.storage.onChanged?.addListener(changes => { if (changes.nivCloudflare || changes.nivAskCode || changes.nivAskProvider || changes.nivAskKeys) refreshAskSetup(); });

  function addBubble(role, text, sources = []) {
    const bubble = document.createElement("div");
    bubble.className = `ask-msg ${role}`;
    // "[1]" becomes a small raised link to that web source; a number with no
    // matching source is dropped so no stray "[1]" is left in the answer.
    if (role === "assistant") {
      const parts = String(text).split(/\s*\[(\d{1,2})\]/);
      parts.forEach((part, index) => {
        if (index % 2 === 0) { bubble.append(part); return; }
        const source = sources[Number(part) - 1];
        if (!source) return;
        const sup = document.createElement("sup");
        const link = document.createElement("a");
        link.className = "ask-cite";
        link.href = source.url; link.target = "_blank"; link.rel = "noopener";
        link.textContent = part;
        link.title = source.title || source.url;
        sup.append(link);
        bubble.append(sup);
      });
      text = parts.filter((part, index) => index % 2 === 0).join("");
    } else bubble.textContent = text;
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
    if (role === "assistant" && text) {
      const speak = document.createElement("button");
      speak.type = "button";
      speak.className = "ask-speak";
      speak.title = "Read aloud";
      speak.setAttribute("aria-label", "Read this answer aloud");
      speak.innerHTML = '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8v4h3l4 3.5v-11l-4 3.5z"/><path d="M13.5 7.5a3.5 3.5 0 0 1 0 5M15.5 5.5a6.5 6.5 0 0 1 0 9"/></svg>';
      speak.addEventListener("click", () => {
        const playing = speak.classList.contains("playing");
        panel.querySelectorAll(".ask-speak.playing").forEach(button => button.classList.remove("playing"));
        if (playing) { chrome.runtime.sendMessage({ type: "STOP_BACKGROUND_TTS" }).catch(() => {}); return; }
        speak.classList.add("playing");
        chrome.runtime.sendMessage({ type: "NIV_SPEAK_ANSWER", text }).catch(() => speak.classList.remove("playing"));
      });
      bubble.append(speak);
    }
    askLog.append(bubble);
    askLog.scrollTop = askLog.scrollHeight;
    return bubble;
  }

  // What Ask sends: the whole document when it fits, otherwise the part the
  // reader is on first, then what came before (nearest first), then what
  // comes after, plus the opening. A selection comes first but is not alone.
  const CONTEXT_BUDGET = 22000;
  function readingBlocks(root) {
    let elements = [...root.querySelectorAll(".pdf-page")];
    if (elements.length < 3) {
      const fine = [...root.querySelectorAll("h1, h2, h3, h4, h5, h6, p, li, pre, blockquote, tr, figcaption, .cue")];
      if (fine.length > elements.length) elements = fine.filter(el => !fine.some(other => other !== el && other.contains(el)));
    }
    if (!elements.length) elements = [root];
    return elements.map(el => ({ el, text: blockText(el).replace(/\n{3,}/g, "\n\n").trim() })).filter(block => block.text);
  }
  // Book pages off screen are not laid out (content-visibility: auto), so
  // innerText is empty there: read a copy's text, one block per paragraph.
  function blockText(el) {
    const shown = el.innerText;
    if (shown.trim() || !el.textContent.trim()) return shown;
    const copy = el.cloneNode(true);
    copy.querySelectorAll(".pdf-page-number, .pdf-page-break").forEach(node => node.remove());
    copy.querySelectorAll("h1, h2, h3, h4, h5, h6, p, li, figcaption, aside").forEach(node => node.append("\n\n"));
    return copy.textContent;
  }
  function focusIndex(blocks, selection) {
    const anchor = selection?.rangeCount ? selection.getRangeAt(0).startContainer : null;
    if (anchor) {
      const hit = blocks.findIndex(block => block.el.contains(anchor));
      if (hit >= 0) return hit;
    }
    const middle = innerHeight / 2;
    let best = 0, bestDistance = Infinity;
    blocks.forEach((block, index) => {
      const rect = block.el.getBoundingClientRect();
      const distance = rect.top <= middle && rect.bottom >= middle ? 0 : Math.min(Math.abs(rect.top - middle), Math.abs(rect.bottom - middle));
      if (distance < bestDistance) { best = index; bestDistance = distance; }
    });
    return best;
  }
  function documentContext(budget = CONTEXT_BUDGET) {
    const root = document.getElementById("niv-pdf-document");
    if (!root) return "";
    const selection = window.getSelection?.();
    const selected = String(selection || "").trim();
    const blocks = readingBlocks(root);
    let left = budget;
    const parts = [];
    if (selected.length > 20) {
      const piece = selected.slice(0, 6000);
      parts.push(`[Selected by the reader]\n${piece}\n[End of selection]`);
      left -= piece.length;
    }
    const total = blocks.reduce((sum, block) => sum + block.text.length + 2, 0);
    if (total <= left) {
      const center = focusIndex(blocks, selection);
      parts.push(blocks.map((block, index) => (index === center ? "[The reader is here]\n" : "") + block.text).join("\n\n"));
      return parts.join("\n\n");
    }
    // Too long: pick blocks by priority, then print them in document order.
    const center = focusIndex(blocks, selection);
    const order = [center];
    for (let step = 1; order.length < blocks.length; step++) {
      // Earlier text weighs a bit more: two steps back for every step ahead.
      for (const index of [center - 2 * step + 1, center - 2 * step, center + step]) {
        if (index >= 0 && index < blocks.length && !order.includes(index)) order.push(index);
      }
      if (step > blocks.length * 2) break;
    }
    const chosen = new Set();
    const opening = Math.min(1500, Math.floor(left * 0.08));
    left -= opening;
    for (const index of order) {
      const size = blocks[index].text.length + 2;
      if (size > left) { if (chosen.size) break; else continue; }
      chosen.add(index);
      left -= size;
    }
    const out = [];
    if (!chosen.has(0)) out.push(`[Start of the document]\n${blocks[0].text.slice(0, opening)}`);
    let previous = chosen.has(0) ? -1 : 0;
    for (const index of [...chosen].sort((a, b) => a - b)) {
      if (index > previous + 1) out.push("[… part of the document left out …]");
      out.push((index === center ? "[The reader is here]\n" : "") + blocks[index].text);
      previous = index;
    }
    if (previous < blocks.length - 1) out.push("[… the document continues …]");
    parts.push(out.join("\n\n"));
    return parts.join("\n\n");
  }

  askForm.addEventListener("submit", async event => {
    event.preventDefault();
    const question = askInput.value.trim();
    if (!question || askForm.classList.contains("busy")) return;
    askInput.value = "";
    growAsk();
    askForm.classList.add("busy");
    const key = askKey || documentKey();
    addBubble("user", question);
    const pending = addBubble("assistant pending", "Thinking…");
    const reply = await chrome.runtime.sendMessage({
      type: "NIV_ASK", question, context: documentContext(), title: document.title,
      history: history.slice(-6)
    }).catch(error => ({ error: String(error.message || error) }));
    pending.remove();
    askForm.classList.remove("busy");
    if (reply?.needsSetup) { refreshAskSetup(); return; }
    if (reply?.error || !reply?.answer) { addBubble("assistant error", reply?.error || "No answer came back. Try again."); return; }
    history.push({ role: "user", content: question }, { role: "assistant", content: reply.answer });
    const message = { role: "assistant", text: reply.answer, sources: reply.sources || [], searched: reply.searched || "" };
    showAnswer(message);
    if (key === askKey) {
      askMessages.push({ role: "user", text: question }, message);
      askClear.hidden = false;
    }
    saveAsk(key, key === askKey ? askMessages : [...((await store.get("chats", key))?.messages || []), { role: "user", text: question }, message]).catch(() => {});
  });
  askInput.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); askForm.requestSubmit(); }
  });

  chrome.runtime.onMessage?.addListener(message => {
    if (message?.type === "NIV_ANSWER_DONE") panel.querySelectorAll(".ask-speak.playing").forEach(button => button.classList.remove("playing"));
  });
  // The question box grows with its text, up to six lines.
  const growAsk = () => { askInput.style.height = "auto"; askInput.style.height = `${Math.min(askInput.scrollHeight, 150)}px`; };
  askInput.addEventListener("input", growAsk);
  loadAsk().catch(() => {});

  // ---- Voice typing (Chrome's free speech recognition) for notes and Ask ----
  // Niv's three languages. The default comes from Settings, else the browser.
  const Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
  const LANG_KEY = "nivDictationLang";
  const DICTATION = [["en-US", "EN", "English"], ["he-IL", "עב", "Hebrew"], ["es-ES", "ES", "Spanish"]];
  const langButton = panel.querySelector(".mic-lang");
  const fromBrowser = () => (/^he/i.test(navigator.language) ? "he-IL" : /^es/i.test(navigator.language) ? "es-ES" : "en-US");
  let dictationLang = fromBrowser();
  const showLang = () => {
    const entry = DICTATION.find(([code]) => code === dictationLang) || DICTATION[0];
    langButton.textContent = entry[1];
    langButton.title = `Dictation language: ${entry[2]} (tap to change)`;
  };
  chrome.storage.local.get(LANG_KEY).then(value => {
    if (DICTATION.some(([code]) => code === value[LANG_KEY])) dictationLang = value[LANG_KEY];
    showLang();
  }).catch(showLang);
  langButton.addEventListener("click", () => {
    const index = DICTATION.findIndex(([code]) => code === dictationLang);
    dictationLang = DICTATION[(index + 1) % DICTATION.length][0];
    showLang();
    chrome.storage.local.set({ [LANG_KEY]: dictationLang });
    if (listening) { const { button, field } = listening; stopDictation(); listening = null; setTimeout(() => startDictation(button, field), 300); }
  });
  const micProblem = event => {
    if (event.error === "not-allowed" || event.error === "service-not-allowed") notice("Microphone blocked. Allow it in Chrome's site settings.");
    else if (event.error === "network") notice("Dictation needs the internet.");
  };
  // Languages downloaded for offline use in Settings run on this computer.
  const offlineReady = new Set();
  if (Recognition?.available) for (const [code] of DICTATION) {
    Recognition.available({ langs: [code], processLocally: true }).then(status => { if (status === "available") offlineReady.add(code); }).catch(() => {});
  }
  let listening = null;
  // Stop listening; `drop` also ignores words still on their way (after sending a question).
  function stopDictation(drop = false) {
    if (!listening) return;
    if (drop === true) listening.dropped = true;
    listening.recognition.stop();
  }
  function startDictation(button, field) {
    if (listening) { const same = listening.button === button; stopDictation(); if (same) return; }
    const recognition = new Recognition();
    recognition.lang = dictationLang;
    recognition.continuous = true;
    recognition.interimResults = true;
    if (offlineReady.has(dictationLang) && "processLocally" in recognition) recognition.processLocally = true;
    const session = { recognition, button, field, dropped: false };
    listening = session;
    button.setAttribute("aria-pressed", "true");
    button.classList.add("listening");
    const finish = () => {
      if (listening === session) listening = null;
      if (listening?.button !== button) { button.setAttribute("aria-pressed", "false"); button.classList.remove("listening"); }
    };
    if (field.isContentEditable) dictateIntoEditor(session, finish);
    else dictateIntoBox(session, finish);
    recognition.onerror = micProblem;
    recognition.start();
  }
  function dictateIntoBox(self, finish) {
    const { recognition, field } = self;
    const start = field.selectionStart ?? field.value.length;
    const before = field.value.slice(0, start), after = field.value.slice(field.selectionEnd ?? start);
    const lead = before && !/\s$/.test(before) ? " " : "";
    let spoken = "";
    recognition.onresult = event => {
      if (self.dropped) return;
      let finalText = "", interim = "";
      for (const result of event.results) (result.isFinal ? (finalText += result[0].transcript) : (interim += result[0].transcript));
      spoken = (finalText + interim).trim();
      field.value = before + (spoken ? lead + spoken : "") + after;
      field.dispatchEvent(new Event("input"));
    };
    recognition.onend = () => {
      finish();
      if (self.dropped) return;
      const caret = (before + (spoken ? lead + spoken : "")).length;
      field.focus({ preventScroll: true });
      field.setSelectionRange(caret, caret);
    };
  }
  // Notes: finished phrases are typed in at the caret; the phrase still being
  // heard shows right there as soft grey text, then turns into real text.
  function dictateIntoEditor({ recognition, field }, finish) {
    field.focus({ preventScroll: true });
    const selection = getSelection();
    let range = selection.rangeCount && field.contains(selection.anchorNode) ? selection.getRangeAt(0) : null;
    if (!range) { range = document.createRange(); range.selectNodeContents(field); range.collapse(false); }
    const ghost = document.createElement("span");
    ghost.className = "dictation-interim";
    ghost.contentEditable = "false";
    ghost.setAttribute("aria-hidden", "true");
    const placeGhost = () => { const at = range.cloneRange(); at.collapse(false); at.insertNode(ghost); };
    let used = 0;
    recognition.onresult = event => {
      let interim = "";
      for (let index = used; index < event.results.length; index++) {
        const result = event.results[index];
        if (!result.isFinal) { interim += result[0].transcript; continue; }
        ghost.remove();
        field.focus({ preventScroll: true });
        selection.removeAllRanges();
        selection.addRange(range);
        const before = range.startContainer.textContent?.slice(0, range.startOffset) || "";
        document.execCommand("insertText", false, (before && !/\s$/.test(before) ? " " : "") + result[0].transcript.trim());
        range = selection.getRangeAt(0).cloneRange();
        used = index + 1;
      }
      const text = interim.trim();
      if (!text) { ghost.remove(); return; }
      const before = range.startContainer.textContent?.slice(0, range.startOffset) || "";
      ghost.textContent = (before && !/\s$/.test(before) ? " " : "") + text;
      if (!ghost.isConnected) placeGhost();
    };
    recognition.onend = () => { ghost.remove(); finish(); };
  }
  for (const button of panel.querySelectorAll(".mic")) {
    if (!Recognition) { button.hidden = true; langButton.hidden = true; continue; }
    const field = button.dataset.for === "ask" ? askInput : area;
    button.addEventListener("click", () => startDictation(button, field));
  }
  askForm.addEventListener("submit", () => stopDictation(true), true);

  // ---- Select -> highlight or note: colour dots / "Comment on this" ----
  // Selecting text in the book shows a small pill. A colour dot highlights
  // the words at once, on press (reader-highlights.js; since 1.15 quotes are
  // highlights). "Comment on this" also adds the text to these notes as a
  // quote with its page; clicking the page tag in the notes goes back to the
  // text and marks it for a moment.
  const readerRoot = document.getElementById("niv-pdf-document");
  const selectPop = document.createElement("div");
  selectPop.className = "niv-select-pop";
  selectPop.hidden = true;
  selectPop.setAttribute("role", "toolbar");
  selectPop.setAttribute("aria-label", "Selected text");
  selectPop.dataset.nivIgnore = "";
  const HL = globalThis.NivHighlights;
  const dots = (HL?.COLORS || []).map(color =>
    `<button type="button" class="hl-swatch" data-act="highlight" data-color="${color}" aria-label="Highlight (${HL.COLOR_NAMES[color]})" title="Highlight (${HL.COLOR_NAMES[color]})"></button>`).join("");
  selectPop.innerHTML = `${dots ? `<span class="hl-swatches" role="group" aria-label="Highlight">${dots}</span>` : ""}<button type="button" data-act="comment">Comment on this</button>`;
  document.body.append(selectPop);
  let picked = null;

  function selectionInReader() {
    const selection = getSelection();
    if (!readerRoot || !selection || selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    if (!readerRoot.contains(range.commonAncestorContainer)) return null;
    const text = selection.toString().replace(/\s+/g, " ").trim();
    if (text.length < 2) return null;
    const start = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const page = start?.closest("[data-page-number]");
    return {
      range: range.cloneRange(),
      text: text.slice(0, 4000),
      page: page?.dataset.pageNumber || "",
      label: page ? (page.dataset.bookPage || page.dataset.pageNumber) : "",
      box: range.getBoundingClientRect()
    };
  }
  function hideSelectPop() { selectPop.hidden = true; picked = null; }
  function showSelectPop() {
    picked = selectionInReader();
    if (!picked || !picked.box.width) { hideSelectPop(); return; }
    selectPop.hidden = false;
    const width = selectPop.offsetWidth, height = selectPop.offsetHeight;
    const left = Math.max(8, Math.min(innerWidth - width - 8, picked.box.left + picked.box.width / 2 - width / 2));
    const above = picked.box.top - height - 10;
    selectPop.style.left = `${Math.round(left)}px`;
    selectPop.style.top = `${Math.round(above > 64 ? above : picked.box.bottom + 10)}px`;
  }
  document.addEventListener("mouseup", event => {
    if (selectPop.contains(event.target)) return;
    setTimeout(showSelectPop, 0);
  });
  document.addEventListener("keyup", event => { if (event.shiftKey || event.key === "Shift") showSelectPop(); });
  document.addEventListener("pointerdown", event => { if (!selectPop.contains(event.target)) hideSelectPop(); }, true);
  document.addEventListener("keydown", event => { if (event.key === "Escape" && !selectPop.hidden) hideSelectPop(); });
  window.addEventListener("scroll", () => { if (!selectPop.hidden) hideSelectPop(); }, { passive: true });
  selectPop.addEventListener("pointerdown", event => {
    event.preventDefault();
    // A highlight appears on press, not on release.
    const dot = event.target.closest("[data-act=highlight]");
    if (!dot || !picked || event.button !== 0) return;
    const chosen = picked;
    hideSelectPop();
    globalThis.NivReaderHighlights?.highlight(chosen, dot.dataset.color);
  });

  // The quote already in the notes with these words from this page, if any.
  // Its text is the blockquote without the page tag (the user may have edited
  // it; then it is a different quote).
  const quoteKey = globalThis.NivReaderBook?.quoteKey || ((text, page) => `${page || ""}|${String(text).replace(/\s+/g, " ").trim()}`);
  function savedQuote(text, page) {
    const want = quoteKey(text, page);
    for (const source of area.querySelectorAll("blockquote > .note-src")) {
      const quote = source.parentElement;
      const words = [...quote.childNodes].filter(node => node !== source).map(node => node.textContent).join("");
      if (quoteKey(words, source.dataset.page || "") === want) return quote;
    }
    return null;
  }
  let flashTimer = 0;
  function flashQuote(quote, comment) {
    getSelection()?.removeAllRanges();
    if (comment || isOpen()) {
      selectTab("notes");
      show(true);
      quote.scrollIntoView({ block: "nearest" });
    }
    area.querySelectorAll(".quote-flash").forEach(node => node.classList.remove("quote-flash"));
    void quote.offsetWidth;
    quote.classList.add("quote-flash");
    toggle.classList.add("quote-saved");
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { quote.classList.remove("quote-flash"); toggle.classList.remove("quote-saved"); }, 1400);
    if (comment) {
      // Write under the quote that is already there.
      let after = quote.nextElementSibling;
      if (!after || !after.matches("p")) {
        after = document.createElement("p");
        after.append(document.createElement("br"));
        quote.after(after);
      }
      const caret = document.createRange();
      caret.selectNodeContents(after);
      caret.collapse(false);
      area.focus({ preventScroll: true });
      getSelection().removeAllRanges();
      getSelection().addRange(caret);
    }
  }
  function addQuote({ text, page, label }, comment) {
    const existing = savedQuote(text, page);
    if (existing) { flashQuote(existing, comment); return; }
    const quote = document.createElement("blockquote");
    quote.textContent = `${text} `;
    const source = document.createElement("span");
    source.className = "note-src";
    source.contentEditable = "false";
    source.dataset.quote = text.slice(0, 160);
    if (page) source.dataset.page = page;
    source.textContent = label ? `p. ${label}` : "Go to text";
    source.title = "Go back to this passage";
    quote.append(source);
    const after = document.createElement("p");
    after.append(document.createElement("br"));
    // Start a fresh line when the note ends in text.
    const last = area.lastElementChild;
    if (last && last.matches("p") && !last.textContent.trim()) last.remove();
    area.append(quote, after);
    countWords();
    clearTimeout(saveTimer);
    save().catch(() => notice("Could not save. Check Chrome storage."));
    if (comment) {
      selectTab("notes");
      show(true);
      const caret = document.createRange();
      caret.setStart(after, 0);
      caret.collapse(true);
      area.focus({ preventScroll: true });
      getSelection().removeAllRanges();
      getSelection().addRange(caret);
      after.scrollIntoView({ block: "nearest" });
    } else {
      getSelection()?.removeAllRanges();
      toggle.classList.add("quote-saved");
      setTimeout(() => toggle.classList.remove("quote-saved"), 900);
    }
  }
  selectPop.addEventListener("click", event => {
    const button = event.target.closest("button[data-act]");
    if (!button || !picked || button.dataset.act !== "comment") return;
    const chosen = picked;
    hideSelectPop();
    // The words are highlighted too (the comment is written in the notes).
    globalThis.NivReaderHighlights?.highlight(chosen, "accent", { card: false });
    addQuote(chosen, true);
  });

  // A chapter summary (the end-of-chapter card, reader-highlights.js) goes
  // in the notes under the chapter's title: a heading of that name, or a
  // new one at the end.
  function addSummary(title, text) {
    const name = String(title || "").replace(/\s+/g, " ").trim();
    if (!name || !String(text || "").trim()) return;
    let heading = [...area.querySelectorAll("h1, h2, h3")].find(node => node.textContent.replace(/\s+/g, " ").trim().toLowerCase() === name.toLowerCase());
    if (!heading) {
      const last = area.lastElementChild;
      if (last && last.matches("p") && !last.textContent.trim()) last.remove();
      heading = document.createElement("h3");
      heading.textContent = name;
      area.append(heading);
    }
    let summary = heading.nextElementSibling?.matches("p.note-summary") ? heading.nextElementSibling : null;
    if (!summary) { summary = document.createElement("p"); summary.className = "note-summary"; heading.after(summary); }
    summary.textContent = String(text).trim();
    countWords();
    clearTimeout(saveTimer);
    save().catch(() => notice("Could not save. Check Chrome storage."));
  }
  globalThis.NivReaderNotes = { addSummary };

  // Find the quoted words again, on their page first, and mark them. Text
  // is compared with runs of spaces made one and a space between text nodes.
  // One pass over the nodes and one search: a whole book takes a few ms.
  function findQuote(scope, quote) {
    const want = quote.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!scope || want.length < 2) return null;
    const nodes = [], starts = [], parts = [];
    let length = 0;
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
      acceptNode: node => node.parentElement?.closest("[data-niv-ignore]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      let text = node.nodeValue.replace(/\s+/g, " ").replace(/^ /, "");
      if (!text) continue;
      if (!text.endsWith(" ")) text += " ";
      nodes.push(node); starts.push(length); parts.push(text);
      length += text.length;
    }
    const at = parts.join("").indexOf(want);
    if (at < 0) return null;
    const nodeAt = offset => {
      let low = 0, high = starts.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (starts[middle] <= offset) low = middle; else high = middle - 1;
      }
      return low;
    };
    // The place in the node's own text of the n-th character as compared.
    const rawOffset = (node, wanted) => {
      const value = node.nodeValue;
      let count = 0, space = true;
      for (let i = 0; i < value.length; i++) {
        const isSpace = /\s/.test(value[i]);
        if (isSpace && space) continue;
        if (count === wanted) return i;
        count++;
        space = isSpace;
      }
      return value.length;
    };
    const first = nodeAt(at), last = nodeAt(at + want.length - 1);
    const range = document.createRange();
    range.setStart(nodes[first], rawOffset(nodes[first], at - starts[first]));
    const endNode = nodes[last];
    range.setEnd(endNode, Math.min(endNode.nodeValue.length, rawOffset(endNode, at + want.length - 1 - starts[last]) + 1));
    return range;
  }
  let quoteTimer = 0;
  area.addEventListener("click", event => {
    const source = event.target.closest(".note-src");
    if (!source || !readerRoot) return;
    event.preventDefault();
    const quote = source.dataset.quote || source.closest("blockquote")?.textContent || "";
    const page = source.dataset.page && readerRoot.querySelector(`[data-page-number="${CSS.escape(source.dataset.page)}"]`);
    const range = findQuote(page, quote) || findQuote(page?.nextElementSibling, quote) || findQuote(readerRoot, quote);
    const target = range ? (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement) : page;
    if (!target) { notice("That passage is not in this document."); return; }
    target.scrollIntoView({ block: "center", behavior: "instant" });
    if (range && globalThis.CSS?.highlights && globalThis.Highlight) {
      CSS.highlights.set("niv-quote", new Highlight(range));
      clearTimeout(quoteTimer);
      quoteTimer = setTimeout(() => CSS.highlights.delete("niv-quote"), 2600);
    }
  });

  load().catch(() => {});
  // The library card: title, kind, size and the PDF's fingerprint, written
  // once the document is in (no work before that).
  let carded = "";
  document.addEventListener("niv:document-ready", () => {
    const root = document.getElementById("niv-pdf-document");
    const id = documentKey();
    if (!root || id === carded || document.documentElement.dataset.nivDocumentState !== "ready") return;
    carded = id;
    const source = globalThis.NivReaderSource || {};
    store.recordOpen({
      id, title: store.titleFromDocId(id), kind: root.dataset.nivDocumentKind, url: root.dataset.nivDocumentUrl,
      size: Number(root.dataset.nivDocumentSize) || undefined, fingerprint: root.dataset.nivDocumentKey,
      // Library sync (niv-sync.js): the content fingerprint, the path in
      // the library folder and the file's own name.
      fp: document.documentElement.dataset.nivContentFp, lib: source.lib, file: source.name
    }).catch(() => {});
  });
  // Notes or a chat came in from another device (reader-library.js): show
  // them, unless the user is in the middle of typing (their save merges next).
  document.addEventListener("niv:library-merged", event => {
    const stores = event.detail?.stores || [];
    // Reload unless the user has typed something not yet saved (focus alone
    // is not typing: the sidebar focuses the note when it opens).
    const unsaved = saveTimer || (loadedKey && cleanCopy().innerHTML !== savedHtml);
    if (stores.includes("notes") && !unsaved) load().catch(() => {});
    if (stores.includes("chats") && askKey) { askKey = ""; loadAsk().catch(() => {}); }
  });
  chrome.storage.local.get(OPEN_KEY).then(value => { if (value[OPEN_KEY]) show(true, false); }).catch(() => {});
})();
