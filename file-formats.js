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
  const AUTO_OPEN_KINDS = new Set(["text", "markdown", "csv", "tsv", "log", "subtitles"]);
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
    if (/^\s*attachment/i.test(contentDisposition || "")) return false;
    return shouldAutoOpen(detectFileKind(url, contentType));
  }

  // Link context menu: files Niv can open from a link on any page.
  const LINK_EXTENSIONS = ["txt", "md", "markdown", "csv", "tsv", "json", "log", "srt", "vtt", "docx", "epub", "pdf"];

  function linkUrlPatterns() {
    return LINK_EXTENSIONS.flatMap(ext => [`*://*/*.${ext}`, `*://*/*.${ext}?*`, `file:///*.${ext}`]);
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
  async function loadUrlBytes(url) {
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
    return {
      bytes: new Uint8Array(await response.arrayBuffer()),
      contentType: response.headers.get("content-type") || ""
    };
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
    return !!a.strong === !!b.strong && !!a.em === !!b.em && !!a.code === !!b.code &&
      !!a.del === !!b.del && (a.href || "") === (b.href || "");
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
    em: /(\*|_)(?=[^\s*_])([\s\S]*?[^\s\\])\1(?!\1)/y
  };

  function execAt(pattern, source, index) {
    pattern.lastIndex = index;
    return pattern.exec(source);
  }

  function parseInline(text, references = {}) {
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
        let match = null;
        if (char === "\\" && (match = execAt(INLINE.escape, source, index))) {
          buffer += match[1];
        } else if (char === "`" && (match = execAt(INLINE.code, source, index))) {
          flush();
          push(match[2].replace(/^ (.*) $/s, "$1"), Object.assign({}, marks, { code: true }));
        } else if (char === "!" && (match = execAt(INLINE.image, source, index))) {
          // Images (often badges) are not read.
        } else if (char === "[" && (match = execAt(INLINE.link, source, index))) {
          flush();
          walk(match[1], Object.assign({}, marks, { href: match[2] }));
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
    const lines = normalizeNewlines(source).split("\n");
    const references = {};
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
      const definition = !inFence && line.match(/^ {0,3}\[([^\]]+)\]:\s*<?(\S+?)>?(?:\s+.*)?$/);
      if (definition) references[definition[1].trim().toLowerCase()] = definition[2];
      else kept.push(line);
    }
    return parseMarkdownLines(kept, references);
  }

  function parseMarkdownLines(lines, references) {
    const blocks = [];
    let paragraph = [];
    const inline = text => parseInline(text, references);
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
        if (inlineText(segments).trim()) blocks.push({ type: "heading", level: match[1].length, inline: segments });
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
        const inner = parseMarkdownLines(quoted, references);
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
        parts.push(delimitedRowText(block.header.map(cell => inlineText(cell))));
        block.rows.forEach(row => parts.push(delimitedRowText(row.map(cell => inlineText(cell)))));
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

  // Word document.xml -> blocks, by scanning tags (no DOM needed).
  function docxXmlToBlocks(xml) {
    const blocks = [];
    const stack = [];
    let inText = false;
    let fallbackDepth = 0;
    TAG_OR_TEXT.lastIndex = 0;
    let match;
    while ((match = TAG_OR_TEXT.exec(String(xml || "")))) {
      const [, , closing, name, attrs, selfClosing, text] = match;
      const current = stack[stack.length - 1];
      if (text !== undefined) {
        if (inText && current && !fallbackDepth) current.text += decodeEntities(text);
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
        if (!closing) {
          stack.push({ text: "", style: "", bidi: false, list: false });
        } else {
          const paragraph = stack.pop();
          const value = collapseSpaces(paragraph?.text || "");
          if (!value) continue;
          const heading = paragraph.style.match(/^(?:heading|כותרת)\s*(\d)$/i);
          const block = heading
            ? { type: "heading", level: Math.min(6, Number(heading[1]) || 1), text: value }
            : /^title$/i.test(paragraph.style) ? { type: "heading", level: 1, text: value }
            : /^subtitle$/i.test(paragraph.style) ? { type: "heading", level: 2, text: value }
            : paragraph.list || /^list/i.test(paragraph.style) ? { type: "list-item", text: value }
            : { type: "paragraph", text: value };
          if (paragraph.bidi) block.dir = "rtl";
          blocks.push(block);
        }
        continue;
      }
      if (!current) continue;
      if (name === "w:t") inText = !closing && !selfClosing;
      else if (closing) continue;
      else if (name === "w:pStyle") current.style = xmlAttribute(attrs, "w:val");
      else if (name === "w:bidi") current.bidi = !/^(0|false|off)$/i.test(xmlAttribute(attrs, "w:val"));
      else if (name === "w:numPr") current.list = true;
      else if (name === "w:tab" || name === "w:br" || name === "w:cr") current.text += " ";
      else if (name === "w:noBreakHyphen") current.text += "-";
    }
    return blocks;
  }

  const HTML_BLOCK_TAGS = new Set([
    "p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "td", "th", "dt", "dd",
    "figcaption", "section", "article", "aside", "header", "footer", "table", "tr", "ul", "ol", "dl",
    "hr", "body", "nav", "figure", "address", "caption"
  ]);
  const HTML_SKIP_TAGS = new Set(["head", "script", "style", "title", "svg", "math", "template", "rt", "rp"]);

  // XHTML (an EPUB chapter) -> blocks, by scanning tags (no DOM needed).
  function htmlToBlocks(html) {
    const blocks = [];
    const open = [];
    let skipDepth = 0;
    let buffer = "";
    let kind = "";
    const flush = () => {
      const pre = kind === "pre";
      const value = pre ? buffer.replace(/^\n+|\s+$/g, "") : collapseSpaces(buffer.replace(/\s+/g, " "));
      buffer = "";
      if (!value.trim()) return;
      const heading = kind.match(/^h([1-6])$/);
      if (heading) blocks.push({ type: "heading", level: Number(heading[1]), text: value });
      else if (pre) blocks.push({ type: "lines", lines: value.split("\n").map(line => line.trim()).filter(Boolean) });
      else if (kind === "li") blocks.push({ type: "list-item", text: value });
      else if (open.includes("blockquote")) blocks.push({ type: "quote-text", text: value });
      else blocks.push({ type: "paragraph", text: value });
    };
    TAG_OR_TEXT.lastIndex = 0;
    let match;
    while ((match = TAG_OR_TEXT.exec(String(html || "")))) {
      const [, cdata, closing, rawName, , selfClosing, text] = match;
      if (text !== undefined || cdata !== undefined) {
        if (!skipDepth) buffer += decodeEntities(text ?? cdata);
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
        buffer += kind === "pre" ? "\n" : " ";
        continue;
      }
      if (!HTML_BLOCK_TAGS.has(name)) continue;
      flush();
      if (selfClosing) continue;
      if (closing) {
        const at = open.lastIndexOf(name);
        if (at >= 0) open.splice(at);
      } else {
        open.push(name);
      }
      kind = open[open.length - 1] || "";
    }
    flush();
    return blocks;
  }

  function resolveZipPath(base, href) {
    const parts = (base ? base.split("/").slice(0, -1) : []);
    let target = href.split("#")[0];
    try {
      target = decodeURIComponent(target);
    } catch (error) {
    }
    for (const part of target.split("/")) {
      if (part === "..") parts.pop();
      else if (part && part !== ".") parts.push(part);
    }
    return parts.join("/");
  }

  async function readDocx(bytes, inflateRaw) {
    const zip = readZip(bytes, inflateRaw);
    const xml = await zip.text("word/document.xml");
    const core = zip.has("docProps/core.xml") ? await zip.text("docProps/core.xml") : "";
    const title = decodeEntities(core.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/)?.[1] || "").trim();
    return { title, sections: [{ blocks: docxXmlToBlocks(xml) }] };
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
      items.set(xmlAttribute(tag, "id"), { href: xmlAttribute(tag, "href"), type: xmlAttribute(tag, "media-type") });
    }
    const sections = [];
    for (const tag of opf.match(/<itemref\b[^>]*>/gi) || []) {
      if (xmlAttribute(tag, "linear") === "no") continue;
      const item = items.get(xmlAttribute(tag, "idref"));
      if (!item || !/html|xml/i.test(item.type)) continue;
      const path = resolveZipPath(opfPath, item.href);
      if (!zip.has(path)) continue;
      const blocks = htmlToBlocks(await zip.text(path));
      if (blocks.length) sections.push({ blocks });
    }
    return { title, sections };
  }

  return {
    EXTENSION_KINDS,
    detectFileKind,
    shouldAutoOpen,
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
    htmlToBlocks,
    readDocx,
    readEpub
  };
});
