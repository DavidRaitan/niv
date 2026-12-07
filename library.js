// Niv's library page (v1.14): every readable file in the library folder
// (niv-library.js), with the type, size, when it was last opened, how far
// along the reading is and whether it has notes. Search, and sort by
// recent or by name; a click opens the file in Niv's reader (?lib=<path>).
// Built for hundreds of files: the folder is listed in batches, rows are
// added a few milliseconds at a time (no long task), off-screen rows skip
// layout (content-visibility), and the .niv sync runs after the list shows.
(() => {
  const library = globalThis.NivLibrary;
  const store = globalThis.NivStore;
  const $ = id => document.getElementById(id);
  const listElement = $("lib-list"), statusElement = $("lib-status"), searchInput = $("lib-search");
  const KIND_LABELS = {
    pdf: "PDF", epub: "EPUB", docx: "Word", text: "Text", markdown: "Markdown", csv: "CSV", tsv: "TSV",
    json: "JSON", log: "Log", code: "Code", subtitles: "Subtitles"
  };
  const KIND_TAGS = { pdf: "PDF", epub: "EPUB", docx: "DOC", text: "TXT", markdown: "MD", csv: "CSV", tsv: "TSV",
    json: "JSON", log: "LOG", code: "CODE", subtitles: "SUB" };

  let entries = [];                 // scanned files, each with .row (its element)
  const rows = new Map();           // path -> element
  let sort = "recent";
  let query = "";
  let local = { byLib: new Map(), byNameSize: new Map(), notes: new Map(), spots: new Map() };
  let known = new Map();            // fp -> what the folder's .niv knows (other computers too)
  let knownByPath = new Map(), knownByNameSize = new Map();
  let generation = 0;

  const setPageState = state => { document.documentElement.dataset.nivLibraryState = state; };
  const show = (id, visible) => { $(id).hidden = !visible; };
  // Give the page a turn: keeps every task short while hundreds of rows go in.
  const yieldNow = () => (globalThis.scheduler?.yield ? scheduler.yield() : new Promise(resolve => setTimeout(resolve, 0)));
  const plain = html => String(html || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").trim();

  function formatSize(bytes) {
    if (!Number.isFinite(bytes)) return "";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  }
  const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
  const yearFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
  function formatWhen(at) {
    if (!at) return "";
    const days = Math.floor((Date.now() - at) / 86400000);
    if (days < 1 && new Date(at).toDateString() === new Date().toDateString()) return "Today";
    if (days < 2) return "Yesterday";
    if (days < 7) return `${days} days ago`;
    return (new Date(at).getFullYear() === new Date().getFullYear() ? dayFormat : yearFormat).format(at);
  }
  const titleOf = entry => entry.name.replace(/\.[^.]+$/, "");
  const readerUrl = entry => `${entry.kind === "pdf" ? "pdf-viewer.html" : "file-viewer.html"}?lib=${encodeURIComponent(entry.path)}`;

  // ---- What this computer and the folder know about each file ----
  async function loadLocal() {
    const [docs, notes, positions] = await Promise.all([store.list("docs"), store.list("notes"), store.list("positions")]);
    const next = { byLib: new Map(), byNameSize: new Map(), notes: new Map(), spots: new Map() };
    for (const doc of docs) {
      if (doc.lib) next.byLib.set(doc.lib, doc);
      if (doc.file && doc.size) next.byNameSize.set(`${doc.file}\u0000${doc.size}`, doc);
    }
    for (const note of notes) if (plain(note.html || note.text)) next.notes.set(note.docId, true);
    for (const spot of positions) {
      const have = next.spots.get(spot.docId);
      if (!have || spot.updatedAt > have.updatedAt) next.spots.set(spot.docId, spot);
    }
    local = next;
  }
  function setKnown(map) {
    known = map;
    knownByPath = new Map();
    knownByNameSize = new Map();
    for (const entry of map.values()) {
      if (entry.path) knownByPath.set(entry.path, entry);
      if (entry.file && entry.size) knownByNameSize.set(`${entry.file}\u0000${entry.size}`, entry);
    }
  }
  function infoFor(entry) {
    const key = `${entry.name}\u0000${entry.size}`;
    const card = local.byLib.get(entry.path) || local.byNameSize.get(key);
    const shared = knownByPath.get(entry.path) || knownByNameSize.get(key) || (card?.fp && known.get(card.fp)) || null;
    const spot = (card && local.spots.get(card.id)) || shared?.spot || null;
    const progress = spot && spot.length > 0 ? Math.max(0, Math.min(1, spot.offset / spot.length)) : null;
    return {
      title: card?.title && card.title !== entry.name ? card.title : titleOf(entry),
      openedAt: Math.max(card?.openedAt || 0, shared?.openedAt || 0),
      progress,
      note: !!(card && local.notes.get(card.id)) || !!shared?.note
    };
  }

  // ---- Rows ----
  function buildRow(entry) {
    const row = document.createElement("a");
    row.className = "lib-row";
    row.setAttribute("role", "listitem");
    row.href = readerUrl(entry);
    row.innerHTML = `<span class="lib-kind"></span><span class="lib-main"><span class="lib-name" dir="auto"></span><span class="lib-meta"></span></span>`
      + `<span class="lib-side"><span class="lib-note" title="Has notes" hidden></span><span class="lib-progress" hidden><span></span></span><span class="lib-pct"></span></span>`;
    row.querySelector(".lib-kind").textContent = KIND_TAGS[entry.kind] || "FILE";
    rows.set(entry.path, row);
    return row;
  }
  function fillRow(entry) {
    const row = rows.get(entry.path) || buildRow(entry);
    const info = infoFor(entry);
    entry.info = info;
    row.querySelector(".lib-name").textContent = info.title;
    const meta = [KIND_LABELS[entry.kind] || "File", formatSize(entry.size)];
    if (info.openedAt) meta.push(`Opened ${formatWhen(info.openedAt)}`);
    if (entry.folder) meta.push(entry.folder);
    row.querySelector(".lib-meta").textContent = meta.filter(Boolean).join(" · ");
    row.title = entry.path;
    row.querySelector(".lib-note").hidden = !info.note;
    const bar = row.querySelector(".lib-progress");
    bar.hidden = info.progress == null;
    bar.firstElementChild.style.width = `${Math.round((info.progress || 0) * 100)}%`;
    row.querySelector(".lib-pct").textContent = info.progress == null ? "" : `${Math.round(info.progress * 100)}%`;
    row.dataset.search = `${info.title} ${entry.name} ${entry.folder}`.toLowerCase();
    return row;
  }

  const byName = (a, b) => (a.info?.title || a.name).localeCompare(b.info?.title || b.name, undefined, { numeric: true, sensitivity: "base" });
  function ordered() {
    const list = entries.filter(entry => !query || rows.get(entry.path)?.dataset.search.includes(query));
    if (sort === "name") return list.sort(byName);
    return list.sort((a, b) => (b.info?.openedAt || 0) - (a.info?.openedAt || 0) || (b.modified || 0) - (a.modified || 0) || byName(a, b));
  }

  // Put the rows in order, a few milliseconds at a time.
  async function render() {
    const mine = ++generation;
    const list = ordered();
    const fragment = document.createDocumentFragment();
    let started = performance.now();
    for (const entry of list) {
      fragment.append(rows.get(entry.path) || fillRow(entry));
      if (performance.now() - started > 8) {
        await yieldNow();
        if (mine !== generation) return;
        started = performance.now();
      }
    }
    listElement.replaceChildren(fragment);
    if (!list.length) {
      const none = document.createElement("div");
      none.className = "lib-none";
      none.textContent = query ? "Nothing in your library matches that." : "No readable files in this folder yet. Add some with “Add files…”.";
      listElement.append(none);
    }
    listElement.hidden = false;
  }
  // Refresh each row's details (after the folder's notes merged), in slices.
  async function refill() {
    let started = performance.now();
    for (const entry of entries) {
      fillRow(entry);
      if (performance.now() - started > 8) { await yieldNow(); started = performance.now(); }
    }
  }

  function updateStatus(extra = "") {
    const count = entries.length;
    statusElement.textContent = `${count.toLocaleString()} file${count === 1 ? "" : "s"}${extra ? ` · ${extra}` : ""}`;
  }

  // ---- Loading ----
  async function load() {
    setPageState("loading");
    entries = [];
    rows.clear();
    listElement.replaceChildren();
    const { state, name } = await library.status();
    $("lib-folder").textContent = state === "none" ? "No folder chosen yet" : `Folder: ${name}`;
    show("lib-empty", state === "none");
    show("lib-unsupported", !globalThis.showDirectoryPicker);
    $("lib-choose").disabled = !globalThis.showDirectoryPicker;
    show("lib-allow", state === "needs-permission");
    $("lib-allow-name").textContent = name ? `“${name}”` : "your library folder";
    show("lib-actions", state !== "none");
    show("lib-tools", state === "ready");
    listElement.hidden = state !== "ready";
    statusElement.textContent = "";
    if (state !== "ready") { setPageState(state); return; }

    statusElement.textContent = "Looking through your folder…";
    await loadLocal().catch(() => {});
    try {
      let shown = Promise.resolve();
      await library.scan({
        batch: 60,
        onBatch: batch => {
          for (const entry of batch) { entries.push(entry); fillRow(entry); }
          shown = shown.then(render);
          updateStatus("still looking…");
        }
      });
      await shown;
      await render();
    } catch (error) {
      setPageState("error");
      statusElement.textContent = error?.code === "permission" ? "Niv needs your OK to open the folder."
        : error?.code === "missing" ? "The folder can’t be found. It may have been moved or deleted. Choose it again." : `Could not read the folder: ${error?.message || error}`;
      if (error?.code === "permission") { show("lib-allow", true); show("lib-tools", false); listElement.hidden = true; }
      return;
    }
    updateStatus();
    setPageState("ready");
    // Then the notes, chats and reading places in .niv (other computers' too).
    syncFolder();
  }

  async function syncFolder() {
    try {
      const result = await library.syncAll({ onYield: yieldNow });
      setKnown(result.known || new Map());
      await loadLocal();
      await refill();
      await render();
      updateStatus(result.conflicts ? `${result.conflicts} note${result.conflicts === 1 ? "" : "s"} changed on two computers: both versions kept` : "");
    } catch (error) {
      console.error("Niv library sync failed:", error);
    }
    document.documentElement.dataset.nivLibrarySync = "done";
  }

  // ---- Controls ----
  searchInput.addEventListener("input", () => {
    clearTimeout(searchInput.timer);
    searchInput.timer = setTimeout(() => { query = searchInput.value.trim().toLowerCase(); render(); }, 80);
  });
  for (const button of document.querySelectorAll(".seg button")) {
    button.addEventListener("click", () => {
      sort = button.dataset.sort;
      for (const other of document.querySelectorAll(".seg button")) other.setAttribute("aria-checked", String(other === button));
      render();
    });
  }
  async function choose() {
    try {
      await library.chooseFolder();
    } catch (error) {
      if (error?.name !== "AbortError") statusElement.textContent = error?.message || "Could not open that folder.";
      return;
    }
    load();
  }
  $("lib-choose").addEventListener("click", choose);
  $("lib-change").addEventListener("click", choose);
  $("lib-forget").addEventListener("click", async () => {
    if (!confirm("Stop using this folder? Niv forgets it; nothing in the folder is deleted.")) return;
    await library.forgetFolder();
    load();
  });
  $("lib-allow-button").addEventListener("click", async () => {
    const { state } = await library.allow().catch(() => ({ state: "needs-permission" }));
    if (state === "ready") load();
  });
  // Add files: each is streamed into the folder, one after another.
  $("lib-add").addEventListener("click", () => $("lib-add-input").click());
  $("lib-add-input").addEventListener("change", async event => {
    const files = [...(event.target.files || [])];
    event.target.value = "";
    if (!files.length) return;
    const button = $("lib-add");
    button.disabled = true;
    let added = 0;
    try {
      for (const [index, file] of files.entries()) {
        statusElement.textContent = `Adding ${index + 1} of ${files.length}: ${file.name}`;
        const out = await library.keep({ name: file.name, size: file.size, file });
        if (!out.already) added++;
      }
    } catch (error) {
      statusElement.textContent = `Could not add a file: ${error?.message || error}`;
      button.disabled = false;
      return;
    }
    button.disabled = false;
    await load();
    updateStatus(added ? `${added} added` : "already in your library");
  });

  if (!library || !store) {
    statusElement.textContent = "Niv’s library could not start.";
    setPageState("error");
    return;
  }
  load();
})();
