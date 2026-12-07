// The book reader's shared parts, used by the PDF reader (pdf-viewer.js) and
// the file reader (file-viewer.js): the side rail of section lines, the
// "Go to" pill and its menu, the progress line under the toolbar, the note
// popover with "Go to note" / "Back to the text", contents lists, and the
// short flash that shows where a jump landed. Each reader keeps its own
// idea of where things are (pages for PDFs, chapters and parts for files)
// and hands these parts plain entries. Styles live in pdf-viewer.css, which
// both readers load. The pure helpers are tested in Node.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivReaderBook = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /* ---------- Pure helpers ---------- */

  function isMostlyRtl(text) {
    const value = String(text || "");
    const letters = value.match(/\p{L}/gu) || [];
    const rtlLetters = value.match(/[֐-ࣿ]/g) || [];
    return rtlLetters.length / Math.max(letters.length, 1) >= 0.3;
  }

  // The rail's list: chapters, and (once the whole book is in) the headings
  // inside each chapter as sub-lines. A very long list of chapters is
  // thinned; sub-lines are shown only under the chapter being read.
  // entries: [{ title, index, level, element? }] in reading order;
  // headings: [{ title, index, element }] (index = same unit as entries).
  function railItems(entries, headings = [], { done = true, maxSubs = 14, maxChapters = 60 } = {}) {
    let list = entries.slice();
    const chapterCount = list.filter(entry => !entry.level).length;
    if (chapterCount > maxChapters) {
      list = list.filter(entry => !entry.level);
      const step = Math.ceil(list.length / maxChapters);
      list = list.filter((_, position) => position % step === 0);
    }
    const items = [];
    let parent = null;
    for (const entry of list) {
      // A sub-entry with no chapter above it stands as a chapter.
      const level = entry.level && parent ? 1 : 0;
      // Front matter added ahead of the contents (a preface) holds nothing.
      if (!level) parent = entry.front ? null : entry;
      items.push({ ...entry, level, parent: level ? parent : null });
    }
    if (!done || items.some(item => item.level) || !headings.length) return items;
    const out = [];
    items.forEach((item, position) => {
      out.push(item);
      const end = items[position + 1]?.index ?? Infinity;
      const seen = new Set([String(item.title).toLowerCase()]);
      let count = 0;
      for (const heading of headings) {
        if (heading.index < item.index || heading.index >= end) continue;
        const key = String(heading.title).toLowerCase();
        if (count >= maxSubs || heading.title.length > 90 || heading.title.length < 2 || seen.has(key)) continue;
        seen.add(key);
        count++;
        out.push({ title: heading.title, index: heading.index, element: heading.element, level: 1, heading: true, parent: item });
      }
    });
    return out;
  }

  // The last position whose value is at or before the target, for values
  // that grow with position (tops of pages on screen, character offsets).
  function lastAtOrBefore(count, valueAt, target) {
    let low = 0, high = count - 1, found = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (valueAt(middle) <= target) { found = middle; low = middle + 1; } else high = middle - 1;
    }
    return found;
  }

  // What the rail shows for an entry: "Chapter → section", keeping the
  // section name readable by shortening the chapter part.
  function railLabel(entry) {
    if (!entry.parent) return { label: entry.title, shown: entry.title };
    const parentTitle = String(entry.parent.title || "");
    const label = `${parentTitle} → ${entry.title}`;
    const shown = parentTitle.length > 32 ? `${parentTitle.slice(0, 30).trimEnd()}… → ${entry.title}` : label;
    return { label, shown };
  }

  // Progress in a book without pages: percent of the book and of the
  // chapter, from character offsets.
  function percentProgress(offset, total, chapter) {
    const book = total > 0 ? Math.min(1, Math.max(0, offset / total)) : 0;
    let inChapter = null;
    if (chapter && chapter.end > chapter.start) {
      inChapter = Math.min(1, Math.max(0, (offset - chapter.start) / (chapter.end - chapter.start)));
    }
    const bookPercent = Math.round(book * 100);
    const chapterPercent = inChapter === null ? null : Math.round(inChapter * 100);
    return {
      book, chapter: inChapter, bookPercent, chapterPercent,
      page: `${bookPercent}%`,
      left: chapterPercent === null ? "" : ` · ${chapterPercent}% of chapter`,
      title: chapter?.title
        ? `${chapter.title} · ${chapterPercent}% of this chapter · ${bookPercent}% of the book`
        : `${bookPercent}% of the book`
    };
  }

  // What kind of section a rail title opens, in words for the progress pill:
  // "this part", "this chapter", "the introduction"; "this section" when the
  // title does not say. `label` is "Chapter 3" when the title is numbered.
  const KINDS = [
    [/^(?:part|book|parte|partie|teil)\b|^חלק/iu, "this part"],
    [/^(?:chapter|chap\.|capítulo|chapitre|kapitel)\b|^פרק/iu, "this chapter"],
    [/^(?:introduction|introducción|einleitung|מבוא)/iu, "the introduction"],
    [/^(?:preface|prefacio|préface|vorwort|הקדמה)/iu, "the preface"],
    [/^(?:foreword|avant-propos|פתח דבר)/iu, "the foreword"],
    [/^(?:prologue|prólogo)/iu, "the prologue"],
    [/^(?:epilogue|epílogo|épilogue|אחרית דבר)/iu, "the epilogue"],
    [/^(?:afterword|postface)/iu, "the afterword"],
    [/^(?:conclusions?|conclusión|סיכום)/iu, "the conclusion"],
    [/^(?:appendix|apéndice|annexe|anhang|נספח)/iu, "this appendix"],
    [/^(?:notes|endnotes|notas|הערות)$/iu, "the notes"],
    [/^(?:bibliography|references|further reading|bibliografía|ביבליוגרפיה)/iu, "the bibliography"],
    [/^(?:index|índice analítico|מפתח)/iu, "the index"],
    [/^(?:glossary|glosario)/iu, "the glossary"],
    [/^(?:acknowledge?ments|agradecimientos|remerciements|תודות)/iu, "the acknowledgements"]
  ];
  const NUMBERED = /^(?:(?:chapter|chap\.|capítulo|chapitre|kapitel)\s+)?(\d{1,3}|[IVXLC]{1,7})(?=[\s.:)—–-])/u;
  function sectionKind(title) {
    const text = String(title || "").replace(/\s+/g, " ").trim();
    const number = text.match(NUMBERED)?.[1] || "";
    const found = KINDS.find(([pattern]) => pattern.test(text));
    const words = found ? found[1] : number ? "this chapter" : "this section";
    const part = words === "this part";
    return { words, label: number && !part ? `Chapter ${number}` : "" };
  }

  // The pill's note on the last page of a rail section. It names the kind of
  // section, so it never reads as the end of the book. A part's opening pages
  // end where its first chapter begins: that is said as what comes next.
  function lastPageNote(title, nextTitle = "") {
    const current = sectionKind(title);
    if (current.words === "this part" && nextTitle) {
      const next = sectionKind(nextTitle);
      if (next.words !== "this part") return `next page: ${next.label || "new chapter"}`;
    }
    return `last page of ${current.words}`;
  }

  // Saving a quote: the same words from the same page are one quote, however
  // the selection's spaces or quote marks were picked up. Saving it again
  // shows the one already in the notes instead of adding a copy.
  function quoteKey(text, page) {
    const words = String(text || "").normalize("NFC").replace(/[‘’‚‛]/g, "'").replace(/[“”„‟]/g, '"')
      .replace(/\s+/g, " ").trim();
    return words ? `${String(page || "").trim()}|${words}` : "";
  }

  const api = { isMostlyRtl, railItems, lastAtOrBefore, railLabel, percentProgress, sectionKind, lastPageNote, quoteKey };
  if (typeof document === "undefined") return api;

  /* ---------- DOM ---------- */

  function create(tag, className = "", text = "") {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  }
  function ignored(element) {
    element.dataset.nivIgnore = "";
    return element;
  }

  function toolbarHeight() {
    return document.querySelector(".pdf-toolbar")?.getBoundingClientRect().height || 56;
  }

  // Off-screen parts of a book are laid out only when reached, so the first
  // scroll can land a little off: measure again once and correct.
  function scrollToElement(element, offset = 0) {
    if (!element?.isConnected) return false;
    const place = () => {
      const top = element.getBoundingClientRect().top + window.scrollY - toolbarHeight() - 16 - window.innerHeight * offset;
      window.scrollTo({ top: Math.max(0, top), behavior: "auto" });
    };
    place();
    requestAnimationFrame(() => {
      if (!element.isConnected) return;
      const top = element.getBoundingClientRect().top - toolbarHeight() - 16 - window.innerHeight * offset;
      if (Math.abs(top) > 4) place();
    });
    return true;
  }

  function flash(element) {
    if (!element) return;
    element.classList.remove("pdf-flash");
    void element.offsetWidth;
    element.classList.add("pdf-flash");
    setTimeout(() => element.classList.remove("pdf-flash"), 1800);
  }

  // Section rail: one short line per section on the left edge; the label
  // shows on hover.
  function createRail({ onPick }) {
    const element = ignored(create("nav", "pdf-rail"));
    element.setAttribute("aria-label", "Sections");
    element.hidden = true;
    document.body.append(element);
    const rail = {
      element,
      entries: [],
      chapter: -1,
      // Returns true when the list changed.
      render(entries) {
        const signature = entries.map(entry => `${entry.index}:${entry.level ? 1 : 0}:${entry.title}`).join("|");
        if (element.dataset.signature === signature) return false;
        element.dataset.signature = signature;
        rail.entries = entries;
        let parentPosition = -1;
        element.replaceChildren(...entries.map((entry, position) => {
          if (!entry.level) parentPosition = position;
          const button = create("button", entry.level ? "pdf-rail-item pdf-rail-sub" : "pdf-rail-item");
          button.type = "button";
          button.dataset.position = String(position);
          if (entry.level) button.dataset.parent = String(parentPosition);
          const { label, shown } = railLabel(entry);
          button.append(create("span", "pdf-rail-line"), create("span", "pdf-rail-label", shown));
          button.setAttribute("aria-label", label);
          button.addEventListener("click", () => onPick(entry));
          return button;
        }));
        element.hidden = entries.filter(entry => !entry.level).length < 2;
        return true;
      },
      // active: the entry being read; chapter: its chapter (opens its
      // sub-lines).
      setActive(active, chapter) {
        for (const button of element.children) {
          const position = Number(button.dataset.position);
          button.classList.toggle("is-current", position === active);
          if (button.dataset.parent) button.classList.toggle("is-open", Number(button.dataset.parent) === chapter);
        }
        // Both readers call this as the reader moves: tell who listens
        // (reader-highlights.js: the end-of-chapter card) when the chapter changes.
        if (chapter !== rail.chapter) {
          rail.chapter = chapter;
          const entry = rail.entries[chapter];
          const next = rail.entries.slice(chapter + 1).find(other => !other.level);
          document.dispatchEvent(new CustomEvent("niv:chapter", { detail: {
            position: chapter, title: entry?.title || "", chapters: rail.entries.filter(other => !other.level).length,
            next: next ? rail.entries.indexOf(next) : -1
          } }));
        }
      }
    };
    return rail;
  }

  // The toolbar pill ("p. 29 · 15 left" or "12% · 40% of chapter") and the
  // slim progress line under the toolbar.
  function createPill(defaultText = "Pages") {
    const actions = document.querySelector(".pdf-actions");
    const pill = create("button", "pdf-page-pill");
    pill.type = "button";
    pill.id = "pdf-page-pill";
    pill.setAttribute("aria-haspopup", "dialog");
    pill.setAttribute("aria-expanded", "false");
    pill.title = "Go to a page or section";
    const page = create("span", "pdf-pill-page", defaultText);
    const left = create("span", "pdf-pill-left");
    pill.append(page, left);
    actions?.prepend(pill);
    const line = ignored(create("div", "pdf-progress"));
    line.setAttribute("aria-hidden", "true");
    line.hidden = true;
    line.append(create("span"));
    (document.querySelector(".pdf-toolbar") || document.body).append(line);
    let key = "";
    return {
      pill, page, left, line,
      setPage(text) { if (page.textContent !== text) page.textContent = text; },
      // fraction 0..1 fills the line; null hides it.
      setProgress({ fraction = null, left: leftText = "", title = "" } = {}) {
        const next = `${fraction === null ? "-" : fraction.toFixed(3)}|${leftText}|${title}`;
        if (next === key) return;
        key = next;
        left.textContent = leftText;
        pill.title = title || "Go to a page or section";
        line.hidden = fraction === null;
        if (fraction !== null) line.firstChild.style.transform = `scaleX(${fraction.toFixed(3)})`;
      }
    };
  }

  // The "Go to" menu under the pill: an optional page box, quick jumps and
  // the list of sections.
  function createGoto({ pill, form = null, quick = [], pick, pageOf = () => "" }) {
    const menu = ignored(create("div", "pdf-goto"));
    menu.hidden = true;
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "Go to");
    let input = null;
    if (form) {
      const element = create("form", "pdf-goto-form");
      input = create("input");
      input.type = "text";
      input.placeholder = form.placeholder || "";
      input.setAttribute("aria-label", form.label || "Go to");
      input.autocomplete = "off";
      const go = create("button", "", "Go");
      go.type = "submit";
      element.append(input, go);
      element.addEventListener("submit", event => {
        event.preventDefault();
        if (form.submit(input.value)) { setOpen(false); return; }
        input.setCustomValidity(form.invalid || "Not found");
        input.reportValidity();
        setTimeout(() => input.setCustomValidity(""), 1500);
      });
      menu.append(element);
    }
    const quickRow = create("div", "pdf-goto-quick");
    const quickButtons = quick.map(item => {
      const button = create("button", "", item.label);
      button.type = "button";
      button.addEventListener("click", () => { setOpen(false); item.run(); });
      quickRow.append(button);
      return [button, item];
    });
    const sections = create("ol", "pdf-goto-sections");
    menu.append(quickRow, sections);
    document.body.append(menu);

    function setOpen(open) {
      menu.hidden = !open;
      pill.setAttribute("aria-expanded", String(open));
      if (!open) return;
      const rect = pill.getBoundingClientRect();
      menu.style.top = `${Math.round(rect.bottom + 8)}px`;
      menu.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;
      let shown = 0;
      for (const [button, item] of quickButtons) {
        button.hidden = item.visible ? !item.visible() : false;
        if (!button.hidden) shown++;
      }
      quickRow.hidden = !shown;
      if (input) { input.value = ""; input.focus(); }
      else (sections.querySelector("button") || quickRow.querySelector("button:not([hidden])"))?.focus();
    }
    pill.addEventListener("click", event => {
      event.stopPropagation();
      setOpen(menu.hidden);
    });
    document.addEventListener("click", event => {
      if (!menu.hidden && !menu.contains(event.target) && !pill.contains(event.target)) setOpen(false);
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && !menu.hidden) { setOpen(false); pill.focus(); }
    });
    return {
      menu,
      setOpen,
      renderSections(entries) {
        sections.replaceChildren(...entries.filter(entry => !entry.heading).map(entry => {
          const item = create("li", entry.level ? "pdf-goto-sub" : "");
          const button = create("button");
          button.type = "button";
          button.append(create("span", "", entry.title), create("span", "pdf-goto-page", pageOf(entry) || ""));
          if (isMostlyRtl(entry.title)) button.dir = "rtl";
          button.addEventListener("click", () => { setOpen(false); pick(entry); });
          item.append(button);
          return item;
        }));
      }
    };
  }

  // A contents list (ol.pdf-toc): title, dotted leader, page or place.
  // entries: [{ title, level, part? }]; pageOf(entry) gives the right-hand
  // text; pick(entry) jumps.
  function tocList(entries, { pageOf = () => "", pick }) {
    const list = ignored(create("ol", "pdf-toc"));
    for (const entry of entries) {
      const item = create("li", [entry.level ? "pdf-toc-sub" : entry.part ? "pdf-toc-part" : "", entry.group ? "pdf-toc-group" : ""].filter(Boolean).join(" "));
      const link = create("a");
      link.href = "#";
      const page = create("span", "pdf-toc-page", pageOf(entry) || "");
      link.append(create("span", "pdf-toc-title", entry.title), create("span", "pdf-toc-leader"), page);
      link.addEventListener("click", event => { event.preventDefault(); pick(entry, link); });
      link.nivPage = page;
      if (isMostlyRtl(entry.title)) item.dir = "rtl";
      item.append(link);
      list.append(item);
    }
    return list;
  }

  // Note markers (sup.pdf-note-ref inside root): the note shows on hover
  // (200 ms), focus or click (pinned until a click elsewhere or Esc).
  // resolve(marker) → { label, text, source?, element?, fallback?: { label, run } }.
  // goTo(element) scrolls to a note; "Back to the text" returns.
  function createNotes({ root: documentRoot, resolve, goTo = element => scrollToElement(element, 0.3) }) {
    const popover = ignored(create("div", "pdf-note-popover"));
    popover.hidden = true;
    popover.setAttribute("role", "dialog");
    document.body.append(popover);
    let current = null;

    const back = ignored(create("button", "pdf-note-back", "↩ Back to the text"));
    back.type = "button";
    back.hidden = true;
    document.body.append(back);
    let backTo = null;
    back.addEventListener("click", () => {
      back.hidden = true;
      if (backTo?.isConnected) {
        scrollToElement(backTo, 0.4);
        flash(backTo);
      }
      backTo = null;
    });
    function rememberBack(marker) {
      backTo = marker;
      back.hidden = false;
    }

    function hide() {
      popover.hidden = true;
      delete popover.dataset.pinned;
      current = null;
    }

    function show(marker, pinned = false) {
      current = marker;
      if (pinned) popover.dataset.pinned = ""; else delete popover.dataset.pinned;
      const note = resolve(marker);
      // null: not a note after all (the marker stops being a link).
      if (!note) { hide(); return; }
      popover.replaceChildren(create("span", "pdf-note-label", note.label || marker.dataset.note || ""));
      if (note.text) {
        popover.append(create("span", "", note.text));
        if (isMostlyRtl(note.text)) popover.dir = "rtl"; else popover.removeAttribute("dir");
        if (note.source || note.element) {
          const row = create("div", "pdf-note-actions");
          if (note.source) row.append(create("span", "pdf-note-source", note.source));
          if (note.element) {
            const go = create("button", "", "Go to note");
            go.type = "button";
            go.addEventListener("click", () => {
              hide();
              rememberBack(marker);
              goTo(note.element);
              flash(note.element);
            });
            row.append(go);
          }
          popover.append(row);
        }
      } else {
        popover.removeAttribute("dir");
        popover.append(create("span", "", note.missing || "This note is in the notes section of the book."));
        if (note.fallback) {
          const go = create("button", "", note.fallback.label);
          go.type = "button";
          go.addEventListener("click", () => {
            hide();
            rememberBack(marker);
            note.fallback.run();
          });
          popover.append(go);
        }
      }
      popover.hidden = false;
      place(marker);
    }

    function place(marker) {
      const rect = marker.getBoundingClientRect();
      const width = Math.min(400, window.innerWidth - 24);
      popover.style.width = `${width}px`;
      popover.style.left = `${Math.round(Math.min(Math.max(12, rect.left - width / 2), window.innerWidth - width - 12))}px`;
      const below = rect.bottom + 8;
      popover.style.top = `${Math.round(below + popover.offsetHeight > window.innerHeight ? Math.max(12, rect.top - popover.offsetHeight - 8) : below)}px`;
    }

    // Hover: a short wait before showing; it stays while the pointer is on
    // the marker or the note.
    let hoverTimer = 0, hideTimer = 0;
    function scheduleHide() {
      clearTimeout(hideTimer);
      if ("pinned" in popover.dataset) return;
      hideTimer = setTimeout(hide, 300);
    }
    const markerOf = event => event.target.closest?.(".pdf-note-ref");
    documentRoot.addEventListener("pointerover", event => {
      const marker = markerOf(event);
      if (!marker || event.pointerType === "touch") return;
      clearTimeout(hideTimer);
      clearTimeout(hoverTimer);
      if (current === marker && !popover.hidden) return;
      hoverTimer = setTimeout(() => show(marker), 200);
    });
    documentRoot.addEventListener("pointerout", event => {
      const marker = markerOf(event);
      if (!marker || marker.contains(event.relatedTarget)) return;
      clearTimeout(hoverTimer);
      if (!popover.contains(event.relatedTarget)) scheduleHide();
    });
    popover.addEventListener("pointerenter", () => clearTimeout(hideTimer));
    popover.addEventListener("pointerleave", scheduleHide);
    documentRoot.addEventListener("focusin", event => {
      const marker = markerOf(event);
      if (marker) { clearTimeout(hideTimer); show(marker); }
    });
    documentRoot.addEventListener("focusout", event => {
      if (markerOf(event) && !popover.contains(event.relatedTarget)) scheduleHide();
    });
    documentRoot.addEventListener("click", event => {
      const marker = markerOf(event);
      if (!marker) return;
      event.preventDefault();
      clearTimeout(hoverTimer);
      clearTimeout(hideTimer);
      show(marker, true);
    });
    documentRoot.addEventListener("keydown", event => {
      const marker = markerOf(event);
      if (marker && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); show(marker, true); }
    });
    document.addEventListener("click", event => {
      if (!popover.hidden && !popover.contains(event.target) && !event.target.closest?.(".pdf-note-ref")) hide();
    });
    document.addEventListener("keydown", event => { if (event.key === "Escape") hide(); });
    // The note follows its marker while the page moves under it (a picture
    // loading above, a small scroll) and closes once the marker leaves the view.
    let scrollFrame = 0;
    window.addEventListener("scroll", () => {
      if (popover.hidden || scrollFrame) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0;
        if (popover.hidden) return;
        const rect = current?.isConnected ? current.getBoundingClientRect() : null;
        if (!rect || rect.bottom < toolbarHeight() || rect.top > window.innerHeight) hide();
        else place(current);
      });
    }, { passive: true });

    return { popover, show, hide, rememberBack };
  }

  // A note marker in the text: small, raised, focusable, not read aloud.
  function noteMarker(label, data = {}) {
    const marker = ignored(create("sup", "pdf-note-ref", label));
    marker.tabIndex = 0;
    marker.setAttribute("role", "button");
    marker.setAttribute("aria-label", `Note ${label}`);
    marker.dataset.note = label;
    for (const [key, value] of Object.entries(data)) marker.dataset[key] = value;
    return marker;
  }

  return Object.assign(api, {
    create, ignored, toolbarHeight, scrollToElement, flash,
    createRail, createPill, createGoto, tocList, createNotes, noteMarker
  });
});
