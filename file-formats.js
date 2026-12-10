// Niv file formats: pure helpers that turn files opened in a tab (text, Markdown,
// CSV/TSV, JSON, logs, source code, subtitles, .docx, .epub) into readable
// blocks. No DOM access, so the same code runs in the service worker, the
// viewer page and Node tests.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivFileFormats = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const CODE_EXTENSIONS = [
    "js", "mjs", "cjs", "jsx", "ts", "tsx", "py", "rb", "go", "rs", "java", "kt", "kts", "scala",
    "c", "h", "cc", "cpp", "cxx", "hpp", "cs", "swift", "m", "dart", "lua", "pl", "r",
    "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd", "sql", "css", "scss", "sass", "less",
    "yaml", "yml", "toml", "ini", "cfg", "conf", "env", "properties", "gradle", "xml", "vue",
    "svelte", "graphql", "gql", "proto", "diff", "patch", "jsonl", "ndjson", "tex"
  ];

  const EXTENSION_KINDS = Object.assign(Object.fromEntries(CODE_EXTENSIONS.map(ext => [ext, "code"])), {
    txt: "text", text: "text", asc: "text", nfo: "text",
    md: "markdown", markdown: "markdown", mdown: "markdown", mkd: "markdown", mkdn: "markdown",
    csv: "csv", tsv: "tsv", tab: "tsv",
    json: "json", geojson: "json", webmanifest: "json",
    log: "log",
    srt: "subtitles", vtt: "subtitles",
    docx: "docx", epub: "epub", pdf: "pdf"
  });

  const CONTENT_TYPE_KINDS = {
    "text/plain": "text",
    "text/markdown": "markdown",
    "text/x-markdown": "markdown",
    "text/csv": "csv",
    "application/csv": "csv",
    "text/tab-separated-values": "tsv",
    "application/json": "json",
    "text/json": "json",
    "application/x-subrip": "subtitles",
    "application/x-srt": "subtitles",
    "text/srt": "subtitles",
    "text/vtt": "subtitles",
    "text/javascript": "code",
    "application/javascript": "code",
    "text/x-python": "code",
    "text/x-c": "code",
    "text/css": "code",
    "application/x-sh": "code",
    "text/x-log": "log",
    "application/pdf": "pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/epub+zip": "epub"
  };

  // Kinds opened in Niv's viewer automatically. JSON and source code are only
  // opened on request (toolbar icon or link menu): developers often open them
  // to inspect, not to listen.
  const AUTO_OPEN_KINDS = new Set(["text", "markdown", "csv", "tsv", "log", "subtitles", "epub", "docx"]);
  // Books open in Niv even when the site sends them as a download: Chrome
  // cannot show them, and opening them is why someone has Niv. The file
  // still lands in Downloads.
  const BOOK_KINDS = new Set(["epub", "docx"]);
  const VIEWER_KINDS = new Set(["text", "markdown", "csv", "tsv", "json", "log", "code", "subtitles", "docx", "epub"]);
  const GENERIC_TYPES = new Set(["", "text/plain", "application/octet-stream", "binary/octet-stream"]);

  function fileExtension(url) {
    try {
      const parsed = new URL(url);
      const name = decodeURIComponent(parsed.pathname.split("/").pop() || "");
      const match = name.match(/\.([A-Za-z0-9]+)$/);
      return match ? match[1].toLowerCase() : "";
    } catch (error) {
      return "";
    }
  }

  function fileName(url, fallback = "") {
    try {
      const name = decodeURIComponent(new URL(url).pathname.split("/").pop() || "");
      return name || fallback;
    } catch (error) {
      return fallback;
    }
  }

  function mimeType(contentType) {
    return String(contentType || "").split(";")[0].trim().toLowerCase();
  }

  // Returns the Niv file kind for a URL and (optional) Content-Type, or "" when
  // the response is a normal web page or something Niv does not read.
  function detectFileKind(url, contentType = "") {
    const mime = mimeType(contentType);
    const extensionKind = EXTENSION_KINDS[fileExtension(url)] || "";
    if (GENERIC_TYPES.has(mime)) {
      if (extensionKind) return extensionKind;
      return mime === "text/plain" ? "text" : "";
    }
    if (CONTENT_TYPE_KINDS[mime]) return CONTENT_TYPE_KINDS[mime];
    if (/^text\/x-/.test(mime) && extensionKind) return extensionKind;
    return "";
  }

  function shouldAutoOpen(kind) {
    return AUTO_OPEN_KINDS.has(kind);
  }

  function isViewerKind(kind) {
    return VIEWER_KINDS.has(kind);
  }

  // Decision for chrome.webRequest.onHeadersReceived (main frame only).
  function shouldAutoOpenResponse({ url, method = "GET", statusCode = 200, contentType = "", contentDisposition = "" }) {
    if (!/^https?:/i.test(url || "")) return false;
    if (String(method).toUpperCase() !== "GET") return false;
    if (statusCode && statusCode !== 200) return false;
    const kind = detectFileKind(url, contentType);
    if (/^\s*attachment/i.test(contentDisposition || "") && !BOOK_KINDS.has(kind)) return false;
    return shouldAutoOpen(kind);
  }

  // Link context menu: files Niv can open from a link on any page.
  const LINK_EXTENSIONS = ["txt", "md", "markdown", "csv", "tsv", "json", "log", "srt", "vtt", "docx", "epub", "pdf"];

  function linkUrlPatterns() {
    // EPUB links often carry more after the extension (Gutenberg's
    // "1342.epub3.images", ".epub.noimages").
    return LINK_EXTENSIONS.flatMap(ext => ext === "epub"
      ? ["*://*/*.epub*", "file:///*.epub"]
      : [`*://*/*.${ext}`, `*://*/*.${ext}?*`, `file:///*.${ext}`]);
  }

  // ---------- Loading (viewer pages only) ----------

  function loadError(code, message) {
    return Object.assign(new Error(message), { code });
  }

  function readLocalFile(url) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("GET", url);
      request.responseType = "arraybuffer";
      request.onload = () => (request.status === 0 || request.status === 200) && request.response
        ? resolve(new Uint8Array(request.response))
        : reject(loadError("file-read", "Chrome could not read this local file."));
      request.onerror = () => reject(loadError("file-read", "Chrome could not read this local file."));
      request.send();
    });
  }

  // fetch() refuses file:// URLs, so local files are read with XHR. That only
  // works after the user turns on "Allow access to file URLs" for Niv.
  // onProgress(received, total) follows a web download; total is 0 when the
  // server does not say (and is only a guide for compressed answers).
  async function loadUrlBytes(url, { onProgress } = {}) {
    if (/^file:/i.test(url)) {
      const extensionApi = globalThis.chrome?.extension;
      if (extensionApi?.isAllowedFileSchemeAccess) {
        let allowed = true;
        try {
          allowed = await extensionApi.isAllowedFileSchemeAccess();
        } catch (error) {
        }
        if (allowed === false) throw loadError("file-access", "Niv is not allowed to open local files yet.");
      }
      return { bytes: await readLocalFile(url), contentType: "" };
    }
    const response = await fetch(url, { credentials: "include" });
    if (!response.ok) throw loadError("http", `The server answered with status ${response.status}.`);
    const contentType = response.headers.get("content-type") || "";
    if (!onProgress || !response.body?.getReader) return { bytes: new Uint8Array(await response.arrayBuffer()), contentType };
    const total = Number(response.headers.get("content-length")) || 0;
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      try { onProgress(received, total); } catch (error) {}
    }
    const bytes = new Uint8Array(received);
    let at = 0;
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
    return { bytes, contentType };
  }

  // ---------- Text decoding ----------

  function decodeTextBytes(bytes, contentType = "") {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (data[0] === 0xEF && data[1] === 0xBB && data[2] === 0xBF) return new TextDecoder("utf-8").decode(data.subarray(3));
    if (data[0] === 0xFF && data[1] === 0xFE) return new TextDecoder("utf-16le").decode(data.subarray(2));
    if (data[0] === 0xFE && data[1] === 0xFF) return new TextDecoder("utf-16be").decode(data.subarray(2));
    const charset = String(contentType || "").match(/charset\s*=\s*"?([\w.:-]+)/i)?.[1];
    if (charset) {
      try {
        return new TextDecoder(charset).decode(data);
      } catch (error) {
      }
    }
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(data);
    } catch (error) {
    }
    // Legacy 8-bit file. Hebrew files saved by older Windows tools use
    // windows-1255, where 0xE0-0xFA are the Hebrew letters. Hebrew words are
    // runs of those bytes; Latin accents (café) are single bytes among ASCII.
    const isHebrewByte = byte => byte >= 0xE0 && byte <= 0xFA;
    let high = 0;
    let hebrew = 0;
    for (let index = 0; index < data.length; index++) {
      if (data[index] < 0x80) continue;
      high++;
      if (isHebrewByte(data[index]) && (isHebrewByte(data[index - 1]) || isHebrewByte(data[index + 1]))) hebrew++;
    }
    return new TextDecoder(high && hebrew / high >= 0.6 ? "windows-1255" : "windows-1252").decode(data);
  }

  // ---------- Shared text helpers ----------

  const RTL_LETTER = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

  function textDirection(text) {
    const letters = String(text || "").match(/\p{L}/gu) || [];
    if (!letters.length) return "";
    const rtl = letters.filter(letter => RTL_LETTER.test(letter)).length;
    const ratio = rtl / letters.length;
    if (ratio >= 0.5) return "rtl";
    if (ratio >= 0.3 && RTL_LETTER.test(letters[0])) return "rtl";
    return "ltr";
  }

  function endsSentence(text) {
    return /[.!?…]["'”’»)\]]*\s*$/u.test(String(text || ""));
  }

  // Niv's speech chunker splits on . ! ? — a line, heading, list item or table
  // row without one would run into the next block, so viewers add a silent
  // pause mark after it.
  function pauseSuffix(text) {
    const value = String(text || "").trim();
    if (!value || endsSentence(value)) return "";
    return ".";
  }

  function normalizeNewlines(text) {
    return String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  }

  const NAMED_ENTITIES = {
    amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00A0", shy: "",
    mdash: "—", ndash: "–", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
    laquo: "«", raquo: "»", copy: "©", reg: "®", trade: "™", middot: "·", bull: "•",
    lrm: "\u200E", rlm: "\u200F", zwj: "\u200D", zwnj: "\u200C", times: "×", deg: "°"
  };

  function decodeEntities(text) {
    return String(text || "").replace(/&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, (match, name) => {
      if (name[0] === "#") {
        const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        try {
          return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : match;
        } catch (error) {
          return match;
        }
      }
      const value = NAMED_ENTITIES[name.toLowerCase()];
      return value === undefined ? match : value;
    });
  }

  function collapseSpaces(text) {
    return String(text || "").replace(/[ \t\f\v\u00A0]+/g, " ").trim();
  }

  // ---------- Plain text ----------

  function looksHardWrapped(lines) {
    if (lines.length < 2) return false;
    const body = lines.slice(0, -1);
    const longest = Math.max(...lines.map(line => line.length));
    if (longest < 40) return false;
    const wrapped = body.filter(line => line.length >= Math.max(35, longest * 0.6)).length;
    return wrapped / body.length >= 0.75;
  }

  // Paragraphs are split on blank lines. Hard-wrapped prose is re-flowed into
  // one paragraph; short lines (poems, lists, addresses) stay as lines.
  function plainTextToBlocks(text) {
    const blocks = [];
    for (const chunk of normalizeNewlines(text).split(/\n[ \t]*\n+/)) {
      const lines = chunk.split("\n").map(line => line.replace(/\s+$/, "")).filter(line => line.trim());
      if (!lines.length) continue;
      if (lines.length === 1 || looksHardWrapped(lines)) {
        const joined = lines.map(line => line.trim()).reduce((text, line) =>
          /\p{L}-$/u.test(text) && /^\p{Ll}/u.test(line) ? text.slice(0, -1) + line : text + " " + line);
        blocks.push({ type: "paragraph", text: joined });
      } else {
        blocks.push({ type: "lines", lines: lines.map(line => line.trim()) });
      }
    }
    return blocks;
  }

  function textToLines(text, { keepBlank = false } = {}) {
    const lines = normalizeNewlines(text).split("\n").map(line => line.replace(/\s+$/, ""));
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return keepBlank ? lines : lines.filter(line => line.trim());
  }

  // ---------- Markdown ----------

  function sameMarks(a, b) {
    return !a.note && !b.note && !!a.strong === !!b.strong && !!a.em === !!b.em && !!a.code === !!b.code &&
      !!a.del === !!b.del && (a.href || "") === (b.href || "") && (a.jump || "") === (b.jump || "");
  }

  function safeDecode(value) {
    try {
      return decodeURIComponent(value);
    } catch (error) {
      return value;
    }
  }

  // GitHub-style heading anchor: "## Hello, World" -> "#hello-world".
  function headingSlug(text) {
    return "#" + String(text || "").trim().toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
  }

  const INLINE = {
    escape: /\\([\\`*_{}\[\]()#+\-.!|~<>"'])/y,
    code: /(`+)([\s\S]*?[^`])\1(?!`)/y,
    image: /!\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/y,
    link: /\[((?:[^\[\]\\]|\\.|\[[^\]]*\])*)\]\(\s*<?([^)\s>]*)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/y,
    refLink: /\[((?:[^\[\]\\]|\\.)+)\](?:\[([^\]]*)\])?/y,
    autolink: /<((?:https?|mailto):[^>\s]+)>/iy,
    br: /<br\s*\/?>/iy,
    html: /<\/?[A-Za-z][\w-]*(?:\s[^<>]*)?\/?>/y,
    strong: /(\*\*|__)(?=\S)([\s\S]*?\S)\1/y,
    del: /~~(?=\S)([\s\S]*?\S)~~/y,
    em: /(\*|_)(?=[^\s*_])([\s\S]*?[^\s\\])\1(?!\1)/y,
    footnote: /\[\^([^\]\s]+)\]/y
  };

  function execAt(pattern, source, index) {
    pattern.lastIndex = index;
    return pattern.exec(source);
  }

  // notes (Markdown footnotes): { defs: {label: text}, order: Map(label -> number) }.
  function parseInline(text, references = {}, notes = null) {
    const segments = [];
    const push = (value, marks) => {
      if (!value) return;
      const last = segments[segments.length - 1];
      if (last && sameMarks(last, marks)) last.text += value;
      else segments.push(Object.assign({ text: value }, marks));
    };

    const walk = (source, marks) => {
      let buffer = "";
      const flush = () => {
        push(decodeEntities(buffer), marks);
        buffer = "";
      };
      let index = 0;
      while (index < source.length) {
        const char = source[index];
        let match;
        if (char === "\\" && (match = execAt(INLINE.escape, source, index))) {
          buffer += match[1];
        } else if (char === "`" && (match = execAt(INLINE.code, source, index))) {
          flush();
          push(match[2].replace(/^ (.*) $/s, "$1"), Object.assign({}, marks, { code: true }));
        } else if (char === "!" && (match = execAt(INLINE.image, source, index))) {
          // Images (often badges) are not read.
        } else if (char === "[" && notes && (match = execAt(INLINE.footnote, source, index)) &&
          Object.prototype.hasOwnProperty.call(notes.defs, match[1].toLowerCase())) {
          flush();
          const key = match[1].toLowerCase();
          if (!notes.order.has(key)) notes.order.set(key, notes.order.size + 1);
          segments.push({ text: "", note: `md:${key}`, label: String(notes.order.get(key)) });
        } else if (char === "[" && (match = execAt(INLINE.link, source, index))) {
          flush();
          const target = match[2].startsWith("#") ? { jump: "#" + safeDecode(match[2].slice(1)).toLowerCase() } : { href: match[2] };
          walk(match[1], Object.assign({}, marks, target));
        } else if (char === "[" && (match = execAt(INLINE.refLink, source, index)) &&
          references[(match[2] || match[1]).trim().toLowerCase()]) {
          flush();
          walk(match[1], Object.assign({}, marks, { href: references[(match[2] || match[1]).trim().toLowerCase()] }));
        } else if (char === "<" && (match = execAt(INLINE.autolink, source, index))) {
          flush();
          push(match[1], Object.assign({}, marks, { href: match[1] }));
        } else if (char === "<" && (match = execAt(INLINE.br, source, index))) {
          buffer += "\n";
        } else if (char === "<" && (match = execAt(INLINE.html, source, index))) {
          // Inline HTML tags are dropped; their text content stays.
        } else if ((char === "*" || char === "_") && (match = execAt(INLINE.strong, source, index)) &&
          (char === "*" || !/[\p{L}\p{N}]/u.test(source[index - 1] || ""))) {
          flush();
          walk(match[2], Object.assign({}, marks, { strong: true }));
        } else if (char === "~" && (match = execAt(INLINE.del, source, index))) {
          flush();
          walk(match[1], Object.assign({}, marks, { del: true }));
        } else if ((char === "*" || char === "_") && (match = execAt(INLINE.em, source, index)) &&
          (char === "*" || (!/[\p{L}\p{N}]/u.test(source[index - 1] || "") &&
            !/[\p{L}\p{N}]/u.test(source[index + match[0].length] || "")))) {
          flush();
          walk(match[2], Object.assign({}, marks, { em: true }));
        } else {
          match = null;
        }
        if (match) {
          index += match[0].length;
        } else {
          buffer += char;
          index++;
        }
      }
      flush();
    };

    walk(String(text || ""), {});
    return segments;
  }

  function inlineText(segments) {
    return (segments || []).map(segment => segment.text).join("");
  }

  function splitTableRow(line) {
    let row = line.trim();
    if (row.startsWith("|")) row = row.slice(1);
    if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
    return row.split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, "|"));
  }

  const TABLE_SEPARATOR = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
  const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;

  function parseMarkdown(source) {
    return parseMarkdownBook(source).blocks;
  }

  const FOOTNOTE_DEFINITION = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]?(.*)$/;

  // Markdown as a book: blocks plus footnotes. "[^label]" marks become note
  // segments numbered by first use; "[^label]: text" definitions (with
  // indented continuation lines) become the notes.
  function parseMarkdownBook(source) {
    const lines = normalizeNewlines(source).split("\n");
    const references = {};
    const defs = {};
    const kept = [];
    let start = 0;
    if (/^---\s*$/.test(lines[0] || "")) {
      const end = lines.findIndex((line, index) => index > 0 && index < 80 && /^(---|\.\.\.)\s*$/.test(line));
      if (end > 0 && lines.slice(1, end).some(line => /^[\w-]+\s*:/.test(line))) start = end + 1;
    }
    let inFence = "";
    for (let index = start; index < lines.length; index++) {
      const line = lines[index];
      const fence = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (fence && (!inFence || fence[1][0] === inFence[0] && fence[1].length >= inFence.length)) {
        inFence = inFence ? "" : fence[1];
      }
      const footnote = !inFence && line.match(FOOTNOTE_DEFINITION);
      if (footnote) {
        const text = [footnote[2]];
        while (index + 1 < lines.length) {
          const next = lines[index + 1];
          if (/^(\s{2,}|\t)\S/.test(next)) text.push(next.trim());
          else if (!next.trim() && /^(\s{2,}|\t)\S/.test(lines[index + 2] || "") && !FOOTNOTE_DEFINITION.test(lines[index + 2])) text.push("");
          else break;
          index++;
        }
        defs[footnote[1].toLowerCase()] = { label: footnote[1], text: text.join("\n").trim() };
        continue;
      }
      const definition = !inFence && line.match(/^ {0,3}\[([^\]]+)\]:\s*<?(\S+?)>?(?:\s+.*)?$/);
      if (definition) references[definition[1].trim().toLowerCase()] = definition[2];
      else kept.push(line);
    }
    const notesContext = Object.keys(defs).length ? { defs, order: new Map() } : null;
    const blocks = parseMarkdownLines(kept, references, notesContext, /\]\(#/.test(source));
    const notes = {};
    for (const [key, number] of notesContext?.order || []) {
      const text = defs[key].text.split(/\n\s*\n/).map(part => inlineText(parseInline(part.replace(/\n/g, " "), references)).trim()).filter(Boolean).join(" ¶ ");
      notes[`md:${key}`] = { label: String(number), text };
    }
    return { blocks, notes };
  }

  function parseMarkdownLines(lines, references, notes = null, anchors = false) {
    const blocks = [];
    let paragraph = [];
    const inline = text => parseInline(text, references, notes);
    const flushParagraph = () => {
      if (!paragraph.length) return;
      const text = paragraph.map((line, index) => {
        const hardBreak = index < paragraph.length - 1 && /( {2,}|\\)$/.test(line);
        return line.trim().replace(/\\$/, "") + (index < paragraph.length - 1 ? (hardBreak ? "\n" : " ") : "");
      }).join("");
      const segments = inline(text);
      if (inlineText(segments).trim()) blocks.push({ type: "paragraph", inline: segments });
      paragraph = [];
    };

    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      let match;
      if (!line.trim()) {
        flushParagraph();
        index++;
        continue;
      }
      if ((match = line.match(/^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/))) {
        flushParagraph();
        const fence = match[1];
        const code = [];
        index++;
        while (index < lines.length && !new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`).test(lines[index])) {
          code.push(lines[index]);
          index++;
        }
        index++;
        blocks.push({ type: "code", lang: match[2] || "", text: code.join("\n") });
        continue;
      }
      if (/^\s*<!--/.test(line)) {
        flushParagraph();
        while (index < lines.length && !lines[index].includes("-->")) index++;
        index++;
        continue;
      }
      if ((match = line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/))) {
        flushParagraph();
        const text = (match[2] || "").replace(/[ \t]+#+$/, "").replace(/^#+$/, "");
        const segments = inline(text);
        if (inlineText(segments).trim()) {
          const heading = { type: "heading", level: match[1].length, inline: segments };
          if (anchors) heading.ids = [headingSlug(inlineText(segments))];
          blocks.push(heading);
        }
        index++;
        continue;
      }
      if (paragraph.length && (match = line.match(/^ {0,3}(=+|-+)[ \t]*$/))) {
        const segments = inline(paragraph.map(item => item.trim()).join(" "));
        paragraph = [];
        blocks.push({ type: "heading", level: match[1][0] === "=" ? 1 : 2, inline: segments });
        index++;
        continue;
      }
      if (/^ {0,3}([-*_])([ \t]*\1){2,}[ \t]*$/.test(line)) {
        flushParagraph();
        blocks.push({ type: "hr" });
        index++;
        continue;
      }
      if (line.includes("|") && TABLE_SEPARATOR.test(lines[index + 1] || "") && (lines[index + 1] || "").includes("-")) {
        flushParagraph();
        const header = splitTableRow(line).map(cell => inline(cell));
        const rows = [];
        index += 2;
        while (index < lines.length && lines[index].trim() && lines[index].includes("|")) {
          rows.push(splitTableRow(lines[index]).map(cell => inline(cell)));
          index++;
        }
        blocks.push({ type: "table", header, rows });
        continue;
      }
      if (/^ {0,3}>/.test(line)) {
        flushParagraph();
        const quoted = [];
        while (index < lines.length && lines[index].trim() && (/^ {0,3}>/.test(lines[index]) || quoted.length)) {
          if (!/^ {0,3}>/.test(lines[index]) && (LIST_ITEM.test(lines[index]) || /^ {0,3}#/.test(lines[index]))) break;
          quoted.push(lines[index].replace(/^ {0,3}> ?/, ""));
          index++;
        }
        const inner = parseMarkdownLines(quoted, references, notes);
        if (inner.length) blocks.push({ type: "quote", blocks: inner });
        continue;
      }
      if ((match = line.match(LIST_ITEM)) && !(paragraph.length && /^\d/.test(match[2]) && match[2] !== "1." && match[2] !== "1)")) {
        flushParagraph();
        const items = [];
        const baseIndent = match[1].replace(/\t/g, "    ").length;
        while (index < lines.length) {
          const current = lines[index];
          const item = current.match(LIST_ITEM);
          if (!current.trim()) {
            let next = index + 1;
            while (next < lines.length && !lines[next].trim()) next++;
            if (next < lines.length && (LIST_ITEM.test(lines[next]) || /^\s{2,}\S/.test(lines[next]))) {
              index = next;
              continue;
            }
            break;
          }
          if (item) {
            const indent = item[1].replace(/\t/g, "    ").length;
            if (indent < baseIndent && items.length) break;
            let text = item[3];
            let checked = null;
            const task = text.match(/^\[([ xX])\]\s+(.*)$/);
            if (task) {
              checked = task[1] !== " ";
              text = task[2];
            }
            items.push({
              depth: Math.max(0, Math.floor((indent - baseIndent) / 2)),
              ordered: /\d/.test(item[2]),
              number: /\d/.test(item[2]) ? parseInt(item[2], 10) : null,
              checked,
              raw: [text]
            });
          } else if (/^ {0,3}(#{1,6}\s|>|`{3,}|~{3,})/.test(current) && !/^\s{2,}/.test(current)) {
            break;
          } else if (items.length) {
            items[items.length - 1].raw.push(current.trim());
          }
          index++;
        }
        blocks.push({
          type: "list",
          items: items.map(item => ({
            depth: item.depth,
            ordered: item.ordered,
            number: item.number,
            checked: item.checked,
            inline: inline(item.raw.join(" "))
          }))
        });
        continue;
      }
      if (!paragraph.length && /^( {4}|\t)/.test(line)) {
        const code = [];
        while (index < lines.length && (/^( {4}|\t)/.test(lines[index]) || !lines[index].trim())) {
          code.push(lines[index].replace(/^( {4}|\t)/, ""));
          index++;
        }
        while (code.length && !code[code.length - 1].trim()) code.pop();
        blocks.push({ type: "code", lang: "", text: code.join("\n") });
        continue;
      }
      paragraph.push(line);
      index++;
    }
    flushParagraph();
    return blocks;
  }

  // The text Niv will read for a block list (code blocks are shown, not read).
  function blocksToText(blocks) {
    const parts = [];
    for (const block of blocks || []) {
      if (block.type === "heading" || block.type === "paragraph") parts.push(block.inline ? inlineText(block.inline) : block.text);
      else if (block.type === "list") block.items.forEach(item => parts.push(item.inline ? inlineText(item.inline) : item.text));
      else if (block.type === "list-item" || block.type === "quote-text") parts.push(block.text);
      else if (block.type === "quote") parts.push(blocksToText(block.blocks));
      else if (block.type === "table") {
        // Markdown cells are inline segments; .docx cells are plain strings.
        const cellText = cell => Array.isArray(cell) ? inlineText(cell) : String(cell ?? "");
        if (block.header?.length) parts.push(delimitedRowText(block.header.map(cellText)));
        block.rows.forEach(row => parts.push(delimitedRowText(row.map(cellText))));
      } else if (block.type === "lines") parts.push(block.lines.join("\n"));
    }
    return parts.map(part => String(part).trim()).filter(Boolean).join("\n");
  }

  // ---------- CSV / TSV ----------

  function detectDelimiter(text) {
    const sample = normalizeNewlines(text).split("\n").filter(line => line.trim()).slice(0, 25);
    const candidates = [",", ";", "\t", "|"];
    let best = ",";
    let bestScore = -1;
    for (const delimiter of candidates) {
      const counts = sample.map(line => line.replace(/"[^"]*"/g, "").split(delimiter).length - 1);
      const frequency = new Map();
      counts.filter(count => count > 0).forEach(count => frequency.set(count, (frequency.get(count) || 0) + 1));
      let modeCount = 0;
      let modeHits = 0;
      for (const [count, hits] of frequency) {
        if (hits > modeHits || (hits === modeHits && count > modeCount)) {
          modeCount = count;
          modeHits = hits;
        }
      }
      const score = modeHits * 1000 + modeCount;
      if (modeHits && score > bestScore) {
        best = delimiter;
        bestScore = score;
      }
    }
    return best;
  }

  function parseDelimited(text, delimiter = ",") {
    const source = String(text || "").replace(/^\uFEFF/, "");
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    for (let index = 0; index < source.length; index++) {
      const char = source[index];
      if (inQuotes) {
        if (char === "\"") {
          if (source[index + 1] === "\"") {
            field += "\"";
            index++;
          } else {
            inQuotes = false;
          }
        } else {
          field += char;
        }
      } else if (char === "\"" && !field.trim()) {
        field = "";
        inQuotes = true;
      } else if (char === delimiter) {
        row.push(field);
        field = "";
      } else if (char === "\n" || char === "\r") {
        if (char === "\r" && source[index + 1] === "\n") index++;
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
      } else {
        field += char;
      }
    }
    if (field !== "" || row.length) {
      row.push(field);
      rows.push(row);
    }
    return rows.filter(cells => cells.some(cell => cell.trim()));
  }

  // Per-cell spoken suffix so each row is read as one sentence:
  // "Alice, 30, Haifa." Empty cells are skipped.
  function delimitedCellSuffixes(row) {
    const filled = row.map(cell => String(cell || "").trim() !== "");
    const last = filled.lastIndexOf(true);
    return row.map((cell, index) => {
      if (!filled[index]) return "";
      if (index === last) return pauseSuffix(cell);
      return /[,;:]\s*$/.test(String(cell).trim()) ? " " : ", ";
    });
  }

  function delimitedRowText(row) {
    const suffixes = delimitedCellSuffixes(row);
    return row.map((cell, index) => String(cell || "").trim() ? String(cell).trim() + suffixes[index] : "")
      .join("").replace(/\s+/g, " ").trim();
  }

  // ---------- JSON ----------

  function formatScalar(value) {
    if (value === null) return "null";
    if (typeof value === "string") return value;
    return String(value);
  }

  function jsonToOutline(value, maxLines = 20000) {
    const lines = [];
    const add = (depth, key, text) => {
      if (lines.length < maxLines) lines.push({ depth, key: key ?? "", value: text });
    };
    const visit = (item, depth, key) => {
      if (lines.length >= maxLines) return;
      const childDepth = key === undefined ? depth : depth + 1;
      if (item === null || typeof item !== "object") {
        add(depth, key, formatScalar(item));
      } else if (Array.isArray(item)) {
        if (!item.length) return add(depth, key, "empty list");
        const scalars = item.every(entry => entry === null || typeof entry !== "object");
        if (scalars && item.map(formatScalar).join(", ").length <= 160) {
          return add(depth, key, item.map(formatScalar).join(", "));
        }
        if (key !== undefined) add(depth, key, "");
        item.forEach((entry, index) => visit(entry, childDepth, `#${index + 1}`));
      } else {
        const keys = Object.keys(item);
        if (!keys.length) return add(depth, key, "empty");
        if (key !== undefined) add(depth, key, "");
        keys.forEach(name => visit(item[name], childDepth, name));
      }
    };
    visit(value, 0, undefined);
    return lines;
  }

  function outlineLineText(line) {
    if (!line.key) return line.value;
    return line.value === "" ? `${line.key}:` : `${line.key}: ${line.value}`;
  }

  // ---------- Subtitles (.srt / .vtt) ----------

  const CUE_TIMING = /^\s*((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)/;

  function parseTimestamp(value) {
    const parts = String(value).replace(",", ".").split(":").map(Number);
    return parts.reduce((total, part) => total * 60 + part, 0);
  }

  function formatTimestamp(seconds) {
    const whole = Math.max(0, Math.floor(seconds));
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = whole % 60;
    const pad = number => String(number).padStart(2, "0");
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  // Keep only what is spoken: drop styling tags, speaker tags, sound cues like
  // [Music] or (APPLAUSE), music notes and dialogue dashes.
  function cleanCueLine(line) {
    let text = String(line || "")
      .replace(/\{\\[^}]*\}/g, "")
      .replace(/<[^>]*>/g, "");
    // Whole-line sound descriptions "(laughs)" and sung lyrics "♪ ... " are not speech.
    if (/^\s*[-–—]?\s*(\([^)]*\)\s*$|[♪♫#])/.test(text)) return "";
    text = decodeEntities(text)
      .replace(/[\u200E\u200F\u202A-\u202E]/g, "")
      .replace(/\[[^\]]*\]/g, "")
      .replace(/\((?=[^)]*\p{Lu})[^)\p{Ll}]*\)/gu, "")
      .replace(/[♪♫#][^♪♫#]*[♪♫#]/g, "")
      .replace(/[♪♫]+/g, "")
      .replace(/^\s*[-–—]\s*/, "")
      .replace(/^\s*[\p{Lu}][\p{Lu}\s.'-]{1,30}:\s+/u, "");
    return collapseSpaces(text);
  }

  function parseSubtitles(text) {
    const cues = [];
    let previousLines = [];
    for (const block of normalizeNewlines(text).split(/\n[ \t]*\n+/)) {
      const lines = block.split("\n");
      const timingIndex = lines.findIndex(line => CUE_TIMING.test(line));
      if (timingIndex < 0) continue;
      const timing = lines[timingIndex].match(CUE_TIMING);
      const cueLines = lines.slice(timingIndex + 1).map(cleanCueLine).filter(Boolean);
      // Auto-generated captions roll: each cue repeats the previous line.
      const fresh = cueLines.filter(line => !previousLines.includes(line));
      previousLines = cueLines;
      const cueText = collapseSpaces(fresh.join(" "));
      if (!cueText) continue;
      cues.push({ start: parseTimestamp(timing[1]), end: parseTimestamp(timing[2]), text: cueText });
    }
    return cues;
  }

  // Merge short cues into readable paragraphs at sentence ends or pauses.
  function groupCues(cues, { maxChars = 420, gapSeconds = 2.5 } = {}) {
    const groups = [];
    let current = null;
    for (const cue of cues) {
      const gap = current ? cue.start - current.end : 0;
      const shouldBreak = !current || gap > gapSeconds || current.text.length >= maxChars ||
        (endsSentence(current.text) && current.text.length >= 160);
      if (shouldBreak) {
        current = { start: cue.start, end: cue.end, text: cue.text };
        groups.push(current);
      } else {
        current.text += " " + cue.text;
        current.end = cue.end;
      }
    }
    return groups;
  }

  // ---------- ZIP (for .docx / .epub), using the browser's own inflater ----------

  async function inflateRawNative(data) {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function readZip(input, inflateRaw = inflateRawNative) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = -1;
    for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 22 - 0xFFFF); index--) {
      if (view.getUint32(index, true) === 0x06054B50) {
        end = index;
        break;
      }
    }
    if (end < 0) throw new Error("This file is not a valid .docx or .epub package.");
    const count = view.getUint16(end + 10, true);
    let offset = view.getUint32(end + 16, true);
    const entries = new Map();
    const utf8 = new TextDecoder("utf-8");
    for (let entry = 0; entry < count; entry++) {
      if (view.getUint32(offset, true) !== 0x02014B50) throw new Error("The package directory is damaged.");
      const nameLength = view.getUint16(offset + 28, true);
      const name = utf8.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
      entries.set(name, {
        method: view.getUint16(offset + 10, true),
        compressedSize: view.getUint32(offset + 20, true),
        localOffset: view.getUint32(offset + 42, true)
      });
      offset += 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    }
    const find = name => entries.get(name) ||
      [...entries].find(([key]) => key.toLowerCase() === String(name).toLowerCase())?.[1];
    return {
      names: [...entries.keys()],
      has: name => !!find(name),
      async bytes(name) {
        const entry = find(name);
        if (!entry) throw new Error(`Missing ${name} in package.`);
        const local = entry.localOffset;
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        const data = bytes.subarray(start, start + entry.compressedSize);
        if (entry.method === 0) return data;
        if (entry.method === 8) return inflateRaw(data);
        throw new Error("Unsupported compression in package.");
      },
      async text(name) {
        return decodeTextBytes(await this.bytes(name));
      }
    };
  }

  function xmlAttribute(tag, name) {
    const match = String(tag || "").match(new RegExp(`(?:^|\\s)${name.replace(/[:.]/g, "\\$&")}\\s*=\\s*("([^"]*)"|'([^']*)')`));
    return match ? decodeEntities(match[2] ?? match[3]) : "";
  }

  const TAG_OR_TEXT = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<(\/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;

  // ---------- Word (.docx) ----------

  // styles.xml: styleId -> { name, basedOn, outline }. Word stores the real
  // style name ("heading 1") even when the id is localized ("1", "Kop1").
  function docxStyles(xml) {
    const styles = {};
    for (const match of String(xml || "").matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
      const id = xmlAttribute(match[1], "w:styleId");
      if (!id) continue;
      const outline = xmlAttribute(match[2].match(/<w:outlineLvl\b[^>]*>/)?.[0], "w:val");
      styles[id] = {
        name: xmlAttribute(match[2].match(/<w:name\b[^>]*>/)?.[0], "w:val").toLowerCase(),
        basedOn: xmlAttribute(match[2].match(/<w:basedOn\b[^>]*>/)?.[0], "w:val"),
        outline: outline === "" ? null : Number(outline)
      };
    }
    return styles;
  }

  // What a paragraph style means for reading: a heading level, the title,
  // a contents line, the contents heading or a list.
  function docxStyleRole(styles, id) {
    let current = id;
    for (let depth = 0; current && depth < 8; depth++) {
      const style = styles[current];
      const name = style?.name || String(current).toLowerCase();
      let match;
      if ((match = name.match(/^(?:heading|כותרת)\s*(\d)$/))) return { heading: Math.min(6, Number(match[1]) || 1) };
      if (name === "title") return { title: true };
      if (name === "subtitle") return { subtitle: true };
      if (name === "toc heading") return { tocHeading: true };
      if ((match = name.match(/^toc\s*(\d)$/))) return { toc: Number(match[1]) || 1 };
      if (/^list/.test(name)) return { list: true };
      if (style?.outline !== null && style?.outline !== undefined && style.outline < 9) return { heading: Math.min(6, style.outline + 1) };
      current = style?.basedOn;
    }
    return {};
  }

  // relationships: rId -> target (for external hyperlinks).
  function docxRelations(xml) {
    const relations = {};
    for (const tag of String(xml || "").match(/<Relationship\b[^>]*>/g) || []) {
      relations[xmlAttribute(tag, "Id")] = xmlAttribute(tag, "Target");
    }
    return relations;
  }

  // Inline segments of one paragraph -> { text, inline? }. Only links and
  // note markers need inline segments; plain paragraphs keep just text.
  function segmentsToBlock(segments, { keepTabs = false } = {}) {
    const cleaned = [];
    for (const segment of segments) {
      if (segment.note) {
        cleaned.push(segment);
        continue;
      }
      const text = keepTabs ? segment.text : segment.text.replace(/[ \t\f\v ]+/g, " ");
      const last = cleaned[cleaned.length - 1];
      if (last && !last.note && sameMarks(last, segment)) last.text += text;
      else cleaned.push(Object.assign({}, segment, { text }));
    }
    while (cleaned.length && !cleaned[0].note && !cleaned[0].text.trim()) cleaned.shift();
    while (cleaned.length && !cleaned[cleaned.length - 1].note && !cleaned[cleaned.length - 1].text.trim()) cleaned.pop();
    if (cleaned.length && !cleaned[0].note) cleaned[0].text = cleaned[0].text.replace(/^\s+/, "");
    const lastSegment = cleaned[cleaned.length - 1];
    if (lastSegment && !lastSegment.note) lastSegment.text = lastSegment.text.replace(/\s+$/, "");
    const text = keepTabs ? cleaned.map(segment => segment.text).join("") : collapseSpaces(cleaned.map(segment => segment.text).join(""));
    const plain = cleaned.every(segment => !segment.note && !segment.href && !segment.jump);
    return plain ? { text } : { text, inline: cleaned.filter(segment => segment.note || segment.text) };
  }

  const ROMAN = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  function romanNumeral(value) {
    let rest = value;
    let out = "";
    for (const [amount, letters] of ROMAN) while (rest >= amount) { out += letters; rest -= amount; }
    return out;
  }

  // Word XML (document, footnotes or endnotes) -> blocks, by scanning tags
  // (no DOM needed). context: { styles, relations, notes, noteText, counters }.
  function docxXmlToBlocks(xml, context = {}) {
    const styles = context.styles || {};
    const relations = context.relations || {};
    const blocks = [];
    const stack = [];
    const tables = [];
    const links = [];
    const fields = [];
    let pendingIds = [];
    let inText = false;
    let inInstruction = false;
    let fallbackDepth = 0;
    const output = block => {
      const table = tables[tables.length - 1];
      if (table?.cell) table.cell.push(block);
      else blocks.push(block);
    };
    const currentLink = () => {
      const field = [...fields].reverse().find(item => item.link && item.phase === "result");
      return links[links.length - 1] || field?.link || null;
    };
    const addText = (paragraph, value) => {
      const link = currentLink();
      const segment = link ? Object.assign({ text: value }, link) : { text: value };
      const last = paragraph.segments[paragraph.segments.length - 1];
      if (last && !last.note && sameMarks(last, segment)) last.text += value;
      else paragraph.segments.push(segment);
    };
    const addNote = (paragraph, kind, id) => {
      if (!context.noteText) return;
      const key = `${kind}${id}`;
      const text = context.noteText[key];
      if (text === undefined) return;
      const notes = context.notes;
      if (!notes[key]) {
        const counters = context.counters;
        counters[kind] = (counters[kind] || 0) + 1;
        notes[key] = { label: kind === "en" ? romanNumeral(counters[kind]) : String(counters[kind]), text };
      }
      paragraph.segments.push({ text: "", note: key, label: notes[key].label });
    };
    const finishParagraph = paragraph => {
      const role = docxStyleRole(styles, paragraph.style);
      const ids = paragraph.ids.length ? paragraph.ids : [];
      if (role.toc) {
        const { text } = segmentsToBlock(paragraph.segments, { keepTabs: true });
        const parts = text.split("\t");
        if (parts.length > 1 && /^\s*([\divxlcdm]+|\p{N}+)\s*$/iu.test(parts[parts.length - 1])) parts.pop();
        const title = collapseSpaces(parts.join(" "));
        if (!title) return;
        const target = paragraph.segments.find(segment => segment.jump)?.jump || paragraph.pageRef || "";
        output({ type: "toc-line", level: role.toc - 1, title, target });
        return;
      }
      const block = segmentsToBlock(paragraph.segments);
      if (!block.text && !block.inline) {
        pendingIds.push(...ids);
        return;
      }
      const outline = paragraph.outline !== null && paragraph.outline < 9 ? paragraph.outline + 1 : 0;
      let result;
      if (role.heading || outline) result = Object.assign({ type: "heading", level: role.heading || Math.min(6, outline) }, block);
      else if (role.title) result = Object.assign({ type: "heading", level: 1 }, block);
      else if (role.tocHeading) result = Object.assign({ type: "paragraph", role: "contents-title" }, block);
      else if (paragraph.list || role.list) result = Object.assign({ type: "list-item" }, block);
      else result = Object.assign({ type: "paragraph" }, block);
      if (result.type === "paragraph" && paragraph.chars) {
        const size = Number(Object.entries(paragraph.sizes).sort((a, b) => b[1] - a[1])[0][0]);
        result.look = { bold: paragraph.boldChars >= paragraph.chars * 0.9, size, chars: paragraph.chars };
      }
      if (paragraph.bidi) result.dir = "rtl";
      const allIds = pendingIds.concat(ids);
      pendingIds = [];
      if (allIds.length) result.ids = allIds;
      output(result);
    };
    const finishTable = table => {
      const columns = Math.max(0, ...table.rows.map(row => row.cells.length));
      const target = tables[tables.length - 1];
      const emit = block => (target?.cell ? target.cell.push(block) : blocks.push(block));
      const flat = table.rows.flatMap(row => row.cells.flat());
      if (columns < 2 || target) {
        flat.forEach(emit);
        return;
      }
      const cellText = cell => cell.map(block => block.text || block.title || "").filter(Boolean).join("\n");
      const rows = table.rows.map(row => row.cells.map(cellText));
      if (!rows.some(row => row.some(Boolean))) return;
      const headerRows = table.rows[0]?.header ? 1 : 0;
      emit({ type: "table", header: headerRows ? rows[0] : [], rows: rows.slice(headerRows) });
    };

    TAG_OR_TEXT.lastIndex = 0;
    let match;
    while ((match = TAG_OR_TEXT.exec(String(xml || "")))) {
      const [, , closing, name, attrs, selfClosing, text] = match;
      const current = stack[stack.length - 1];
      if (text !== undefined) {
        if (fallbackDepth || !current) continue;
        if (inText) {
          const value = decodeEntities(text);
          addText(current, value);
          // How the text looks, for files that format headings by hand.
          const count = value.replace(/\s+/g, "").length;
          current.chars += count;
          if (current.run?.bold) current.boldChars += count;
          const size = current.run?.size || 0;
          current.sizes[size] = (current.sizes[size] || 0) + count;
        }
        else if (inInstruction && fields.length) fields[fields.length - 1].instruction += decodeEntities(text);
        continue;
      }
      if (!name) continue;
      if (name === "mc:Fallback") {
        if (selfClosing) continue;
        fallbackDepth += closing ? -1 : 1;
        continue;
      }
      if (fallbackDepth) continue;
      if (name === "w:p") {
        if (selfClosing) continue;
        if (!closing) stack.push({ segments: [], style: "", bidi: false, list: false, outline: null, ids: [], pageRef: "", run: null, chars: 0, boldChars: 0, sizes: {} });
        else if (stack.length) finishParagraph(stack.pop());
        continue;
      }
      if (name === "w:tbl") {
        if (selfClosing) continue;
        if (!closing) tables.push({ rows: [], row: null, cell: null });
        else if (tables.length) finishTable(tables.pop());
        continue;
      }
      if (name === "w:tr" && tables.length && !selfClosing) {
        const table = tables[tables.length - 1];
        if (!closing) table.row = { cells: [], header: false };
        else if (table.row) {
          table.rows.push(table.row);
          table.row = null;
        }
        continue;
      }
      if (name === "w:tblHeader" && tables.length && tables[tables.length - 1].row && !closing) {
        tables[tables.length - 1].row.header = !/^(0|false|off)$/i.test(xmlAttribute(attrs, "w:val"));
        continue;
      }
      if (name === "w:tc" && tables.length && !selfClosing) {
        const table = tables[tables.length - 1];
        if (!closing) table.cell = [];
        else if (table.cell) {
          (table.row || (table.row = { cells: [], header: false })).cells.push(table.cell);
          table.cell = null;
        }
        continue;
      }
      if (name === "w:hyperlink") {
        if (selfClosing) continue;
        if (closing) {
          links.pop();
          continue;
        }
        const anchor = xmlAttribute(attrs, "w:anchor");
        const target = relations[xmlAttribute(attrs, "r:id")];
        links.push(anchor ? { jump: `#${anchor}` } : target && /^(https?:|mailto:)/i.test(target) ? { href: target } : null);
        continue;
      }
      if (name === "w:bookmarkStart" && !closing) {
        const bookmark = xmlAttribute(attrs, "w:name");
        if (bookmark && bookmark !== "_GoBack") (current ? current.ids : pendingIds).push(`#${bookmark}`);
        continue;
      }
      if (name === "w:fldChar" && !closing) {
        const type = xmlAttribute(attrs, "w:fldCharType");
        if (type === "begin") fields.push({ instruction: "", phase: "instruction", link: null });
        else if (type === "separate" && fields.length) {
          const field = fields[fields.length - 1];
          field.phase = "result";
          const hyperlink = field.instruction.match(/HYPERLINK\s+(\\l\s+)?"([^"]+)"/);
          if (hyperlink) field.link = hyperlink[1] ? { jump: `#${hyperlink[2]}` } : /^(https?:|mailto:)/i.test(hyperlink[2]) ? { href: hyperlink[2] } : null;
          const pageRef = field.instruction.match(/PAGEREF\s+(\S+)/);
          if (pageRef && current && !current.pageRef) current.pageRef = `#${pageRef[1]}`;
        } else if (type === "end") fields.pop();
        continue;
      }
      if (name === "w:instrText") {
        inInstruction = !closing && !selfClosing;
        continue;
      }
      if (!current) continue;
      if (name === "w:t") inText = !closing && !selfClosing;
      else if (name === "w:r") current.run = closing || selfClosing ? null : { bold: false, size: 0 };
      else if (closing) continue;
      else if ((name === "w:b" || name === "w:bCs") && current.run) current.run.bold = current.run.bold || !/^(0|false|off)$/i.test(xmlAttribute(attrs, "w:val"));
      else if ((name === "w:sz" || name === "w:szCs") && current.run) current.run.size = Math.max(current.run.size, Number(xmlAttribute(attrs, "w:val")) || 0);
      else if (name === "w:pStyle") current.style = xmlAttribute(attrs, "w:val");
      else if (name === "w:outlineLvl") current.outline = Number(xmlAttribute(attrs, "w:val"));
      else if (name === "w:bidi") current.bidi = !/^(0|false|off)$/i.test(xmlAttribute(attrs, "w:val"));
      else if (name === "w:numPr") current.list = true;
      else if (name === "w:tab") addText(current, "\t");
      else if (name === "w:br" || name === "w:cr") addText(current, " ");
      else if (name === "w:noBreakHyphen") addText(current, "-");
      else if (name === "w:footnoteReference") addNote(current, "fn", xmlAttribute(attrs, "w:id"));
      else if (name === "w:endnoteReference") addNote(current, "en", xmlAttribute(attrs, "w:id"));
    }
    return groupTocLines(blocks);
  }

  // Consecutive contents lines become one contents block.
  function groupTocLines(blocks) {
    const out = [];
    for (const block of blocks) {
      if (block.type !== "toc-line") {
        out.push(block);
        continue;
      }
      const last = out[out.length - 1];
      const entry = { title: block.title, level: block.level, target: block.target };
      if (last?.type === "toc") last.entries.push(entry);
      else out.push({ type: "toc", entries: [entry] });
    }
    return out;
  }

  // footnotes.xml / endnotes.xml -> { "fn2": "text", ... } (separators skipped).
  function docxNoteTexts(xml, kind, context) {
    const texts = {};
    const tag = kind === "fn" ? "w:footnote" : "w:endnote";
    const pattern = new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}>`, "g");
    for (const match of String(xml || "").matchAll(pattern)) {
      if (/separator|continuation/i.test(xmlAttribute(match[1], "w:type"))) continue;
      const blocks = docxXmlToBlocks(match[2], { styles: context.styles, relations: {} });
      const text = blocks.map(block => block.text || "").filter(Boolean).join(" ¶ ");
      if (text) texts[`${kind}${xmlAttribute(match[1], "w:id")}`] = text;
    }
    return texts;
  }

  const HTML_BLOCK_TAGS = new Set([
    "p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "td", "th", "dt", "dd",
    "figcaption", "section", "article", "aside", "header", "footer", "table", "tr", "ul", "ol", "dl",
    "hr", "body", "nav", "figure", "address", "caption"
  ]);
  const HTML_SKIP_TAGS = new Set(["head", "script", "style", "title", "svg", "math", "template", "rt", "rp"]);
  const HTML_VOID_TAGS = new Set(["br", "img", "hr", "meta", "link", "input", "col", "area", "base", "wbr", "source", "image"]);
  const NOTE_MARKER = /^[\[(]?\s*(\d{1,4}|[*†‡§¶]{1,3}|[a-z]|[ivxlc]{1,6})\s*[\])]?\.?$/i;

  function splitHref(base, href) {
    const value = String(href || "").trim();
    if (!value || /^(javascript|data):/i.test(value)) return null;
    if (/^(https?:|mailto:)/i.test(value)) return { href: value };
    if (/^[a-z][\w+.-]*:/i.test(value)) return null;
    const hash = value.indexOf("#");
    const file = hash >= 0 ? value.slice(0, hash) : value;
    const fragment = hash >= 0 ? safeDecode(value.slice(hash + 1)) : "";
    const path = file ? resolveZipPath(base, file) : base;
    return { jump: fragment ? `${path}#${fragment}` : path };
  }

  // XHTML (an EPUB chapter) -> { blocks, ranges }, by scanning tags (no DOM
  // needed). Links inside the book become jumps ("path#id"); note links
  // become note markers; ids become anchors on blocks, and ranges gives the
  // blocks each id covers (for a note's text). Footnotes set inline in an
  // <aside> are marked note: true.
  function htmlToBook(html, path = "") {
    const blocks = [];
    const ranges = {};
    const open = [];
    const frames = [];
    let skipDepth = 0;
    let segments = [];
    let link = null;
    let kind = "";
    let pendingIds = [];
    let noteDepth = 0;
    const hasText = () => segments.some(segment => segment.note || segment.text.trim()) || !!link?.text.trim();
    const addText = value => {
      if (link) {
        link.text += value;
        return;
      }
      const last = segments[segments.length - 1];
      if (last && !last.note && !last.href && !last.jump) last.text += value;
      else segments.push({ text: value });
    };
    const flushLink = () => {
      if (!link || !link.text) return;
      segments.push(Object.assign({ text: link.text }, link.target));
      link.text = "";
    };
    const flush = () => {
      flushLink();
      const pre = kind === "pre";
      const source = segments;
      segments = [];
      let block;
      if (pre) {
        const value = source.map(segment => segment.text).join("").replace(/^\n+|\s+$/g, "");
        if (!value.trim()) return;
        block = { type: "lines", lines: value.split("\n").map(line => line.trim()).filter(Boolean) };
      } else {
        const content = segmentsToBlock(source.map(segment => segment.note ? segment : Object.assign({}, segment, { text: segment.text.replace(/\s+/g, " ") })));
        if (!content.text.trim() && !content.inline) return;
        const heading = kind.match(/^h([1-6])$/);
        const type = heading ? "heading" : kind === "li" ? "list-item" : open.includes("blockquote") ? "quote-text" : "paragraph";
        block = Object.assign(heading ? { type, level: Number(heading[1]) } : { type }, content);
      }
      if (pendingIds.length) {
        block.ids = pendingIds;
        pendingIds = [];
      }
      if (noteDepth) block.note = true;
      blocks.push(block);
    };
    TAG_OR_TEXT.lastIndex = 0;
    let match;
    while ((match = TAG_OR_TEXT.exec(String(html || "")))) {
      const [, cdata, closing, rawName, attrs, selfClosing, text] = match;
      if (text !== undefined || cdata !== undefined) {
        if (!skipDepth) addText(decodeEntities(text ?? cdata));
        continue;
      }
      if (!rawName) continue;
      const name = rawName.toLowerCase().replace(/^.*:/, "");
      if (HTML_SKIP_TAGS.has(name)) {
        if (!selfClosing) skipDepth += closing ? -1 : 1;
        skipDepth = Math.max(0, skipDepth);
        continue;
      }
      if (skipDepth) continue;
      if (name === "br") {
        addText(kind === "pre" ? "\n" : " ");
        continue;
      }
      const block = HTML_BLOCK_TAGS.has(name);
      if (closing) {
        const at = frames.map(frame => frame.name).lastIndexOf(name);
        if (at < 0) continue;
        if (block) flush();
        for (const frame of frames.splice(at)) {
          if (frame.id && ranges[frame.id] && block) ranges[frame.id].end = blocks.length;
          if (frame.note) noteDepth--;
          if (frame.link && link === frame.link) {
            const marker = link.text.trim();
            const explicit = link.explicit;
            const looksLikeNote = NOTE_MARKER.test(marker) && !link.startsBlock &&
              (link.inSup || link.hasSup || /note|fn|ref/i.test(link.hint));
            if (link.target.jump && (explicit || looksLikeNote) && marker.length <= 8) {
              segments.push({ text: "", note: link.target.jump, label: marker.replace(/^[\[(]\s*|\s*[\])]?\.?$/g, "") || "*" });
              link = null;
            } else {
              flushLink();
              link = null;
            }
          }
        }
        if (block) {
          const at2 = open.lastIndexOf(name);
          if (at2 >= 0) open.splice(at2);
          kind = open[open.length - 1] || "";
        }
        continue;
      }
      if (block) flush();
      const id = xmlAttribute(attrs, "id") || (name === "a" ? xmlAttribute(attrs, "name") : "");
      if (id) {
        pendingIds.push(`${path}#${id}`);
        ranges[id] = { start: blocks.length };
      }
      if (name === "sup" && link) link.hasSup = true;
      if (selfClosing || HTML_VOID_TAGS.has(name)) continue;
      const type = `${xmlAttribute(attrs, "epub:type")} ${xmlAttribute(attrs, "role")}`;
      const frame = { name, id };
      if (/\bfootnote\b|doc-footnote/i.test(type) && /^(aside|div|section|p|li)$/.test(name)) {
        frame.note = true;
        noteDepth++;
      }
      if (name === "a" && !link) {
        const target = splitHref(path, xmlAttribute(attrs, "href"));
        if (target) {
          link = {
            target,
            text: "",
            explicit: /noteref/i.test(type),
            startsBlock: !hasText(),
            inSup: frames.some(item => item.name === "sup"),
            hasSup: false,
            hint: `${xmlAttribute(attrs, "class")} ${id} ${xmlAttribute(attrs, "href")}`
          };
          frame.link = link;
        }
      }
      frames.push(frame);
      if (block) {
        open.push(name);
        kind = name;
      }
    }
    flush();
    for (const range of Object.values(ranges)) if (!(range.end > range.start)) range.end = range.start + 1;
    return { blocks, ranges };
  }

  function htmlToBlocks(html) {
    return htmlToBook(html).blocks;
  }

  function resolveZipPath(base, href) {
    const parts = (base ? base.split("/").slice(0, -1) : []);
    let target = href.split("#")[0];
    target = safeDecode(target);
    for (const part of target.split("/")) {
      if (part === "..") parts.pop();
      else if (part && part !== ".") parts.push(part);
    }
    return parts.join("/");
  }

  // A run of blocks that are each one link into the book (a contents page)
  // becomes a contents block, so it is shown as a list and not read aloud.
  function linksToContents(blocks) {
    const isLinkLine = block => block.inline && block.inline.length === 1 && block.inline[0].jump && !block.note &&
      block.text.length <= 160;
    const linkLines = blocks.filter(isLinkLine).length;
    if (linkLines < 3 || linkLines / blocks.length < 0.6) return blocks;
    const out = [];
    for (const block of blocks) {
      if (!isLinkLine(block)) {
        out.push(block);
        continue;
      }
      const entry = { title: block.text, level: 0, target: block.inline[0].jump };
      const last = out[out.length - 1];
      if (last?.type === "toc") last.entries.push(entry);
      else out.push({ type: "toc", entries: [entry] });
    }
    return out;
  }

  // EPUB 3 nav document: the <nav epub:type="toc"> list, nested by <ol>.
  function navEntries(html, base) {
    const source = String(html || "");
    const nav = source.match(/<nav\b[^>]*\btoc\b[^>]*>([\s\S]*?)<\/nav>/i) || source.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/i);
    const body = nav ? nav[1] : source;
    const entries = [];
    let depth = 0;
    let current = null;
    TAG_OR_TEXT.lastIndex = 0;
    let match;
    while ((match = TAG_OR_TEXT.exec(body))) {
      const [, , closing, rawName, attrs, selfClosing, text] = match;
      if (text !== undefined) {
        if (current) current.title += decodeEntities(text);
        continue;
      }
      const name = String(rawName || "").toLowerCase();
      if (name === "ol" || name === "ul") depth += closing ? -1 : selfClosing ? 0 : 1;
      else if (name === "a" && !closing) {
        const target = splitHref(base, xmlAttribute(attrs, "href"));
        current = target?.jump ? { title: "", level: Math.max(0, depth - 1), target: target.jump } : null;
      } else if (name === "a" && closing && current) {
        current.title = collapseSpaces(current.title.replace(/\s+/g, " "));
        if (current.title) entries.push(current);
        current = null;
      }
    }
    return entries;
  }

  // EPUB 2 NCX: nested navPoints.
  function ncxEntries(xml, base) {
    const entries = [];
    let depth = 0;
    let title = "";
    let inText = false;
    TAG_OR_TEXT.lastIndex = 0;
    let match;
    while ((match = TAG_OR_TEXT.exec(String(xml || "")))) {
      const [, , closing, rawName, attrs, selfClosing, text] = match;
      if (text !== undefined) {
        if (inText) title += decodeEntities(text);
        continue;
      }
      const name = String(rawName || "").toLowerCase().replace(/^.*:/, "");
      if (name === "navpoint" && !selfClosing) {
        depth += closing ? -1 : 1;
        if (!closing) title = "";
      } else if (name === "text") inText = !closing && !selfClosing;
      else if (name === "content" && !closing) {
        const target = splitHref(base, xmlAttribute(attrs, "src"));
        const value = collapseSpaces(title.replace(/\s+/g, " "));
        if (target?.jump && value) entries.push({ title: value, level: Math.max(0, depth - 1), target: target.jump });
      }
    }
    return entries;
  }

  // A file with no heading styles often makes its headings by hand: short
  // lines in bold or in bigger type. Use them only when the file has no
  // styled headings and they are few (2 or more, under a fifth of the
  // paragraphs). Bigger type is a higher level.
  function promoteLookHeadings(blocks) {
    const paragraphs = blocks.filter(block => block.look);
    const body = {};
    for (const block of paragraphs) body[block.look.size] = (body[block.look.size] || 0) + block.look.chars;
    const bodySize = Number(Object.entries(body).sort((a, b) => b[1] - a[1])[0]?.[0] || 0);
    const bigger = block => bodySize > 0 && block.look.size >= bodySize * 1.15;
    const candidates = blocks.some(block => block.type === "heading") ? [] : paragraphs.filter(block => {
      const text = (block.text || "").trim();
      return text.length <= 100 && !/[.,;:]["'”’)]?$/.test(text) && (block.look.bold || bigger(block)) &&
        !(bodySize > 0 && block.look.size > 0 && block.look.size < bodySize);
    });
    const use = candidates.length >= 2 && candidates.length <= paragraphs.length * 0.2;
    const sizes = [...new Set(candidates.map(block => bigger(block) ? block.look.size : 0))].sort((a, b) => b - a);
    for (const block of blocks) {
      if (use && candidates.includes(block)) {
        block.type = "heading";
        block.level = Math.min(3, sizes.indexOf(bigger(block) ? block.look.size : 0) + 1);
      }
      delete block.look;
    }
    return blocks;
  }

  async function readDocx(bytes, inflateRaw) {
    const zip = readZip(bytes, inflateRaw);
    const optional = async name => zip.has(name) ? zip.text(name) : "";
    const xml = await zip.text("word/document.xml");
    const core = await optional("docProps/core.xml");
    const title = decodeEntities(core.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/)?.[1] || "").trim();
    const styles = docxStyles(await optional("word/styles.xml"));
    const relations = docxRelations(await optional("word/_rels/document.xml.rels"));
    const context = { styles, relations };
    const noteText = Object.assign(
      docxNoteTexts(await optional("word/footnotes.xml"), "fn", context),
      docxNoteTexts(await optional("word/endnotes.xml"), "en", context)
    );
    const notes = {};
    const blocks = promoteLookHeadings(docxXmlToBlocks(xml, { styles, relations, noteText, notes, counters: {} }));
    const book = { title, sections: [{ blocks }] };
    if (Object.keys(notes).length) book.notes = notes;
    return book;
  }

  // The text of a note an EPUB links to: the blocks its id covers, without
  // the number and back-link at the start.
  function epubNoteText(sections, key, label) {
    const hash = key.indexOf("#");
    if (hash < 0) return null;
    const section = sections.find(item => item.path === key.slice(0, hash));
    const range = section?.ranges[key.slice(hash + 1)];
    if (!range) return null;
    const parts = [];
    for (let index = range.start; index < Math.min(range.end, range.start + 4, section.blocks.length); index++) {
      const block = section.blocks[index];
      parts.push(block.text || (block.lines || []).join(" ") || "");
    }
    let text = parts.filter(Boolean).join(" ¶ ");
    const escaped = String(label).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(`^\\s*[\\[(]?${escaped}[\\])]?[.:]?\\s*`), "").replace(/\s*[↩⏎]︎?\s*$/u, "").trim();
    return text ? text.slice(0, 1500) : null;
  }

  async function readEpub(bytes, inflateRaw) {
    const zip = readZip(bytes, inflateRaw);
    const container = await zip.text("META-INF/container.xml");
    const rootfile = container.match(/<rootfile\b[^>]*>/i)?.[0];
    const opfPath = xmlAttribute(rootfile, "full-path");
    if (!opfPath) throw new Error("This EPUB has no package file.");
    const opf = await zip.text(opfPath);
    const title = decodeEntities(opf.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i)?.[1] || "").trim();
    const items = new Map();
    for (const tag of opf.match(/<item\b[^>]*>/gi) || []) {
      items.set(xmlAttribute(tag, "id"), {
        href: xmlAttribute(tag, "href"),
        type: xmlAttribute(tag, "media-type"),
        properties: xmlAttribute(tag, "properties")
      });
    }
    const sections = [];
    for (const tag of opf.match(/<itemref\b[^>]*>/gi) || []) {
      if (xmlAttribute(tag, "linear") === "no") continue;
      const item = items.get(xmlAttribute(tag, "idref"));
      if (!item || !/html|xml/i.test(item.type)) continue;
      const path = resolveZipPath(opfPath, item.href);
      if (!zip.has(path)) continue;
      const { blocks, ranges } = htmlToBook(await zip.text(path), path);
      sections.push({ blocks: linksToContents(blocks), path, ranges });
    }

    // Contents: the EPUB 3 nav document, else the EPUB 2 NCX.
    let toc = [];
    const navItem = [...items.values()].find(item => /\bnav\b/.test(item.properties || ""));
    if (navItem) {
      const navPath = resolveZipPath(opfPath, navItem.href);
      if (zip.has(navPath)) toc = navEntries(await zip.text(navPath), navPath);
    }
    if (!toc.length) {
      const spine = opf.match(/<spine\b[^>]*>/i)?.[0];
      const ncxItem = items.get(xmlAttribute(spine, "toc")) || [...items.values()].find(item => /ncx/i.test(item.type));
      if (ncxItem) {
        const ncxPath = resolveZipPath(opfPath, ncxItem.href);
        if (zip.has(ncxPath)) toc = ncxEntries(await zip.text(ncxPath), ncxPath);
      }
    }

    // Notes: every note marker gets the text its link points to. Notes kept
    // in files outside the reading order are read from those files and shown
    // under the text, like .docx footnotes.
    const markers = sections.flatMap(section => section.blocks.flatMap(block => (block.inline || []).filter(segment => segment.note)));
    const outside = [];
    for (const file of new Set(markers.map(segment => segment.note.split("#")[0]))) {
      if (sections.some(section => section.path === file) || !zip.has(file)) continue;
      const { blocks, ranges } = htmlToBook(await zip.text(file), file);
      outside.push({ blocks, path: file, ranges });
    }
    const notes = {};
    for (const segment of markers) {
      if (notes[segment.note]) continue;
      const inside = epubNoteText(sections, segment.note, segment.label);
      if (inside) notes[segment.note] = { label: segment.label, text: inside, anchor: segment.note };
      else {
        const text = epubNoteText(outside, segment.note, segment.label);
        notes[segment.note] = text ? { label: segment.label, text } : { label: segment.label, text: "", anchor: segment.note };
      }
    }
    for (const section of sections) delete section.ranges;
    const book = { title, sections: sections.filter(section => section.blocks.length) };
    if (toc.length) book.toc = toc;
    if (Object.keys(notes).length) book.notes = notes;
    return book;
  }

  return {
    EXTENSION_KINDS,
    detectFileKind,
    shouldAutoOpen,
    isBookKind: kind => BOOK_KINDS.has(kind),
    shouldAutoOpenResponse,
    isViewerKind,
    linkUrlPatterns,
    loadUrlBytes,
    fileExtension,
    fileName,
    decodeTextBytes,
    textDirection,
    endsSentence,
    pauseSuffix,
    decodeEntities,
    plainTextToBlocks,
    textToLines,
    parseInline,
    inlineText,
    parseMarkdown,
    parseMarkdownBook,
    headingSlug,
    blocksToText,
    detectDelimiter,
    parseDelimited,
    delimitedCellSuffixes,
    delimitedRowText,
    jsonToOutline,
    outlineLineText,
    parseSubtitles,
    groupCues,
    formatTimestamp,
    readZip,
    docxXmlToBlocks,
    docxStyles,
    docxStyleRole,
    htmlToBlocks,
    htmlToBook,
    navEntries,
    ncxEntries,
    linksToContents,
    readDocx,
    readEpub
  };
});
