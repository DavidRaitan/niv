// Highlights in Niv's readers (v1.15), for the PDF reader and the file reader.
//  - The select pill (reader-notes.js) has four colour dots: a press marks the
//    words at once (CSS Custom Highlight API: no element is ever wrapped
//    around the book's text), then a small card asks why it matters.
//  - Clicking a highlight opens the same card: colour, note, delete.
//  - Highlights come back when the document opens again: page/sheet + the
//    words + their surroundings (niv-highlights.js findAnchor). One that can
//    no longer be found stays in the list (Highlights page) but is not drawn.
//  - Quotes saved before 1.15 become highlights once (nothing is lost).
//  - The end of a chapter asks, once, what it was about (never while reading
//    aloud: it waits for a pause). Settings can turn it off.
//  - #niv-hl=<id> in the address (from the Highlights page) opens the book
//    at that highlight, lit.
// Everything is kept in Niv's store "highlights" (one record per document),
// which syncs through the library folder like the notes.
(() => {
  const H = globalThis.NivHighlights;
  const store = globalThis.NivStore;
  const readerRoot = document.getElementById("niv-pdf-document");
  if (!H || !store || !readerRoot || !globalThis.chrome?.storage?.local) return;
  const canDraw = !!(globalThis.CSS?.highlights && globalThis.Highlight);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  document.documentElement.style.setProperty("--niv-spring", H.springEasing());
  const kind = readerRoot.dataset.nivDocumentKind === "pdf" || location.pathname.endsWith("pdf-viewer.html") ? "pdf" : "file";
  const EXTRACTOR = `${kind}-1`;

  let docKey = "";
  let record = null;
  const ranges = new Map(); // id -> Range, for highlights found in the text
  let chapter = { position: -1, title: "", since: performance.now() };

  const base = () => ({ id: docKey, docId: docKey, title: store.titleFromDocId(docKey) });
  const items = () => record?.items || [];
  const liveHighlights = () => items().filter(item => item.kind === "highlight" && !item.deleted);
  const elementOf = node => (node?.nodeType === 1 ? node : node?.parentElement);
  const sheets = () => [...readerRoot.querySelectorAll(".pdf-page:not(.pdf-generated-contents)")];

  // ---- Text indexes (one per sheet pair, rebuilt when the text changes) ----
  let indexCache = new Map(), wholeIndex = null, cacheVersion = "";
  function textNodes(scope) {
    const out = [];
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
      acceptNode: node => node.parentElement?.closest("[data-niv-ignore]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) out.push(node);
    return out;
  }
  function freshCache() {
    const version = readerRoot.dataset.nivTextVersion || "";
    if (version !== cacheVersion) { cacheVersion = version; indexCache = new Map(); wholeIndex = null; }
  }
  // The sheet and the one after it (a highlight may run over the edge).
  function sheetIndex(list, at) {
    freshCache();
    if (!indexCache.has(at)) indexCache.set(at, H.buildIndex([list[at], list[at + 1]].filter(Boolean).flatMap(textNodes)));
    return indexCache.get(at);
  }
  function documentIndex() {
    freshCache();
    return wholeIndex || (wholeIndex = H.buildIndex(textNodes(readerRoot)));
  }
  function rangeIn(index, start, end) {
    const a = H.pointAt(index, start), b = H.pointAt(index, end, true);
    if (!a || !b) return null;
    const range = document.createRange();
    try { range.setStart(a.node, a.offset); range.setEnd(b.node, b.offset); } catch { return null; }
    return range.collapsed ? null : range;
  }
  // A boundary point as a text node and offset (a range may start or end
  // on an element).
  function textPoint(container, offset, end) {
    if (container.nodeType === 3) return { node: container, offset };
    const child = end ? container.childNodes[offset - 1] : container.childNodes[offset];
    if (!child) return null;
    if (child.nodeType === 3) return { node: child, offset: end ? child.nodeValue.length : 0 };
    const nodes = textNodes(child);
    const node = end ? nodes[nodes.length - 1] : nodes[0];
    return node ? { node, offset: end ? node.nodeValue.length : 0 } : null;
  }
  // The anchor of a selection: its sheet, the words and their surroundings.
  function anchorOf(range, text) {
    const list = sheets();
    const sheet = elementOf(range.startContainer)?.closest(".pdf-page");
    const at = Math.max(0, list.indexOf(sheet));
    const index = sheetIndex(list, at);
    const a = textPoint(range.startContainer, range.startOffset, false);
    const b = textPoint(range.endContainer, range.endOffset, true);
    let start = a && H.posOf(index, a.node, a.offset), end = b && H.posOf(index, b.node, b.offset);
    if (start == null || end == null || end <= start) {
      const hit = H.findAnchor(index.text, { quote: text });
      if (!hit) return { sheet: at, quote: H.keep(text), prefix: "", suffix: "", offset: 0 };
      ({ start, end } = hit);
    }
    return { sheet: at, ...H.makeAnchor(index.text, start, end) };
  }
  // Find a saved highlight in the text: its page or sheet first, then the
  // whole document. null: not in this text (kept, not drawn).
  function locate(item) {
    const anchor = item.anchor || { quote: item.text };
    const list = sheets();
    let at = -1;
    if (item.page) {
      const page = readerRoot.querySelector(`[data-page-number="${CSS.escape(String(item.page))}"]`);
      if (page) at = list.indexOf(page.closest(".pdf-page"));
    }
    if (at < 0 && Number.isInteger(anchor.sheet) && anchor.sheet < list.length) at = anchor.sheet;
    if (at >= 0) {
      const index = sheetIndex(list, at);
      const hit = H.findAnchor(index.text, anchor);
      if (hit) return rangeIn(index, hit.start, hit.end);
    }
    const index = documentIndex();
    const hit = H.findAnchor(index.text, { ...anchor, offset: undefined });
    return hit ? rangeIn(index, hit.start, hit.end) : null;
  }

  // ---- Drawing: one Highlight per colour ----
  function draw() {
    if (canDraw) {
      for (const color of H.COLORS) {
        const marks = new Highlight();
        marks.priority = -1;
        for (const item of liveHighlights()) if ((item.color || "accent") === color && ranges.has(item.id)) marks.add(ranges.get(item.id));
        CSS.highlights.set(`niv-hl-${color}`, marks);
      }
    }
    document.documentElement.dataset.nivHighlights = `${ranges.size}/${liveHighlights().length}`;
  }
  // Find every highlight again, a few ms at a time (no long task).
  let anchorRun = 0;
  async function anchorAll() {
    const run = ++anchorRun;
    ranges.clear();
    let started = performance.now();
    for (const item of liveHighlights()) {
      if (run !== anchorRun) return;
      const range = locate(item);
      if (range) ranges.set(item.id, range);
      if (performance.now() - started > 8) {
        draw();
        await new Promise(resolve => setTimeout(resolve, 0));
        started = performance.now();
      }
    }
    draw();
    openFromHash();
  }

  // ---- Saving ----
  let saving = Promise.resolve();
  function change(fn) {
    const now = Date.now();
    record = H.updateRecord(record, base(), list => { fn(list, now); return list; }, now);
    const copy = record;
    saving = saving.then(() => store.put("highlights", copy)).catch(() => {});
    return saving;
  }
  async function stamp(item) { return { ...item, deviceId: await store.deviceId() }; }

  async function load() {
    const key = store.docIdFor(location, document.title);
    if (!key) return;
    docKey = key;
    record = await store.get("highlights", key, { includeDeleted: true });
    if (record?.deleted) record = null;
    await migrateQuotes();
    await anchorAll();
  }
  // Quotes kept in the note before 1.15 become highlights, once: a key that
  // is there (even deleted) is never added again.
  async function migrateQuotes() {
    const note = await store.get("notes", docKey).catch(() => null);
    const quotes = H.quotesFromNoteHtml(note?.html || "");
    if (!quotes.length) return;
    const known = new Set(items().map(item => item.key).filter(Boolean));
    const fresh = quotes.filter(quote => { const key = H.keyOf(quote.text, quote.page); if (!key || known.has(key)) return false; known.add(key); return true; });
    if (!fresh.length) return;
    const deviceId = await store.deviceId();
    await change((list, now) => {
      fresh.forEach((quote, i) => H.upsert(list, H.withReview({
        id: H.newId(now + i), kind: "highlight", text: quote.text, key: H.keyOf(quote.text, quote.page), page: quote.page || "",
        label: quote.label || quote.page || "", chapter: "", color: "accent", note: quote.note || "", lang: H.detectLanguage(quote.text),
        createdAt: now, deviceId, anchor: { fp: document.documentElement.dataset.nivContentFp || "", extractorVersion: EXTRACTOR, page: quote.page || "", quote: H.keep(quote.text), prefix: "", suffix: "" }
      }, now), now));
    });
  }

  // ---- Making a highlight (called by the select pill, on press) ----
  async function highlight(picked, color = "accent", { card = true } = {}) {
    if (!picked?.text || !docKey) return null;
    const range = picked.range;
    const key = H.keyOf(picked.text, picked.page);
    const existing = liveHighlights().find(item => item.key === key);
    getSelection()?.removeAllRanges();
    if (existing) {
      // Never twice: the same words on the same page are the same highlight.
      if (existing.color !== color && card) await change(list => H.upsert(list, { id: existing.id, color }));
      if (!ranges.has(existing.id) && range) ranges.set(existing.id, range);
      draw();
      light(existing.id);
      if (card) openCard(existing.id, false);
      return existing.id;
    }
    const now = Date.now();
    const id = H.newId(now);
    const anchor = { fp: document.documentElement.dataset.nivContentFp || "", extractorVersion: EXTRACTOR, page: picked.page || "", ...anchorOf(range, picked.text) };
    const item = await stamp({
      id, kind: "highlight", text: picked.text, key, page: picked.page || "", label: picked.label || "", chapter: chapter.title,
      color, note: "", lang: H.detectLanguage(picked.text), createdAt: now, anchor
    });
    // Drawn first, saved after: the mark is there under the finger.
    record = H.updateRecord(record, base(), list => { H.upsert(list, item, now); return list; }, now);
    ranges.set(id, range);
    draw();
    if (card) openCard(id, true);
    saving = saving.then(() => store.put("highlights", record)).catch(() => {});
    return id;
  }

  // ---- The card: colour, why it matters, delete ----
  const cardEl = document.createElement("div");
  cardEl.className = "niv-hl-card";
  cardEl.hidden = true;
  cardEl.dataset.nivIgnore = "";
  cardEl.setAttribute("role", "dialog");
  cardEl.setAttribute("aria-label", "Highlight");
  cardEl.innerHTML = `<div class="hl-card-row"><div class="hl-dots" role="radiogroup" aria-label="Colour">${H.COLORS.map(color =>
    `<button type="button" class="hl-dot" data-color="${color}" role="radio" aria-label="${H.COLOR_NAMES[color]}" title="${H.COLOR_NAMES[color]}"></button>`).join("")}</div>` +
    `<button type="button" class="hl-delete" title="Delete this highlight">Delete</button></div>` +
    `<textarea class="hl-why" rows="2" aria-label="Why it matters to you"></textarea>`;
  document.body.append(cardEl);
  const why = cardEl.querySelector(".hl-why");
  why.placeholder = H.WHY_PROMPT;
  let cardId = "", noteTimer = 0, closeTimer = 0;

  function place(el, id) {
    const rects = ranges.get(id)?.getClientRects();
    const box = rects?.length ? rects[rects.length - 1] : ranges.get(id)?.getBoundingClientRect();
    if (!box) return;
    const width = el.offsetWidth || 320;
    const left = Math.max(8, Math.min(innerWidth - width - 8, box.left + box.width / 2 - width / 2));
    el.style.left = `${Math.round(left + scrollX)}px`;
    el.style.top = `${Math.round(box.bottom + scrollY + 8)}px`;
  }
  function openCard(id, fresh) {
    const item = liveHighlights().find(other => other.id === id);
    if (!item) return;
    if (cardId && cardId !== id) saveNote();
    cardId = id;
    clearTimeout(closeTimer);
    why.value = item.note || "";
    why.placeholder = H.WHY_PROMPT;
    for (const dot of cardEl.querySelectorAll(".hl-dot")) dot.setAttribute("aria-checked", String(dot.dataset.color === (item.color || "accent")));
    cardEl.classList.toggle("is-new", fresh);
    cardEl.hidden = false;
    place(cardEl, id);
    void cardEl.offsetWidth;
    cardEl.classList.add("open");
    why.focus({ preventScroll: true });
    // Plus: a question about the passage (not built yet). Whatever is set
    // here may return a better prompt for this highlight.
    const ask = globalThis.NivHighlightQuestion;
    if (typeof ask === "function") Promise.resolve(ask({ ...item, book: base().title })).then(text => { if (text && cardId === id && !why.value) why.placeholder = String(text); }).catch(() => {});
  }
  function closeCard() {
    if (!cardId) return;
    saveNote();
    cardId = "";
    cardEl.classList.remove("open");
    // Interruptible: opening again before this ends simply reverses it.
    closeTimer = setTimeout(() => { if (!cardEl.classList.contains("open")) cardEl.hidden = true; }, reduced.matches ? 0 : 240);
  }
  function saveNote() {
    clearTimeout(noteTimer);
    noteTimer = 0;
    const item = liveHighlights().find(other => other.id === cardId);
    const note = why.value.trim();
    if (!item || note === (item.note || "")) return;
    change((list, now) => { const next = H.upsert(list, { id: item.id, note }, now); Object.assign(next, H.withReview(next, now)); });
  }
  why.addEventListener("input", () => { clearTimeout(noteTimer); noteTimer = setTimeout(saveNote, 500); });
  why.addEventListener("keydown", event => {
    if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) { event.preventDefault(); closeCard(); }
  });
  cardEl.addEventListener("click", event => {
    const dot = event.target.closest(".hl-dot");
    if (dot && cardId) {
      const id = cardId, color = dot.dataset.color;
      for (const other of cardEl.querySelectorAll(".hl-dot")) other.setAttribute("aria-checked", String(other === dot));
      change(list => H.upsert(list, { id, color }));
      draw();
      return;
    }
    if (event.target.closest(".hl-delete") && cardId) {
      const id = cardId;
      cardId = "";
      clearTimeout(noteTimer);
      ranges.delete(id);
      change((list, now) => { const at = list.findIndex(other => other.id === id); if (at >= 0) list[at] = H.tombstone(list[at], now); });
      draw();
      cardEl.classList.remove("open");
      cardEl.hidden = true;
    }
  });
  document.addEventListener("pointerdown", event => {
    if (cardId && !cardEl.contains(event.target)) closeCard();
  }, true);
  document.addEventListener("keydown", event => { if (event.key === "Escape" && cardId) closeCard(); });

  // Clicking marked words opens their card.
  function caretAt(x, y) {
    if (document.caretPositionFromPoint) { const at = document.caretPositionFromPoint(x, y); return at && { node: at.offsetNode, offset: at.offset }; }
    const at = document.caretRangeFromPoint?.(x, y);
    return at && { node: at.startContainer, offset: at.startOffset };
  }
  function highlightAt(x, y) {
    const at = caretAt(x, y);
    if (!at || !readerRoot.contains(at.node)) return "";
    for (const [id, range] of ranges) {
      try {
        if (!range.isPointInRange(at.node, at.offset)) continue;
        // The caret lands between characters: check the box too.
        for (const rect of range.getClientRects()) if (x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top - 1 && y <= rect.bottom + 1) return id;
      } catch {}
    }
    return "";
  }
  readerRoot.addEventListener("click", event => {
    if (!ranges.size || event.button !== 0) return;
    const selection = getSelection();
    if (selection && !selection.isCollapsed) return;
    const id = highlightAt(event.clientX, event.clientY);
    if (id) openCard(id, false);
  });

  // ---- Lit: a highlight opened from the Highlights page ----
  let litTimer = 0;
  function light(id) {
    const range = ranges.get(id);
    if (!range || !canDraw) return;
    CSS.highlights.set("niv-hl-focus", new Highlight(range));
    clearTimeout(litTimer);
    litTimer = setTimeout(() => CSS.highlights.delete("niv-hl-focus"), 4000);
  }
  let hashDone = "";
  function openFromHash() {
    const id = decodeURIComponent((location.hash.match(/niv-hl=([^&]+)/) || [])[1] || "");
    if (!id || id === hashDone || !ranges.has(id)) return;
    hashDone = id;
    const target = elementOf(ranges.get(id).startContainer);
    target?.scrollIntoView({ block: "center", behavior: "instant" });
    light(id);
    document.documentElement.dataset.nivHighlightOpened = id;
  }
  addEventListener("hashchange", () => { hashDone = ""; openFromHash(); });

  // ---- End of a chapter: "what was it about?" ----
  const chapterEl = document.createElement("div");
  chapterEl.className = "niv-chapter-card";
  chapterEl.hidden = true;
  chapterEl.dataset.nivIgnore = "";
  chapterEl.setAttribute("role", "dialog");
  chapterEl.setAttribute("aria-label", "Chapter summary");
  chapterEl.innerHTML = `<p class="cc-title"></p><label class="cc-ask"></label><textarea class="cc-text" rows="2"></textarea>` +
    `<div class="cc-row"><button type="button" class="cc-later">Not now</button><button type="button" class="cc-save">Save</button></div>`;
  document.body.append(chapterEl);
  const chapterText = chapterEl.querySelector(".cc-text");
  chapterEl.querySelector(".cc-ask").textContent = H.CHAPTER_PROMPT;
  chapterText.setAttribute("aria-label", H.CHAPTER_PROMPT);
  let asking = null, waiting = null;
  const settings = { prompt: true };
  chrome.storage.local.get("nivChapterPrompt").then(value => { settings.prompt = value.nivChapterPrompt !== false; }).catch(() => {});
  chrome.storage.onChanged?.addListener((changes, area) => { if (area === "local" && changes.nivChapterPrompt) settings.prompt = changes.nivChapterPrompt.newValue !== false; });
  const playing = () => document.documentElement.hasAttribute("data-niv-playing");
  // Seconds in a chapter before it counts as read (tests set this lower).
  const minMs = () => Number(globalThis.NivChapterPrompt?.minMs ?? 60000);

  function wasAsked(chapterKey) {
    return items().some(item => (item.kind === "asked" || item.kind === "summary") && item.chapterKey === chapterKey);
  }
  function maybeAsk(done) {
    if (!settings.prompt || !docKey || !done.title || !H.isChapterTitle(done.title)) return;
    if (performance.now() - done.since < minMs()) return;
    const chapterKey = H.chapterKeyOf(done.position, done.title);
    if (wasAsked(chapterKey) || asking?.chapterKey === chapterKey) return;
    const ask = { chapterKey, title: done.title };
    if (playing()) { waiting = ask; return; }
    showChapterCard(ask);
  }
  function showChapterCard(ask) {
    waiting = null;
    if (asking || wasAsked(ask.chapterKey)) return;
    asking = ask;
    chapterEl.querySelector(".cc-title").textContent = ask.title;
    chapterText.value = "";
    chapterEl.hidden = false;
    void chapterEl.offsetWidth;
    chapterEl.classList.add("open");
    chapterEl.dataset.open = "1";
    document.documentElement.dataset.nivChapterAsked = ask.chapterKey;
    // Asked once, on every device: the marker syncs with the highlights.
    change((list, now) => H.upsert(list, { id: `ask:${ask.chapterKey}`, kind: "asked", chapterKey: ask.chapterKey }, now));
  }
  function closeChapterCard() {
    asking = null;
    delete chapterEl.dataset.open;
    chapterEl.classList.remove("open");
    setTimeout(() => { if (!chapterEl.dataset.open) chapterEl.hidden = true; }, reduced.matches ? 0 : 240);
  }
  function saveSummary() {
    const text = chapterText.value.trim();
    const ask = asking;
    closeChapterCard();
    if (!text || !ask) return;
    change((list, now) => {
      const at = list.find(item => item.id === `sum:${ask.chapterKey}`);
      H.upsert(list, H.withReview({ id: `sum:${ask.chapterKey}`, kind: "summary", chapter: ask.title, chapterKey: ask.chapterKey, text, lang: H.detectLanguage(text), createdAt: at?.createdAt || now }, now), now);
    });
    globalThis.NivReaderNotes?.addSummary?.(ask.title, text);
  }
  chapterEl.querySelector(".cc-save").addEventListener("click", saveSummary);
  chapterEl.querySelector(".cc-later").addEventListener("click", closeChapterCard);
  chapterText.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); closeChapterCard(); }
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); saveSummary(); }
  });

  document.addEventListener("niv:chapter", event => {
    const next = event.detail || {};
    const done = chapter;
    chapter = { position: next.position, title: String(next.title || ""), since: performance.now() };
    // Moving on to a later chapter: the one before is done.
    if (next.position > done.position && done.position >= 0) maybeAsk(done);
  });
  // The last chapter ends at the end of the book.
  let bottomTimer = 0;
  addEventListener("scroll", () => {
    if (bottomTimer) return;
    bottomTimer = setTimeout(() => {
      bottomTimer = 0;
      const root = document.scrollingElement;
      if (root && root.scrollTop + innerHeight >= root.scrollHeight - 40) maybeAsk(chapter);
    }, 250);
  }, { passive: true });
  document.addEventListener("niv:playback", event => { if (!event.detail?.playing && waiting) showChapterCard(waiting); });

  // ---- Wiring ----
  globalThis.NivReaderHighlights = { highlight, openCard, ranges: () => ranges, reload: () => load() };
  let loadedFor = "";
  document.addEventListener("niv:document-ready", () => {
    if (document.documentElement.dataset.nivDocumentState !== "ready") return;
    const key = store.docIdFor(location, document.title);
    if (key === loadedFor) return;
    loadedFor = key;
    load().catch(() => {});
  });
  // The text was laid out again (text size, a later page came in): find
  // the highlights again.
  let textTimer = 0;
  new MutationObserver(() => {
    if (!docKey) return;
    clearTimeout(textTimer);
    textTimer = setTimeout(() => anchorAll().catch(() => {}), 150);
  }).observe(readerRoot, { attributes: true, attributeFilter: ["data-niv-text-version"] });
  // Highlights from another device (reader-library.js merged them).
  document.addEventListener("niv:library-merged", async event => {
    if (!(event.detail?.stores || []).includes("highlights") || !docKey) return;
    const fresh = await store.get("highlights", docKey).catch(() => null);
    if (fresh) { record = fresh; await anchorAll(); }
  });
})();
