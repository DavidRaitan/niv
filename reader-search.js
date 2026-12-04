// Find in the document (Niv's PDF and file reader), plus the small floating
// column of icons that hints at Search, Notes, Ask and Audiobook while the
// sidebar is closed. The search lives at the top right of the toolbar, where
// Apple's Preview keeps it; ⌘F / Ctrl+F opens it.
(function () {
  "use strict";
  const actions = document.querySelector(".pdf-actions");
  const root = document.getElementById("niv-pdf-document");
  if (!actions || !root) return;

  const icon = {
    search: '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="8.5" cy="8.5" r="5"/><path d="M12.3 12.3 16.5 16.5"/></svg>',
    notes: '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 3.5l3 3-9 9H4.5v-3z"/><path d="M11.5 5.5l3 3"/></svg>',
    ask: '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M4 4.5h12a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H9l-4 3v-3H4A1.5 1.5 0 0 1 2.5 13V6A1.5 1.5 0 0 1 4 4.5z"/></svg>',
    audio: '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 12v-1.5a6.5 6.5 0 0 1 13 0V12"/><rect x="3" y="11.5" width="3.5" height="5" rx="1.5"/><rect x="13.5" y="11.5" width="3.5" height="5" rx="1.5"/></svg>',
    up: '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 12l4-4 4 4"/></svg>',
    down: '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8l4 4 4-4"/></svg>'
  };

  // ---- Search field in the toolbar ----
  const find = document.createElement("div");
  find.className = "niv-find";
  find.setAttribute("data-niv-ignore", "");
  find.innerHTML = `
    <button type="button" class="find-toggle" aria-label="Search in document" title="Search (⌘F)">${icon.search}</button>
    <div class="find-field" hidden>
      <input type="search" class="find-input" placeholder="Search" aria-label="Search in document" dir="auto" autocomplete="off" spellcheck="false">
      <span class="find-count" aria-live="polite"></span>
      <button type="button" class="find-prev" aria-label="Previous match" title="Previous (⇧↩)">${icon.up}</button>
      <button type="button" class="find-next" aria-label="Next match" title="Next (↩)">${icon.down}</button>
    </div>`;
  const sidebarToggle = actions.querySelector("#notes-toggle");
  actions.insertBefore(find, sidebarToggle || null);
  const field = find.querySelector(".find-field"), input = find.querySelector(".find-input"), count = find.querySelector(".find-count");
  const toggle = find.querySelector(".find-toggle");

  const highlights = globalThis.CSS?.highlights && globalThis.Highlight ? CSS.highlights : null;
  let matches = [], current = -1, timer = 0;

  function textNodes() {
    const nodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: node => (node.parentElement?.closest("[data-niv-ignore], script, style") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
    return nodes;
  }
  function search(query) {
    matches = [];
    current = -1;
    const needle = query.trim().toLocaleLowerCase();
    if (needle) {
      const nodes = textNodes();
      let text = "";
      const starts = nodes.map(node => { const start = text.length; text += node.data; return start; });
      const hay = text.toLocaleLowerCase();
      let nodeIndex = 0;
      const locate = offset => {
        while (nodeIndex < nodes.length - 1 && starts[nodeIndex + 1] <= offset) nodeIndex++;
        return [nodes[nodeIndex], offset - starts[nodeIndex]];
      };
      for (let at = hay.indexOf(needle); at >= 0 && matches.length < 2000; at = hay.indexOf(needle, at + needle.length)) {
        const range = document.createRange();
        range.setStart(...locate(at));
        range.setEnd(...locate(at + needle.length));
        matches.push(range);
      }
    }
    paint();
    if (matches.length) go(firstVisible());
    else count.textContent = needle ? "No results" : "";
  }
  // Start from the first match at or below the top of the screen.
  function firstVisible() {
    const index = matches.findIndex(range => range.getBoundingClientRect().bottom > (document.querySelector(".pdf-toolbar")?.offsetHeight || 56));
    return index < 0 ? 0 : index;
  }
  function paint() {
    if (!highlights) return;
    highlights.set("niv-find", new Highlight(...matches));
    highlights.set("niv-find-current", current >= 0 ? new Highlight(matches[current]) : new Highlight());
  }
  function go(index) {
    if (!matches.length) return;
    current = (index + matches.length) % matches.length;
    paint();
    count.textContent = `${current + 1} of ${matches.length}`;
    const box = matches[current].getBoundingClientRect();
    const top = document.querySelector(".pdf-toolbar")?.offsetHeight || 56;
    if (box.top < top + 40 || box.bottom > innerHeight - 80) {
      scrollBy({ top: box.top - top - innerHeight * 0.3, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
  }
  function open() {
    field.hidden = false;
    find.classList.add("open");
    toggle.setAttribute("aria-expanded", "true");
    const selected = String(getSelection()).trim();
    if (selected && selected.length < 80 && root.contains(getSelection().anchorNode)) input.value = selected;
    input.focus();
    input.select();
    if (input.value) search(input.value);
  }
  function close() {
    find.classList.remove("open");
    field.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    matches = [];
    current = -1;
    paint();
    count.textContent = "";
  }
  toggle.addEventListener("click", () => (find.classList.contains("open") ? close() : open()));
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => search(input.value), 120); });
  input.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Enter") { event.preventDefault(); clearTimeout(timer); if (current < 0) search(input.value); else go(current + (event.shiftKey ? -1 : 1)); }
    if (event.key === "Escape") { event.preventDefault(); close(); toggle.focus(); }
  });
  find.querySelector(".find-prev").addEventListener("click", () => go(current - 1));
  find.querySelector(".find-next").addEventListener("click", () => go(current + 1));
  document.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "f") { event.preventDefault(); open(); }
  }, true);
  // A new file in the reader: old matches no longer apply.
  const title = document.querySelector("title");
  if (title) new MutationObserver(() => { if (find.classList.contains("open")) search(input.value); }).observe(title, { childList: true, characterData: true, subtree: true });

  // ---- Floating icons while the sidebar is closed ----
  const dock = document.createElement("nav");
  dock.className = "niv-dock";
  dock.setAttribute("data-niv-ignore", "");
  dock.setAttribute("aria-label", "Reader tools");
  dock.innerHTML = [["search", "Search"], ["notes", "Notes"], ["ask", "Ask about this document"], ["audio", "Audiobook"]]
    .map(([name, label]) => `<button type="button" data-open="${name}" aria-label="${label}" title="${label}">${icon[name]}</button>`).join("");
  document.body.append(dock);
  dock.addEventListener("click", event => {
    const name = event.target.closest("[data-open]")?.dataset.open;
    if (!name) return;
    if (name === "search") return open();
    if (!document.body.classList.contains("notes-open")) document.getElementById("notes-toggle")?.click();
    document.querySelector(`#niv-notes .side-tab[data-tab="${name}"]`)?.click();
  });
})();
