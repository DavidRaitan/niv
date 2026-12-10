// Niv's reader page for files opened in a tab (see file-formats.js). It renders
// the file as clean HTML inside #niv-pdf-document, which tts-player.js reads
// with sentence highlighting, exactly like the PDF viewer.
(() => {
  const F = globalThis.NivFileFormats;
  const FB = globalThis.NivFileBook;
  const UI = globalThis.NivReaderBook;
  const extensionApi = globalThis.chrome;
  const MAX_TEXT_CHARS = 4000000;
  const MAX_TABLE_ROWS = 20000;

  const documentRoot = document.getElementById("niv-pdf-document");
  const titleElement = document.getElementById("file-title");
  const statusElement = document.getElementById("file-status");
  const errorElement = document.getElementById("file-error");
  const errorTitleElement = document.getElementById("file-error-title");
  const errorDetailElement = document.getElementById("file-error-detail");
  const settingsButton = document.getElementById("open-settings");
  const nativeViewerButton = document.getElementById("native-viewer");
  const emptyElement = document.getElementById("file-empty");
  const fileInput = document.getElementById("file-input");

  const params = new URLSearchParams(location.search);
  let originalUrl = params.get("url") || "";
  // ?lib=<path inside the library folder>: read through the stored folder handle.
  let libPath = params.get("lib") || "";
  let currentKind = "";
  const allowLibraryButton = document.getElementById("allow-library");

  // What "Keep in my library" copies (reader-library.js): a picked File, a
  // web or file:// address, or a file already in the library folder.
  function noteSource(source) {
    globalThis.NivReaderSource = source;
  }
  // The same content gets the same fingerprint on every computer (size +
  // first and last 64 KB), so notes in the library folder find their book.
  async function markFingerprint(bytes) {
    delete document.documentElement.dataset.nivContentFp;
    try {
      const fp = await globalThis.NivLibrary?.fingerprint(bytes);
      if (fp) document.documentElement.dataset.nivContentFp = fp;
    } catch {}
  }

  const KIND_LABELS = {
    text: "Text", markdown: "Markdown", csv: "CSV", tsv: "TSV", json: "JSON", log: "Log",
    code: "Code", subtitles: "Subtitles", docx: "Word document", epub: "EPUB book"
  };

  function setDocumentState(state) {
    document.documentElement.dataset.nivDocumentState = state;
    if (state !== "loading") document.dispatchEvent(new CustomEvent("niv:document-ready"));
  }

  function create(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function applyDirection(element, text) {
    const direction = F.textDirection(text);
    if (direction) element.dir = direction;
  }

  // Invisible "." so Niv pauses (and highlights) per line, row or heading.
  function appendPause(element, text) {
    const suffix = F.pauseSuffix(text);
    if (suffix) element.appendChild(create("span", "niv-pause", suffix));
  }

  function safeHref(href) {
    if (!href || href.startsWith("#")) return "";
    try {
      const url = new URL(href, originalUrl || undefined);
      if (["http:", "https:", "mailto:"].includes(url.protocol)) return url.href;
      if (url.protocol === "file:" && originalUrl.startsWith("file:")) return url.href;
    } catch (error) {
    }
    return "";
  }

  function appendInline(parent, segments) {
    for (const segment of segments) {
      if (segment.note) {
        parent.appendChild(UI.noteMarker(segment.label || "*", { noteKey: segment.note }));
        continue;
      }
      if (segment.jump) {
        const link = create("a", "file-jump", segment.text);
        link.href = "#";
        link.dataset.jump = segment.jump;
        parent.appendChild(link);
        continue;
      }
      let node = document.createTextNode(segment.text);
      const wrap = tag => {
        const element = document.createElement(tag);
        element.appendChild(node);
        node = element;
      };
      if (segment.code) wrap("code");
      if (segment.em) wrap("em");
      if (segment.strong) wrap("strong");
      if (segment.del) wrap("del");
      const href = safeHref(segment.href);
      if (href) {
        wrap("a");
        node.href = href;
        node.target = "_blank";
        node.rel = "noopener noreferrer";
      }
      parent.appendChild(node);
    }
  }

  function fillBlock(element, block) {
    const text = block.inline ? F.inlineText(block.inline) : block.text;
    if (block.inline) appendInline(element, block.inline);
    else element.textContent = text;
    if (block.dir) element.dir = block.dir;
    else applyDirection(element, text);
    appendPause(element, text);
    return element;
  }

  function renderTable(container, header, rows) {
    const toText = cell => Array.isArray(cell) ? F.inlineText(cell) : String(cell ?? "");
    const wrapper = create("div", "table-wrap");
    const table = create("table", "file-table");
    const sample = [header, ...rows.slice(0, 50)].flat().map(toText).join(" ");
    applyDirection(table, sample);
    const addRow = (section, cells, cellTag) => {
      const row = document.createElement("tr");
      const suffixes = F.delimitedCellSuffixes(cells.map(toText));
      cells.forEach((cell, index) => {
        const element = document.createElement(cellTag);
        if (Array.isArray(cell)) appendInline(element, cell);
        else element.textContent = toText(cell);
        applyDirection(element, toText(cell));
        if (suffixes[index]) element.appendChild(create("span", "niv-pause", suffixes[index]));
        row.appendChild(element);
      });
      section.appendChild(row);
    };
    if (header?.length) {
      const head = document.createElement("thead");
      addRow(head, header, "th");
      table.appendChild(head);
    }
    const body = document.createElement("tbody");
    rows.slice(0, MAX_TABLE_ROWS).forEach(cells => addRow(body, cells, "td"));
    table.appendChild(body);
    wrapper.appendChild(table);
    container.appendChild(wrapper);
    if (rows.length > MAX_TABLE_ROWS) {
      addNotice(container, `Showing the first ${MAX_TABLE_ROWS.toLocaleString()} of ${rows.length.toLocaleString()} rows.`);
    }
  }

  function renderLines(container, lines, className = "line") {
    const group = create("div", "line-group");
    for (const line of lines) {
      const paragraph = create("p", className);
      fillBlock(paragraph, { text: line });
      group.appendChild(paragraph);
    }
    container.appendChild(group);
  }

  // book (optional): { offset, heading(block, index) -> element|null,
  // toc(block) -> element, placed(index, element) } for book pages.
  function renderBlocks(container, blocks, book = null) {
    let list = null;
    let quote = null;
    let notes = null;
    blocks.forEach((block, position) => {
      const index = book ? book.offset + position : position;
      if (block.type !== "list-item" || block.note) list = null;
      if (block.type !== "quote-text" || block.note) quote = null;
      if (!block.note) notes = null;
      // Footnotes set inside the text (EPUB asides): shown small, not read.
      const target = block.note ? (notes || container.appendChild(notes = UI.ignored(create("aside", "pdf-notes file-inline-notes")))) : container;
      let element = null;
      switch (block.type) {
        case "heading":
          element = book?.heading(block, index) || fillBlock(create(`h${Math.min(6, Math.max(1, block.level || 1))}`), block);
          target.appendChild(element);
          break;
        case "paragraph":
          element = book?.heading(block, index) || fillBlock(create("p"), block);
          target.appendChild(element);
          break;
        case "toc":
          if (book) target.appendChild(element = book.toc(block));
          break;
        case "list-item":
          if (!list) target.appendChild(list = create("ul"));
          list.appendChild(element = fillBlock(create("li"), block));
          break;
        case "quote-text":
          if (!quote) target.appendChild(quote = create("blockquote"));
          quote.appendChild(element = fillBlock(create("p"), block));
          break;
        case "list": {
          const ordered = block.items[0]?.ordered && block.items.every(item => item.depth > 0 || item.ordered);
          const listElement = create(ordered ? "ol" : "ul");
          if (ordered && block.items[0].number > 1) listElement.start = block.items[0].number;
          for (const item of block.items) {
            const listItem = create("li");
            if (item.depth) listItem.style.marginInlineStart = `${item.depth * 1.5}em`;
            if (item.checked !== null) {
              listItem.classList.add("task-item");
              const box = create("span", "task-box", item.checked ? "☑ " : "☐ ");
              box.dataset.nivIgnore = "";
              listItem.appendChild(box);
            }
            fillBlock(listItem, item);
            listElement.appendChild(listItem);
          }
          target.appendChild(element = listElement);
          break;
        }
        case "quote": {
          element = create("blockquote");
          renderBlocks(element, block.blocks);
          target.appendChild(element);
          break;
        }
        case "code": {
          const figure = create("figure", "code-block");
          figure.dataset.nivIgnore = "";
          figure.appendChild(create("figcaption", "", `${block.lang ? block.lang + " " : ""}code · not read aloud`));
          const pre = create("pre");
          pre.appendChild(create("code", "", block.text));
          figure.appendChild(pre);
          target.appendChild(element = figure);
          break;
        }
        case "hr":
          container.appendChild(create("hr"));
          break;
        case "table":
          renderTable(target, block.header, block.rows);
          element = target.lastElementChild;
          break;
        case "lines":
          renderLines(target, block.lines);
          element = target.lastElementChild;
          break;
        default:
          break;
      }
      if (book && element) book.placed(index, element);
    });
  }

  function addNotice(container, text) {
    const notice = create("p", "file-notice", text);
    notice.dataset.nivIgnore = "";
    container.appendChild(notice);
  }

  function newSheet(kind) {
    const sheet = create("article", `pdf-page file-sheet file-${kind}`);
    documentRoot.appendChild(sheet);
    return sheet;
  }

  function renderCode(sheet, text) {
    const view = create("div", "code-view");
    view.dir = "ltr";
    for (const line of F.textToLines(text, { keepBlank: true })) {
      const element = create("div", "code-line", line);
      if (line.trim()) appendPause(element, line);
      view.appendChild(element);
    }
    sheet.appendChild(view);
  }

  function renderJson(sheet, text) {
    let value;
    try {
      value = JSON.parse(text);
    } catch (error) {
      addNotice(sheet, "This JSON could not be parsed, so it is shown as plain code.");
      renderCode(sheet, text);
      return;
    }
    for (const line of F.jsonToOutline(value)) {
      const paragraph = create("p", "json-line");
      paragraph.style.paddingInlineStart = `${line.depth * 1.4}em`;
      const spoken = F.outlineLineText(line);
      if (line.key) {
        paragraph.appendChild(create("span", "json-key", line.value === "" ? `${line.key}:` : `${line.key}: `));
        if (line.value !== "") paragraph.appendChild(document.createTextNode(line.value));
      } else {
        paragraph.textContent = line.value;
      }
      applyDirection(paragraph, spoken);
      appendPause(paragraph, spoken);
      sheet.appendChild(paragraph);
    }
  }

  function renderSubtitles(sheet, text) {
    const groups = F.groupCues(F.parseSubtitles(text));
    if (!groups.length) addNotice(sheet, "No spoken lines were found in these subtitles.");
    for (const group of groups) {
      const paragraph = create("p", "cue");
      const time = create("span", "cue-time", F.formatTimestamp(group.start));
      time.dataset.nivIgnore = "";
      paragraph.appendChild(time);
      paragraph.appendChild(document.createTextNode(group.text));
      applyDirection(paragraph, group.text);
      appendPause(paragraph, group.text);
      sheet.appendChild(paragraph);
    }
  }

  function renderText(text, kind) {
    const sheet = newSheet(kind);
    if (!["code", "log", "json"].includes(kind)) applyDirection(sheet, text.slice(0, 20000));
    if (kind === "markdown") {
      renderBlocks(sheet, F.parseMarkdown(text));
    } else if (kind === "csv" || kind === "tsv") {
      const rows = F.parseDelimited(text, kind === "tsv" ? "\t" : F.detectDelimiter(text));
      if (rows.length) renderTable(sheet, rows[0], rows.slice(1));
    } else if (kind === "json") {
      renderJson(sheet, text);
    } else if (kind === "code") {
      renderCode(sheet, text);
    } else if (kind === "log") {
      renderLines(sheet, F.textToLines(text), "line log-line");
    } else if (kind === "subtitles") {
      renderSubtitles(sheet, text);
    } else {
      renderBlocks(sheet, F.plainTextToBlocks(text));
    }
    if (!sheet.childElementCount) addNotice(sheet, "This file is empty.");
  }

  function wordCount() {
    const text = documentRoot.innerText || "";
    return (text.match(/[\p{L}\p{N}]+/gu) || []).length;
  }

  function setTitle(title) {
    titleElement.textContent = title;
    document.title = `${title} — Niv Reader`;
  }

  // ---------- Books: .docx, .epub, Markdown and plain text ----------
  // Shown like the PDF book (pdf-viewer.css, reader-book.js): chapters on
  // their own sheets, the side rail, contents, note popovers, and a pill
  // with the percent read. The file is parsed in a worker and the pages are
  // built in short slices, so a big book never freezes the page.

  const SLICE_MS = 8;
  let bookUi = null;
  let shown = null;
  let textVersion = 0;
  let renderToken = 0;

  function bumpTextVersion() {
    documentRoot.dataset.nivTextVersion = String(++textVersion);
  }

  const nextFrame = () => new Promise(resolve => {
    if (globalThis.scheduler?.yield) globalThis.scheduler.yield().then(resolve);
    else setTimeout(resolve, 0);
  });

  function parseBook(bytes, kind, contentType) {
    const parseHere = () => FB.parseFile(bytes, kind, contentType);
    let worker;
    try {
      worker = new Worker("file-worker.js");
    } catch (error) {
      return parseHere();
    }
    return new Promise((resolve, reject) => {
      worker.onmessage = event => {
        worker.terminate();
        if (event.data?.error) reject(new Error(event.data.error));
        else resolve(event.data.book);
      };
      // The worker could not start or crashed: parse on the page instead.
      worker.onerror = event => {
        event.preventDefault?.();
        worker.terminate();
        parseHere().then(resolve, reject);
      };
      worker.postMessage({ id: 1, bytes, kind, contentType });
    });
  }

  function percentAt(index) {
    if (!shown || index < 0) return "";
    const { book } = shown;
    return `${Math.round(((book.starts[index] ?? book.total) / Math.max(1, book.total)) * 100)}%`;
  }

  function sheetIndexOf(index) {
    const sheets = shown.book.sheets;
    return Math.max(0, UI.lastAtOrBefore(sheets.length, position => sheets[position].from, index));
  }

  // Scroll to a block: its element once built, else its part or sheet.
  function jumpToBlock(index, { flashIt = true } = {}) {
    if (!shown || index === undefined || index < 0) return false;
    const { book, sheetElements, blockElements, parts } = shown;
    const sheet = sheetIndexOf(index);
    let element = book.sheets[sheet]?.from === index && book.sheets[sheet].chapter ? sheetElements[sheet] : blockElements.get(index);
    if (!element) {
      const part = parts[Math.max(0, UI.lastAtOrBefore(parts.length, position => parts[position].from, index))];
      element = part?.element?.isConnected ? part.element : sheetElements[sheet];
    }
    if (!element) return false;
    UI.scrollToElement(element);
    if (flashIt && element !== sheetElements[sheet]) UI.flash(element);
    return true;
  }

  function goToPercent(value) {
    const number = Number(String(value).replace(/[%\s]/g, ""));
    if (!shown || !Number.isFinite(number) || number < 0 || number > 100) return false;
    const { book } = shown;
    const target = (number / 100) * book.total;
    const index = Math.max(0, UI.lastAtOrBefore(book.starts.length, position => book.starts[position], target));
    return jumpToBlock(index, { flashIt: false });
  }

  function ensureBookUi() {
    if (bookUi) return bookUi;
    const rail = UI.createRail({ onPick: entry => jumpToBlock(entry.index) });
    const pill = UI.createPill("0%");
    pill.pill.title = "Go to a section or percent";
    const goto = UI.createGoto({
      pill: pill.pill,
      form: {
        placeholder: "Go to %",
        label: "Go to a percent of the book",
        invalid: "Type a number from 0 to 100",
        submit: goToPercent
      },
      quick: [
        { label: "Beginning of the book", run: () => window.scrollTo({ top: 0, behavior: "auto" }) },
        { label: "Contents", visible: () => !!shown?.contentsElement?.isConnected, run: () => UI.scrollToElement(shown.contentsElement) }
      ],
      pick: entry => jumpToBlock(entry.index),
      pageOf: entry => percentAt(entry.index)
    });
    UI.createNotes({
      root: documentRoot,
      resolve(marker) {
        const note = shown?.book.notes[marker.dataset.noteKey];
        if (!note) return { label: marker.dataset.note, missing: "This note could not be found in the file." };
        const element = note.anchor ? shown.blockElements.get(shown.book.anchors[note.anchor]) : shown.noteElements.get(marker.dataset.noteKey);
        if (!note.text) {
          return {
            label: note.label,
            missing: "This note is in the notes section of the book.",
            fallback: note.anchor ? { label: "Go to note", run: () => jumpToBlock(shown.book.anchors[note.anchor]) } : null
          };
        }
        return { label: note.label, text: note.text, element: element || null, source: note.anchor ? "Notes" : "" };
      },
      goTo: element => UI.scrollToElement(element, 0.3)
    });
    documentRoot.addEventListener("click", event => {
      const link = event.target.closest?.("a.file-jump");
      if (!link || !shown) return;
      event.preventDefault();
      const key = link.dataset.jump;
      const anchors = shown.book.anchors;
      const index = anchors[key] ?? anchors[key.split("#")[0]];
      if (index !== undefined) jumpToBlock(index);
    });
    let queued = false;
    window.addEventListener("scroll", () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        trackPosition();
      });
    }, { passive: true });
    window.addEventListener("resize", () => trackPosition(), { passive: true });
    bookUi = { rail, pill, goto };
    return bookUi;
  }

  // Where the reader is, by characters: the part at the top of the window
  // and how far into it.
  function trackPosition() {
    if (!shown || !bookUi) return;
    const { book, parts } = shown;
    const line = UI.toolbarHeight() + 24;
    const built = parts.filter(part => part.element);
    let offset = 0;
    const at = UI.lastAtOrBefore(built.length, position => built[position].element.getBoundingClientRect().top, line);
    if (at >= 0) {
      const part = built[at];
      const rect = part.element.getBoundingClientRect();
      const fraction = rect.height > 0 ? Math.min(1, Math.max(0, (line - rect.top) / rect.height)) : 0;
      offset = part.start + fraction * part.len;
    }
    const root = document.documentElement;
    if (window.scrollY > 0 && window.innerHeight + window.scrollY >= root.scrollHeight - 4) offset = book.total;
    const entries = bookUi.rail.entries;
    const active = UI.lastAtOrBefore(entries.length, position => book.starts[entries[position].index] ?? 0, offset + 1);
    const chapterEntry = active >= 0 ? (entries[active].parent || entries[active]) : null;
    const chapterPosition = chapterEntry ? entries.indexOf(chapterEntry) : -1;
    let chapter = null;
    if (chapterEntry) {
      const next = entries.slice(chapterPosition + 1).find(entry => !entry.level);
      chapter = {
        start: book.starts[chapterEntry.index] ?? 0,
        end: next ? book.starts[next.index] ?? book.total : book.total,
        title: chapterEntry.title
      };
    }
    const progress = UI.percentProgress(offset, book.total, chapter);
    bookUi.pill.setPage(progress.page);
    bookUi.pill.setProgress({ fraction: progress.book, left: progress.left, title: progress.title });
    bookUi.rail.setActive(active, chapterPosition);
  }

  function renderRail(done) {
    const { book, blockElements, sheetElements } = shown;
    const entries = book.rail.map(entry => ({
      title: entry.title,
      index: entry.at,
      level: 0,
      element: book.sheets[entry.sheet]?.from === entry.at ? sheetElements[entry.sheet] : blockElements.get(entry.at)
    }));
    const headings = book.subs
      .map(entry => ({ title: entry.title, index: entry.at, element: blockElements.get(entry.at) }))
      .filter(entry => entry.element);
    if (!bookUi.rail.render(UI.railItems(entries, headings, { done }))) return;
    bookUi.goto.renderSections(bookUi.rail.entries);
    trackPosition();
  }

  function estimateHeight(chars, blocks) {
    const size = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--niv-text-size")) || 17;
    return Math.round((chars * 0.45 + blocks * 14) * (size / 17)) + 40;
  }

  function renderNotesFor(sheetElement, keys) {
    const { book, noteElements } = shown;
    const own = keys.filter(key => book.notes[key] && !book.notes[key].anchor && !noteElements.has(key));
    if (!own.length) return;
    const aside = UI.ignored(create("aside", "pdf-notes"));
    aside.setAttribute("aria-label", "Notes");
    const list = create("ol");
    for (const key of own) {
      const note = book.notes[key];
      const item = create("li");
      item.append(create("span", "pdf-note-label", note.label), document.createTextNode(note.text));
      applyDirection(item, note.text);
      noteElements.set(key, item);
      list.append(item);
    }
    aside.append(list);
    sheetElement.append(aside);
  }

  async function renderBook(book, kind) {
    const token = ++renderToken;
    const ui = ensureBookUi();
    ui.pill.pill.hidden = false;
    documentRoot.classList.add("pdf-book", "file-book");
    if (book.title) setTitle(book.title);
    const blockElements = new Map();
    const noteElements = new Map();
    const parts = [];
    const sheetElements = [];
    shown = { book, kind, blockElements, noteElements, parts, sheetElements, contentsElement: null };

    // Blocks the reader can jump to: chapters, sections, contents entries,
    // anchors and notes.
    const wanted = new Set([...book.rail, ...book.subs].map(entry => entry.at));
    Object.values(book.anchors).forEach(index => wanted.add(index));
    for (const block of book.blocks) if (block.type === "toc") block.entries.forEach(entry => wanted.add(entry.at));
    // In one flow (no chapter sheets), a lone top heading is the title.
    const headingLevels = book.blocks.filter(block => block.type === "heading").map(block => block.level);
    const topLevel = Math.min(...headingLevels);
    const titleAt = !book.sheetsMode && headingLevels.filter(level => level === topLevel).length === 1
      ? book.blocks.findIndex(block => block.type === "heading" && block.level === topLevel) : -1;

    const tocElement = entries => UI.tocList(entries.map(entry => ({ title: entry.title, level: entry.level ? 1 : 0, at: entry.at })), {
      pageOf: entry => percentAt(entry.at),
      pick: entry => jumpToBlock(entry.at)
    });
    // A heading set in capitals is typeset smaller and spaced out (reader-theme.css).
    const markCaps = element => {
      if (globalThis.NivTextQuality?.isCapsLine(element.textContent.trim())) element.classList.add("is-caps");
      return element;
    };
    const context = sheet => ({
      offset: 0,
      heading(block, index) {
        if (block.role === "contents-title") return UI.ignored(fillBlock(create("h3", "pdf-heading"), block));
        const chapterTitle = index === sheet.titleAt || index === titleAt;
        if (block.type === "paragraph") return chapterTitle ? fillBlock(create("p", "pdf-chapter-title"), block) : null;
        if (!chapterTitle) return markCaps(fillBlock(create("h3", "pdf-heading"), block));
        const heading = markCaps(fillBlock(create("h2", "pdf-chapter"), block));
        if (!block.subtitle) return heading;
        const group = create("hgroup", "file-chapter-heading");
        const subtitle = create("p", "pdf-chapter-sub");
        fillBlock(subtitle, { text: block.subtitle });
        group.append(heading, subtitle);
        return group;
      },
      toc: block => tocElement(block.entries.filter(entry => entry.at >= 0)),
      placed(index, element) {
        if (wanted.has(index)) blockElements.set(index, element);
      }
    });

    // All sheets first (empty, with an estimated height), then their text.
    const contentsAfter = book.contents.length
      ? (book.sheets[0] && !book.sheets[0].chapter && book.sheets[0].len < 2500 ? 1 : 0) : -1;
    book.sheets.forEach((sheet, index) => {
      if (index === contentsAfter) addContentsSheet(book, tocElement);
      const classes = ["pdf-page", "file-sheet", `file-${kind}`];
      if (sheet.chapter) classes.push("pdf-chapter-start");
      if (book.sheets[index + 1]?.chapter) classes.push("pdf-chapter-end");
      const element = create("article", classes.join(" "));
      const sample = book.blocks.slice(sheet.from, Math.min(sheet.to, sheet.from + 12)).map(block => block.text || "").join(" ");
      applyDirection(element, sample);
      element.style.containIntrinsicSize = `auto ${estimateHeight(sheet.len, sheet.to - sheet.from)}px`;
      documentRoot.appendChild(element);
      sheetElements.push(element);
      sheet.parts.forEach(part => parts.push(Object.assign({ sheet: index, element: null }, part)));
    });
    if (contentsAfter >= book.sheets.length) addContentsSheet(book, tocElement);
    renderRail(false);

    let sliceStart = performance.now();
    let partial = false;
    for (let position = 0; position < parts.length; position++) {
      const part = parts[position];
      const sheet = book.sheets[part.sheet];
      const element = create("div", "file-part");
      element.style.containIntrinsicSize = `auto ${estimateHeight(part.len, part.to - part.from)}px`;
      const ctx = context(sheet);
      ctx.offset = part.from;
      renderBlocks(element, book.blocks.slice(part.from, part.to), ctx);
      sheetElements[part.sheet].appendChild(element);
      part.element = element;
      if (parts[position + 1]?.sheet !== part.sheet) {
        const keys = [...sheetElements[part.sheet].querySelectorAll(".pdf-note-ref")].map(marker => marker.dataset.noteKey);
        renderNotesFor(sheetElements[part.sheet], [...new Set(keys)]);
      }
      if (performance.now() - sliceStart > SLICE_MS && position + 1 < parts.length) {
        bumpTextVersion();
        if (!partial) {
          partial = true;
          statusElement.textContent = "Preparing the rest of the book…";
          setDocumentState("partial");
          trackPosition();
        }
        await nextFrame();
        if (token !== renderToken) return;
        sliceStart = performance.now();
      }
    }
    bumpTextVersion();
    renderRail(true);
    trackPosition();
  }

  function addContentsSheet(book, tocElement) {
    const sheet = create("article", "pdf-page file-sheet pdf-generated-contents pdf-chapter-start pdf-chapter-end");
    sheet.dataset.nivIgnore = "";
    sheet.append(create("h2", "pdf-chapter", "Contents"), tocElement(book.contents));
    documentRoot.appendChild(sheet);
    shown.contentsElement = sheet;
  }

  function resetBookView() {
    renderToken++;
    shown = null;
    documentRoot.classList.remove("pdf-book", "file-book");
    if (bookUi) {
      bookUi.rail.render([]);
      bookUi.pill.pill.hidden = true;
      bookUi.pill.setProgress({ fraction: null });
    }
  }

  // A local file (picked, dropped or file://) is kept in Niv's store once it
  // is shown, when the page is idle, so the library can open it again.
  function keepLocalFile(bytes, contentType) {
    const store = globalThis.NivStore;
    if (!store || libPath || (originalUrl && !originalUrl.startsWith("file:"))) return;
    const id = store.docIdFor(location, document.title);
    const run = () => store.keepFile(id, new Blob([bytes], { type: contentType || "" }), contentType).catch(() => {});
    globalThis.requestIdleCallback ? requestIdleCallback(run, { timeout: 5000 }) : setTimeout(run, 500);
  }

  async function renderBytes(bytes, kind, contentType, name) {
    currentKind = kind;
    documentRoot.dataset.nivDocumentKind = kind;
    documentRoot.dataset.nivDocumentSize = String(bytes.length);
    if (originalUrl) documentRoot.dataset.nivDocumentUrl = originalUrl;
    else delete documentRoot.dataset.nivDocumentUrl;
    resetBookView();
    documentRoot.replaceChildren();
    bumpTextVersion();
    errorElement.hidden = true;
    emptyElement.hidden = true;
    setTitle(name);
    statusElement.textContent = "Preparing text…";
    await markFingerprint(bytes);
    if (FB.BOOK_KINDS.has(kind)) {
      const book = await parseBook(bytes, kind, contentType);
      if (!book.blocks.length) throw new Error("No readable text was found in this file.");
      await renderBook(book, kind);
      if (book.truncated) addNotice(documentRoot.lastElementChild, "This file is very large; only the beginning is shown.");
      statusElement.textContent = `${KIND_LABELS[kind] || "File"} · ${book.words.toLocaleString()} words ready`;
      setDocumentState("ready");
      keepLocalFile(bytes, contentType);
      return;
    } else {
      let text = F.decodeTextBytes(bytes, contentType);
      const truncated = text.length > MAX_TEXT_CHARS;
      if (truncated) text = text.slice(0, MAX_TEXT_CHARS);
      renderText(text, kind);
      if (truncated) addNotice(documentRoot.lastElementChild, "This file is very large; only the beginning is shown.");
    }
    bumpTextVersion();
    statusElement.textContent = `${KIND_LABELS[kind] || "File"} · ${wordCount().toLocaleString()} words ready`;
    setDocumentState("ready");
    keepLocalFile(bytes, contentType);
  }

  function showError(error) {
    console.error("Niv file reader failed:", error);
    resetBookView();
    documentRoot.replaceChildren();
    statusElement.textContent = "Could not open this file";
    const fileAccess = error?.code === "file-access" || (error?.code === "file-read" && originalUrl.startsWith("file:"));
    settingsButton.hidden = !fileAccess;
    allowLibraryButton.hidden = error?.code !== "permission";
    if (error?.code === "permission") {
      errorTitleElement.textContent = "Niv needs your OK to open your library folder.";
      errorDetailElement.textContent = "Chrome asks again after a restart. Click the button below, then choose Allow.";
    } else if (error?.code === "missing" || error?.code === "no-folder" || error?.code === "bad-path") {
      errorTitleElement.textContent = error.code === "no-folder" ? "No library folder is chosen." : "This file is not in your library folder any more.";
      errorDetailElement.textContent = "Open your library to see what is there, or choose the file below.";
    } else if (fileAccess) {
      errorTitleElement.textContent = "Niv needs permission to open files on your computer.";
      errorDetailElement.textContent = "Open Niv’s extension settings, turn on ‘Allow access to file URLs’, then reopen the file. Or choose the file below to read it once.";
    } else if (error?.code === "web-page") {
      errorTitleElement.textContent = "This link opens a web page, not a file.";
      errorDetailElement.textContent = "Use ‘Open original’ to view it; Niv can read web pages directly.";
    } else {
      errorTitleElement.textContent = "This file could not be opened.";
      errorDetailElement.textContent = error?.message || "The file may require a sign-in or use an unsupported format.";
    }
    errorElement.hidden = false;
    setDocumentState("error");
  }

  function kindForPickedFile(file) {
    const kind = F.EXTENSION_KINDS[F.fileExtension(`file:///${encodeURIComponent(file.name)}`)] || "";
    if (kind) return kind;
    return /^text\//.test(file.type) && !/html/.test(file.type) ? "text" : "";
  }

  async function openPickedFile(file) {
    if (!file) return;
    const kind = kindForPickedFile(file);
    if (kind === "pdf") {
      showError(new Error("Open PDFs directly in Chrome (drag them into a tab); Niv opens its PDF reader automatically."));
      return;
    }
    if (!F.isViewerKind(kind)) {
      showError(new Error(`Niv cannot read “${file.name}”. Try a text, Markdown, CSV, JSON, subtitle, .docx or .epub file.`));
      return;
    }
    originalUrl = "";
    libPath = "";
    noteSource({ name: file.name, size: file.size, file });
    nativeViewerButton.hidden = true;
    history.replaceState(null, "", location.pathname);
    setDocumentState("loading");
    try {
      await renderBytes(new Uint8Array(await file.arrayBuffer()), kind, file.type, file.name);
    } catch (error) {
      showError(error);
    }
  }

  async function loadFromLibrary() {
    const name = libPath.split("/").pop() || "File";
    setTitle(name);
    try {
      const library = globalThis.NivLibrary;
      if (!library) throw new Error("Niv's library could not start.");
      const file = await library.openFile(libPath);
      const kind = kindForPickedFile(file);
      if (kind === "pdf") {
        location.replace(`pdf-viewer.html?lib=${encodeURIComponent(libPath)}`);
        return;
      }
      if (!F.isViewerKind(kind)) throw new Error(`Niv cannot read “${file.name}”.`);
      noteSource({ name: file.name, size: file.size, lib: libPath });
      await renderBytes(new Uint8Array(await file.arrayBuffer()), kind, file.type, file.name);
    } catch (error) {
      showError(error);
    }
  }

  async function loadFromUrl() {
    if (libPath) return loadFromLibrary();
    if (!originalUrl) {
      setTitle("Niv Reader");
      statusElement.textContent = "No file open";
      emptyElement.hidden = false;
      setDocumentState("ready");
      return;
    }
    const name = F.fileName(originalUrl, "File");
    setTitle(name);
    noteSource({ name, url: originalUrl });
    nativeViewerButton.hidden = false;
    try {
      const { bytes, contentType } = await F.loadUrlBytes(originalUrl);
      const mime = contentType.split(";")[0].trim().toLowerCase();
      const requested = params.get("kind") || "";
      let kind = F.isViewerKind(requested) ? requested : F.detectFileKind(originalUrl, contentType);
      if (/html/.test(mime) && kind !== "docx" && kind !== "epub") {
        throw Object.assign(new Error("web page"), { code: "web-page" });
      }
      if (!F.isViewerKind(kind)) kind = /^text\//.test(mime) || !mime ? "text" : "";
      if (!kind) throw new Error(`Niv cannot read this type of file (${mime || "unknown type"}).`);
      await renderBytes(bytes, kind, contentType, name);
    } catch (error) {
      showError(error);
    }
  }

  document.getElementById("choose-file").addEventListener("click", () => fileInput.click());
  document.getElementById("error-choose-file").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    openPickedFile(fileInput.files?.[0]);
    fileInput.value = "";
  });

  allowLibraryButton.addEventListener("click", async () => {
    const answer = await globalThis.NivLibrary?.allow().catch(() => null);
    if (answer?.state === "ready") location.reload();
  });

  settingsButton.addEventListener("click", () => {
    extensionApi?.tabs?.create({ url: `chrome://extensions/?id=${extensionApi.runtime.id}` });
  });

  nativeViewerButton.addEventListener("click", () => {
    if (!originalUrl || !extensionApi?.runtime) return;
    extensionApi.runtime.sendMessage({
      type: "OPEN_NATIVE_FILE",
      url: originalUrl,
      bypass: F.shouldAutoOpen(currentKind)
    }).catch(() => {});
  });

  window.addEventListener("dragover", event => {
    if (![...(event.dataTransfer?.types || [])].includes("Files")) return;
    event.preventDefault();
    document.body.classList.add("file-drop-active");
  });
  window.addEventListener("dragleave", event => {
    if (!event.relatedTarget) document.body.classList.remove("file-drop-active");
  });
  window.addEventListener("drop", event => {
    document.body.classList.remove("file-drop-active");
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    event.preventDefault();
    openPickedFile(file);
  });

  loadFromUrl();
})();
