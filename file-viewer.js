// Niv's reader page for files opened in a tab (see file-formats.js). It renders
// the file as clean HTML inside #niv-pdf-document, which tts-player.js reads
// with sentence highlighting, exactly like the PDF viewer.
(() => {
  const F = globalThis.NivFileFormats;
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
  let currentKind = "";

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

  function renderBlocks(container, blocks) {
    let list = null;
    let quote = null;
    for (const block of blocks) {
      if (block.type !== "list-item") list = null;
      if (block.type !== "quote-text") quote = null;
      switch (block.type) {
        case "heading":
          container.appendChild(fillBlock(create(`h${Math.min(6, Math.max(1, block.level || 1))}`), block));
          break;
        case "paragraph":
          container.appendChild(fillBlock(create("p"), block));
          break;
        case "list-item":
          if (!list) container.appendChild(list = create("ul"));
          list.appendChild(fillBlock(create("li"), block));
          break;
        case "quote-text":
          if (!quote) container.appendChild(quote = create("blockquote"));
          quote.appendChild(fillBlock(create("p"), block));
          break;
        case "list": {
          const ordered = block.items[0]?.ordered && block.items.every(item => item.depth > 0 || item.ordered);
          const element = create(ordered ? "ol" : "ul");
          if (ordered && block.items[0].number > 1) element.start = block.items[0].number;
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
            element.appendChild(listItem);
          }
          container.appendChild(element);
          break;
        }
        case "quote": {
          const element = create("blockquote");
          renderBlocks(element, block.blocks);
          container.appendChild(element);
          break;
        }
        case "code": {
          const figure = create("figure", "code-block");
          figure.dataset.nivIgnore = "";
          figure.appendChild(create("figcaption", "", `${block.lang ? block.lang + " " : ""}code · not read aloud`));
          const pre = create("pre");
          pre.appendChild(create("code", "", block.text));
          figure.appendChild(pre);
          container.appendChild(figure);
          break;
        }
        case "hr":
          container.appendChild(create("hr"));
          break;
        case "table":
          renderTable(container, block.header, block.rows);
          break;
        case "lines":
          renderLines(container, block.lines);
          break;
        default:
          break;
      }
    }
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

  async function renderBytes(bytes, kind, contentType, name) {
    currentKind = kind;
    documentRoot.replaceChildren();
    errorElement.hidden = true;
    emptyElement.hidden = true;
    setTitle(name);
    statusElement.textContent = "Preparing text…";
    if (kind === "docx" || kind === "epub") {
      const book = kind === "docx" ? await F.readDocx(bytes) : await F.readEpub(bytes);
      if (book.title) setTitle(book.title);
      for (const section of book.sections) renderBlocks(newSheet(kind), section.blocks);
      if (!book.sections.some(section => section.blocks.length)) throw new Error("No readable text was found in this file.");
    } else {
      let text = F.decodeTextBytes(bytes, contentType);
      const truncated = text.length > MAX_TEXT_CHARS;
      if (truncated) text = text.slice(0, MAX_TEXT_CHARS);
      renderText(text, kind);
      if (truncated) addNotice(documentRoot.lastElementChild, "This file is very large; only the beginning is shown.");
    }
    statusElement.textContent = `${KIND_LABELS[kind] || "File"} · ${wordCount().toLocaleString()} words ready`;
    setDocumentState("ready");
  }

  function showError(error) {
    console.error("Niv file reader failed:", error);
    documentRoot.replaceChildren();
    statusElement.textContent = "Could not open this file";
    const fileAccess = error?.code === "file-access" || (error?.code === "file-read" && originalUrl.startsWith("file:"));
    settingsButton.hidden = !fileAccess;
    if (fileAccess) {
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
    nativeViewerButton.hidden = true;
    history.replaceState(null, "", location.pathname);
    setDocumentState("loading");
    try {
      await renderBytes(new Uint8Array(await file.arrayBuffer()), kind, file.type, file.name);
    } catch (error) {
      showError(error);
    }
  }

  async function loadFromUrl() {
    if (!originalUrl) {
      setTitle("Niv Reader");
      statusElement.textContent = "No file open";
      emptyElement.hidden = false;
      setDocumentState("ready");
      return;
    }
    const name = F.fileName(originalUrl, "File");
    setTitle(name);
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
