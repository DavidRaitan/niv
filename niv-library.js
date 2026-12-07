// Niv's library folder (Phase 1b, v1.14): the user picks one folder on the
// computer once; Niv lists the books and files in it, opens them in its
// readers, copies new ones in ("Keep in my library") and writes every
// document's notes, Ask chats and reading spots next to them in `.niv/`.
// When that folder sits inside Google Drive, iCloud Drive or Dropbox, the
// user's own sync app carries everything to their other computers: no Niv
// server, nothing to pay. Niv's IndexedDB store (niv-store.js) stays the fast
// cache and the fallback; with no folder chosen nothing here runs.
//
// Folder layout (all Niv's own files live in .niv; the books are never
// renamed, moved or deleted):
//   .niv/notes/<safe title>.json   the note records (ids, updatedAt, tombstones)
//   .niv/notes/<safe title>.md     the same note, readable
//   .niv/chats/<safe title>.json   Ask chat records
//   .niv/spots/<safe title>.json   reading spot records
// Each JSON = { app: "niv", kind, format: 1, fp, title, file, path, size,
// savedAt, records: [...] }. Record ids in the folder are "fp:<fingerprint>",
// so two computers with different local ids meet on the same file.
//
// Matching across computers: the content fingerprint "f1-" + the first 32
// hex digits of SHA-256(size as 8 bytes little-endian ‖ the first 64 KB ‖ the
// last 64 KB). Same bytes = same fingerprint wherever the file sits or
// whatever it is called; reading it costs two 64 KB slices, never the file.
//
// Merging (per record, three-way): the folder copy and the local copy are
// compared with the version both sides had at the last sync (kept per device
// in IndexedDB "niv-library"/sync). Only one side changed: that side wins,
// tombstones included. Both changed: a note keeps both texts (the newer
// first, then the other under "Another version of this note"), a chat keeps
// every message, a deleted-vs-edited note keeps the edit; reading spots take
// the newer. A JSON file Niv cannot parse (half-synced) is never written over.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) { module.exports = api; return; }
  if (!root.indexedDB) return;
  root.NivLibrary = api.create({
    indexedDB: root.indexedDB,
    store: () => root.NivStore,
    kinds: () => root.NivFileFormats?.EXTENSION_KINDS,
    picker: typeof root.showDirectoryPicker === "function" ? options => root.showDirectoryPicker(options) : null,
    fetch: typeof root.fetch === "function" ? (...args) => root.fetch(...args) : null
  });
})(globalThis, function () {
  "use strict";
  const DB_NAME = "niv-library";
  const NIV_DIR = ".niv";
  const SYNC_STORES = ["notes", "chats", "positions"];
  const FOLDERS = { notes: "notes", chats: "chats", positions: "spots" };
  const MAX_DEPTH = 4;               // the chosen folder + 4 levels of subfolders
  const EDGE = 64 * 1024;            // fingerprint: first and last 64 KB
  const CHUNK = 1024 * 1024;         // copies are written 1 MB at a time
  const DELAY = { notes: 1500, chats: 1500, positions: 8000 };
  const MAX_WAIT = 15000;            // a busy doc is still written at least this often
  const FALLBACK_KINDS = {
    pdf: "pdf", epub: "epub", docx: "docx", txt: "text", text: "text", md: "markdown", markdown: "markdown",
    csv: "csv", tsv: "tsv", json: "json", log: "log", srt: "subtitles", vtt: "subtitles"
  };

  const time = value => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);
  const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  const isNotFound = error => error?.name === "NotFoundError" || error?.name === "TypeMismatchError" || error?.code === "ENOENT";

  // ---- Pure helpers (unit-tested) ----

  async function fingerprint(source, subtle = globalThis.crypto?.subtle) {
    if (!source || !subtle) return "";
    const view = source instanceof ArrayBuffer ? new Uint8Array(source)
      : ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : null;
    const size = view ? view.byteLength : Number(source.size) || 0;
    const headEnd = Math.min(size, EDGE);
    const tailStart = Math.max(headEnd, size - EDGE);
    const part = async (from, to) => view ? view.subarray(from, to) : new Uint8Array(await source.slice(from, to).arrayBuffer());
    const head = await part(0, headEnd);
    const tail = await part(tailStart, size);
    const data = new Uint8Array(8 + head.length + tail.length);
    const dv = new DataView(data.buffer);
    dv.setUint32(0, size % 0x100000000, true);
    dv.setUint32(4, Math.floor(size / 0x100000000), true);
    data.set(head, 8);
    data.set(tail, 8 + head.length);
    return `f1-${hex(new Uint8Array(await subtle.digest("SHA-256", data))).slice(0, 32)}`;
  }

  // A title that is safe as a file name on macOS, Windows and Linux, and in
  // Google Drive / iCloud / Dropbox: no path or reserved characters, no
  // leading dots, at most 80 characters.
  function safeName(title) {
    let name = String(title || "").normalize("NFC")
      .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ")
      .replace(/\s+/g, " ").trim().replace(/^[.\s]+|[.\s]+$/g, "");
    const chars = Array.from(name);
    if (chars.length > 80) name = chars.slice(0, 80).join("").trim().replace(/[.\s]+$/, "");
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) name = `_${name}`;
    return name || "Untitled";
  }
  // A file name for a copied file: same rules, but the extension is kept.
  function safeFileName(name) {
    const raw = String(name || "").trim();
    const ext = raw.match(/\.([A-Za-z0-9]{1,10})$/)?.[0].toLowerCase() || "";
    return `${safeName(ext ? raw.slice(0, -ext.length) : raw)}${ext}`;
  }
  function numbered(name, n) {
    const dot = name.lastIndexOf(".");
    return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
  }
  const docFileName = (title, fp, alt = false) => `${safeName(title)}${alt ? ` ~${String(fp).replace(/^f1-/, "").slice(0, 6)}` : ""}.json`;

  function kindFor(name, kinds) {
    const base = String(name || "");
    if (base.startsWith(".") || base.startsWith("~$")) return "";
    const dot = base.lastIndexOf(".");
    if (dot <= 0) return "";
    return (kinds || FALLBACK_KINDS)[base.slice(dot + 1).toLowerCase()] || "";
  }

  // A relative path inside the folder: "/"-separated, no "..", no empty or
  // hidden parts (so ?lib= can never point into .niv or outside the folder).
  function cleanPath(path) {
    const parts = String(path || "").split("/");
    if (!parts.length || parts.some(part => !part || part === "." || part === ".." || part.startsWith("."))) return null;
    return parts;
  }

  const plainText = html => decode(String(html || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  function decode(text) {
    return String(text).replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (all, code) => {
      const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }[code.toLowerCase()];
      if (named) return named;
      const n = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : all;
    });
  }
  const escapeHtml = text => String(text).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  // Niv's note HTML as readable Markdown (headings, quotes, lists, bold, italic).
  function noteMarkdown(html) {
    let text = String(html || "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<(b|strong)>([\s\S]*?)<\/\1>/gi, "**$2**")
      .replace(/<(i|em)>([\s\S]*?)<\/\1>/gi, "*$2*")
      .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (all, level, inner) => `\n\n${"#".repeat(Number(level))} ${inner.trim()}\n\n`)
      .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (all, inner) =>
        `\n\n${plainText(inner.replace(/<\/(p|div)>/gi, "\n")).split(/\n/).map(line => `> ${line}`).join("\n")}\n\n`)
      .replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (all, inner) => {
        let n = 0;
        return `\n\n${inner.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (m, item) => `${++n}. ${item.trim()}\n`)}\n`;
      })
      .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (all, item) => `- ${item.trim()}\n`)
      .replace(/<hr[^>]*>/gi, "\n\n---\n\n")
      .replace(/<\/(p|div|ul|ol|h\d)>/gi, "\n\n")
      .replace(/<[^>]+>/g, "");
    text = decode(text).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    return text;
  }

  // Equal content, ignoring ids (local and folder ids differ) and times.
  function sameContent(a, b) {
    if (!a || !b) return !a && !b;
    const strip = ({ id, docId, updatedAt, ...rest }) => ({ ...rest, deleted: !!rest.deleted });
    return stable(strip(a)) === stable(strip(b));
  }
  function stable(value) {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
    return JSON.stringify(value ?? null);
  }
  const sameRecord = (a, b) => !!a && !!b && time(a.updatedAt) === time(b.updatedAt) && sameContent(a, b);

  // Both sides changed one note: keep both texts, the newer first.
  function combineNotes(a, b, stamp) {
    const [newer, older] = time(a.updatedAt) >= time(b.updatedAt) ? [a, b] : [b, a];
    if (newer.deleted && older.deleted) return newer;
    if (newer.deleted || older.deleted) return { ...(newer.deleted ? older : newer), deleted: false, updatedAt: stamp };
    const newText = plainText(newer.html || escapeHtml(newer.text || ""));
    const oldText = plainText(older.html || escapeHtml(older.text || ""));
    if (!oldText || newText.includes(oldText)) return newer;
    if (!newText || oldText.includes(newText)) return { ...older, updatedAt: stamp };
    const when = new Date(time(older.updatedAt)).toISOString().slice(0, 16).replace("T", " ");
    const label = `Another version of this note (saved ${when}):`;
    return {
      ...newer,
      html: `${newer.html || ""}<hr><p><em>${escapeHtml(label)}</em></p>${older.html || ""}`,
      text: `${newer.text || ""}\n\n${label}\n${older.text || ""}`,
      updatedAt: stamp
    };
  }
  // Both sides changed one chat: every message stays, the newer order first.
  function combineChats(a, b, stamp) {
    const [newer, older] = time(a.updatedAt) >= time(b.updatedAt) ? [a, b] : [b, a];
    if (newer.deleted && older.deleted) return newer;
    if (newer.deleted || older.deleted) return { ...(newer.deleted ? older : newer), deleted: false, updatedAt: stamp };
    const key = message => `${message?.role}\u0000${message?.text}`;
    const have = new Set((newer.messages || []).map(key));
    const extra = (older.messages || []).filter(message => !have.has(key(message)));
    if (!extra.length) return newer;
    return { ...newer, messages: [...(newer.messages || []), ...extra], updatedAt: stamp };
  }

  // Three-way choice for one record. `base` is the updatedAt both sides had
  // at the last sync on this device (undefined: never synced).
  function reconcile(store, local, remote, base, now = Date.now()) {
    if (!remote) return local ? { record: local, from: "local" } : null;
    if (!local) return { record: remote, from: "remote" };
    const lt = time(local.updatedAt), rt = time(remote.updatedAt);
    if (lt === rt && sameContent(local, remote)) return { record: local, from: "same" };
    const localChanged = lt !== time(base), remoteChanged = rt !== time(base);
    if (!remoteChanged) return { record: local, from: "local" };
    if (!localChanged) return { record: remote, from: "remote" };
    const stamp = Math.max(now, lt + 1, rt + 1);
    if (store === "notes") return { record: combineNotes(local, remote, stamp), from: "both", conflict: true };
    if (store === "chats") return { record: combineChats(local, remote, stamp), from: "both", conflict: true };
    return { record: rt > lt ? remote : local, from: rt > lt ? "remote" : "local" };
  }

  const portable = (record, fp) => ({ ...record, id: `fp:${fp}`, docId: `fp:${fp}` });

  // ---- The library ----
  function create({ indexedDB, store: storeRef, kinds: kindsRef, picker, fetch: fetchImpl, subtle,
    now = Date.now, timers = globalThis } = {}) {
    const getStore = () => (typeof storeRef === "function" ? storeRef() : storeRef);
    const kinds = () => (typeof kindsRef === "function" ? kindsRef() : kindsRef) || FALLBACK_KINDS;

    // IndexedDB "niv-library": the folder handle (the only place a handle can
    // be kept) and, per local record, the version last synced with the folder.
    let opening = null;
    const open = () => opening || (opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const name of ["folder", "sync"]) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "id" });
      };
      request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); opening = null; }; resolve(request.result); };
      request.onerror = () => { opening = null; reject(request.error || new Error("Could not open Niv's library data")); };
    }));
    const tx = async (name, mode, work) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const t = db.transaction(name, mode);
        let result;
        const request = work(t.objectStore(name));
        if (request) request.onsuccess = () => { result = request.result; };
        t.oncomplete = () => resolve(result ?? null);
        t.onerror = t.onabort = () => reject(t.error || new Error("Niv's library data could not be saved"));
      });
    };
    const kv = {
      get: (name, id) => tx(name, "readonly", os => os.get(id)),
      put: (name, value) => tx(name, "readwrite", os => os.put(value)),
      delete: (name, id) => tx(name, "readwrite", os => os.delete(id))
    };

    // ---- Folder, permission and state ----
    let cached;                       // undefined = not read yet
    let state = "unknown";
    const stateListeners = new Set();
    const pending = new Map();        // docId -> meta, waiting for permission
    function setState(next) {
      if (next === state) return;
      state = next;
      for (const fn of stateListeners) { try { fn(next); } catch {} }
    }
    const onState = fn => { stateListeners.add(fn); return () => stateListeners.delete(fn); };

    async function getFolder() {
      if (cached === undefined) cached = (await kv.get("folder", "library").catch(() => null))?.handle || null;
      return cached;
    }
    async function setFolder(handle) {
      if (!handle || handle.kind !== "directory") throw new Error("Choose a folder.");
      await kv.put("folder", { id: "library", handle, name: handle.name, chosenAt: now() });
      cached = handle;
      await status();
      return handle;
    }
    // Stop using the folder: Niv forgets it. Nothing in the folder is touched.
    async function forgetFolder() {
      await kv.delete("folder", "library");
      cached = null;
      pending.clear();
      setState("none");
    }
    async function chooseFolder() {
      if (!picker) throw Object.assign(new Error("This browser can't open folders."), { code: "unsupported" });
      const handle = await picker({ id: "niv-library", mode: "readwrite" });
      return setFolder(handle);
    }
    async function permission(handle, request = false) {
      if (!handle) return "none";
      const options = { mode: "readwrite" };
      try {
        let answer = typeof handle.queryPermission === "function" ? await handle.queryPermission(options) : "granted";
        if (answer !== "granted" && request && typeof handle.requestPermission === "function") answer = await handle.requestPermission(options);
        return answer;
      } catch {
        return "denied";
      }
    }
    // { state: "none" | "ready" | "needs-permission", name }
    async function status() {
      const handle = await getFolder();
      const answer = await permission(handle);
      setState(!handle ? "none" : answer === "granted" ? "ready" : "needs-permission");
      return { state, name: handle?.name || "" };
    }
    // Ask Chrome again (needs a click: call it from a click handler). Writes
    // that waited for permission go out right after.
    async function allow() {
      const handle = await getFolder();
      if (!handle) return status();
      const answer = await permission(handle, true);
      setState(answer === "granted" ? "ready" : "needs-permission");
      if (answer === "granted") await flushPending();
      return { state, name: handle.name };
    }
    // The folder, only when Niv may write to it now.
    async function writableFolder() {
      const handle = await getFolder();
      if (!handle) { setState("none"); return null; }
      if (await permission(handle) !== "granted") { setState("needs-permission"); return null; }
      setState("ready");
      return handle;
    }
    async function requireFolder() {
      const handle = await writableFolder();
      if (handle) return handle;
      throw Object.assign(new Error(state === "none" ? "No library folder is chosen." : "Niv needs your OK to open the library folder."),
        { code: state === "none" ? "no-folder" : "permission" });
    }
    // A permission error in the middle of a write means Chrome took it back.
    const lost = error => {
      if (error?.name === "NotAllowedError" || error?.name === "SecurityError") { setState("needs-permission"); return true; }
      return false;
    };

    // ---- Listing ----
    // Walks the folder (and 4 levels of subfolders, skipping .niv and other
    // hidden folders), reporting readable files in batches as they are found.
    async function scan({ onBatch, batch = 40, maxDepth = MAX_DEPTH, signal } = {}) {
      const top = await requireFolder();
      const map = kinds();
      const found = [];
      let waiting = [];
      async function walk(dir, prefix, depth) {
        const files = [], folders = [];
        for await (const [name, handle] of dir.entries()) {
          if (signal?.aborted) return;
          if (name.startsWith(".")) continue;
          if (handle.kind === "directory") { if (depth < maxDepth) folders.push([name, handle]); continue; }
          const kind = kindFor(name, map);
          if (kind) files.push([name, handle, kind]);
        }
        for (let i = 0; i < files.length; i += 16) {
          const group = await Promise.all(files.slice(i, i + 16).map(async ([name, handle, kind]) => {
            try {
              const file = await handle.getFile();
              return { path: `${prefix}${name}`, name, folder: prefix.replace(/\/$/, ""), kind, size: file.size, modified: file.lastModified || 0 };
            } catch { return null; }
          }));
          for (const entry of group) if (entry) { found.push(entry); waiting.push(entry); }
          if (waiting.length >= batch) { onBatch?.(waiting); waiting = []; }
        }
        folders.sort((a, b) => a[0].localeCompare(b[0]));
        for (const [name, handle] of folders) await walk(handle, `${prefix}${name}/`, depth + 1);
      }
      try {
        await walk(top, "", 0);
      } catch (error) {
        if (lost(error)) throw Object.assign(new Error("Niv needs your OK to open the library folder."), { code: "permission" });
        if (isNotFound(error)) throw Object.assign(new Error("The library folder can't be found. It may have been moved or deleted."), { code: "missing" });
        throw error;
      }
      if (waiting.length) onBatch?.(waiting);
      return found;
    }

    async function fileHandleAt(path, top) {
      const parts = cleanPath(path);
      if (!parts) throw Object.assign(new Error("That is not a file in your library."), { code: "bad-path" });
      let dir = top || await requireFolder();
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
      return dir.getFileHandle(parts[parts.length - 1]);
    }
    // A file from the library, read straight from the folder (no copy).
    async function openFile(path) {
      try {
        return await (await fileHandleAt(path)).getFile();
      } catch (error) {
        if (error?.code) throw error;
        if (lost(error)) throw Object.assign(new Error("Niv needs your OK to open the library folder."), { code: "permission" });
        if (isNotFound(error)) throw Object.assign(new Error("This file is no longer in your library folder."), { code: "missing" });
        throw error;
      }
    }

    // ---- Keep in my library: copy a file into the folder, streamed ----
    // source: { name, size, file (Blob, streamed) | stream (ReadableStream) |
    // bytes (Uint8Array already in memory, written 1 MB at a time) | url (fetched, streamed) }.
    // Same name and same size already there = already kept; another file
    // with that name gets " (2)", " (3)"...
    const rechunk = () => new TransformStream({
      transform(chunk, controller) {
        const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk.buffer || chunk, chunk.byteOffset || 0, chunk.byteLength);
        for (let at = 0; at < bytes.byteLength; at += CHUNK) controller.enqueue(bytes.subarray(at, Math.min(at + CHUNK, bytes.byteLength)));
      }
    });
    async function keep({ name, size, file, stream, bytes, url } = {}) {
      const top = await requireFolder();
      const clean = safeFileName(name || "Untitled");
      const known = Number.isFinite(size) ? size : file?.size ?? bytes?.byteLength;
      let target = clean;
      for (let n = 2; ; n++) {
        const existing = await top.getFileHandle(target).catch(() => null);
        if (!existing) break;
        const there = await existing.getFile().catch(() => null);
        if (there && Number.isFinite(known) && there.size === known) return { path: target, already: true };
        target = numbered(clean, n);
      }
      const handle = await top.getFileHandle(target, { create: true });
      const writable = await handle.createWritable();
      // Whatever the source hands over, each write is at most CHUNK bytes.
      const pipe = source => source.pipeThrough(rechunk()).pipeTo(writable);
      try {
        if (file) await pipe(file.stream());
        else if (stream) await pipe(stream);
        else if (bytes) {
          for (let at = 0; at < bytes.byteLength; at += CHUNK) await writable.write(bytes.subarray(at, Math.min(at + CHUNK, bytes.byteLength)));
          await writable.close();
        } else if (url && fetchImpl) {
          const response = await fetchImpl(url, { credentials: "include" });
          if (!response.ok || !response.body) throw new Error(`The server answered with status ${response.status}.`);
          await pipe(response.body);
        } else throw new Error("Nothing to copy.");
      } catch (error) {
        await writable.abort?.().catch(() => {});
        // Only the half-written copy Niv just made is removed.
        await top.removeEntry(target).catch(() => {});
        lost(error);
        throw error;
      }
      return { path: target, already: false };
    }

    // ---- .niv files ----
    async function nivDir(top, store, create = true) {
      const niv = await top.getDirectoryHandle(NIV_DIR, { create });
      return niv.getDirectoryHandle(FOLDERS[store], { create });
    }
    async function readJson(dir, name) {
      let text;
      try {
        text = await (await (await dir.getFileHandle(name)).getFile()).text();
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
      try {
        const data = JSON.parse(text);
        if (!data || data.app !== "niv" || !Array.isArray(data.records)) return { name, corrupt: true };
        return { name, data };
      } catch {
        return { name, corrupt: true };
      }
    }
    async function writeText(dir, name, text) {
      const handle = await dir.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      try {
        await writable.write(text);
        await writable.close();
      } catch (error) {
        await writable.abort?.().catch(() => {});
        throw error;
      }
    }
    async function listNames(dir) {
      const names = [];
      for await (const [name, handle] of dir.entries()) if (handle.kind === "file" && name.endsWith(".json")) names.push(name);
      return names;
    }
    // Every readable .niv file of one kind, by name: the library page reads
    // them all once; a reader reads only those named like its document.
    async function readFolderFiles(dir, filter = () => true) {
      const files = new Map();
      for (const name of await listNames(dir)) {
        if (!filter(name)) continue;
        const file = await readJson(dir, name).catch(() => ({ name, corrupt: true }));
        if (file) files.set(name, file);
      }
      return files;
    }

    function fileFor(meta, store, record) {
      return {
        app: "niv", kind: FOLDERS[store], format: 1, fp: meta.fp,
        title: meta.title || "", file: meta.file || "", path: meta.path || "", size: meta.size ?? null,
        ...(store === "positions" && meta.openedAt && { openedAt: meta.openedAt }),
        savedAt: new Date(now()).toISOString(),
        records: [portable(record, meta.fp)]
      };
    }
    function markdownFor(meta, record) {
      const when = new Date(time(record.updatedAt) || now()).toISOString().slice(0, 16).replace("T", " ");
      return `# ${meta.title || meta.file || "Notes"}\n\n${noteMarkdown(record.html || escapeHtml(record.text || ""))}\n\n---\nNotes kept by Niv · ${when}${meta.path ? ` · ${meta.path}` : ""}\n`;
    }

    async function localRecord(store, docId) {
      const s = getStore();
      if (store !== "positions") return s.get(store, docId, { includeDeleted: true });
      const all = (await s.list("positions", { includeDeleted: true })).filter(record => record.docId === docId);
      return all.sort((a, b) => time(b.updatedAt) - time(a.updatedAt))[0] || null;
    }

    // Merge one document's notes, chats and spots between the store and the
    // folder, then write the folder copy if it is behind. `cache` (per kind:
    // Map name -> file) lets the library page read each .niv file once.
    const syncing = new Set();
    async function syncDoc(meta, { cache } = {}) {
      if (!meta?.docId || !meta.fp) return { skipped: "no-fingerprint" };
      const top = await writableFolder();
      if (!top) { pending.set(meta.docId, meta); return { skipped: state }; }
      const s = getStore();
      const result = { local: [], folder: [], conflicts: 0 };
      syncing.add(meta.docId);
      try {
        for (const store of SYNC_STORES) {
          const dir = await nivDir(top, store);
          const safe = safeName(meta.title || meta.file);
          let files = cache?.[store];
          if (!files) {
            files = await readFolderFiles(dir, name => name.startsWith(safe));
            if (cache) cache[store] = files;
          }
          const mine = [...files.values()].filter(file => file.data?.fp === meta.fp);
          const plain = docFileName(safe, meta.fp), alt = docFileName(safe, meta.fp, true);
          const plainFile = files.get(plain);
          // The plain name belongs to another book (or can't be read): use the ~fp name.
          const target = !plainFile || plainFile.data?.fp === meta.fp ? plain : alt;
          const targetFile = files.get(target);

          const local = await localRecord(store, meta.docId);
          const localId = local?.id ?? (store === "positions" ? `${meta.docId}|niv-folder` : meta.docId);
          const baseKey = `${store}|${localId}`;
          const base = (await kv.get("sync", baseKey).catch(() => null))?.base;
          let remote = null;
          for (const file of mine) for (const record of file.data.records) {
            if (!record || typeof record !== "object" || !time(record.updatedAt)) continue;
            remote = remote ? reconcile(store, remote, record, base, now()).record : record;
          }
          const out = reconcile(store, local, remote, base, now());
          if (!out) continue;
          let final = out.record;
          // The folder's version wins but carries an older clock (another
          // computer's clock was behind): give it a time that wins here too.
          if (out.from === "remote" && local && time(final.updatedAt) <= time(local.updatedAt)) {
            final = { ...final, updatedAt: Math.max(now(), time(local.updatedAt) + 1) };
          }
          if (out.conflict) result.conflicts++;
          if (!local || !sameRecord(local, final)) {
            await s.merge(store, [{ ...final, id: localId, docId: meta.docId }]);
            result.local.push(store);
          }
          const there = targetFile?.data?.records?.[0];
          const nothingToTell = !there && final.deleted;
          if (!targetFile?.corrupt && !nothingToTell && (!there || !sameRecord(there, final) || targetFile.data.fp !== meta.fp)) {
            const data = fileFor(meta, store, final);
            await writeText(dir, target, JSON.stringify(data, null, 1));
            files.set(target, { name: target, data });
            if (store === "notes") {
              const md = target.replace(/\.json$/, ".md");
              if (final.deleted) await dir.removeEntry(md).catch(() => {});
              else await writeText(dir, md, markdownFor(meta, final));
            }
            result.folder.push(store);
          } else if (store === "notes" && out.from !== "local" && out.from !== "same" && !targetFile?.corrupt) {
            // The note came in from the folder: bring the readable copy in line.
            const md = target.replace(/\.json$/, ".md");
            if (final.deleted) await dir.removeEntry(md).catch(() => {});
            else await writeText(dir, md, markdownFor(meta, final));
          }
          await kv.put("sync", { id: baseKey, base: time(final.updatedAt) });
        }
        pending.delete(meta.docId);
      } catch (error) {
        if (lost(error)) { pending.set(meta.docId, meta); return { ...result, skipped: "needs-permission" }; }
        throw error;
      } finally {
        syncing.delete(meta.docId);
      }
      return result;
    }

    // The library page: read every .niv file once, merge each into every
    // local document with the same fingerprint, write out local notes the
    // folder does not have yet, and return what the folder knows per fingerprint.
    async function syncAll({ onYield } = {}) {
      const top = await requireFolder();
      const cache = {};
      for (const store of SYNC_STORES) cache[store] = await readFolderFiles(await nivDir(top, store));
      const docs = (await getStore().list("docs")).filter(doc => doc.fp);
      const local = new Map();
      for (const doc of docs) local.set(doc.fp, [...(local.get(doc.fp) || []), doc]);
      let done = 0, conflicts = 0;
      for (const [fp, cards] of local) {
        for (const card of cards) {
          const out = await syncDoc(metaFromCard(card), { cache });
          conflicts += out.conflicts || 0;
        }
        if (++done % 20 === 0) await onYield?.();
      }
      return { known: knownFromCache(cache), conflicts, docs: docs.length };
    }
    const metaFromCard = card => ({ docId: card.id, fp: card.fp, title: card.title, file: card.file, path: card.lib, size: card.size, openedAt: card.openedAt });
    // fp -> { title, file, path, size, openedAt, note (live?), spot { offset, length } }
    function knownFromCache(cache) {
      const known = new Map();
      for (const store of SYNC_STORES) {
        for (const file of cache[store].values()) {
          const data = file.data;
          if (!data?.fp) continue;
          const entry = known.get(data.fp) || { fp: data.fp };
          for (const key of ["title", "file", "path", "size", "openedAt"]) if (data[key] != null && data[key] !== "" && entry[key] == null) entry[key] = data[key];
          const record = data.records[0];
          if (store === "notes" && record && !record.deleted && plainText(record.html || record.text)) entry.note = true;
          if (store === "positions" && record && !record.deleted && Number.isFinite(record.offset)) {
            if (!entry.spot || time(record.updatedAt) > time(entry.spot.updatedAt)) entry.spot = record;
          }
          known.set(data.fp, entry);
        }
      }
      return known;
    }

    // ---- Writing as the reader changes things (debounced) ----
    const timersByDoc = new Map();
    function schedule(meta, delay) {
      const at = now();
      const entry = timersByDoc.get(meta.docId) || { first: at, delay, meta };
      entry.meta = meta;
      // A true debounce: each change pushes the write back (by the shortest
      // delay waiting for this document), but never past MAX_WAIT after the first.
      entry.delay = Math.min(entry.delay, delay);
      const due = Math.min(at + entry.delay, entry.first + MAX_WAIT);
      timers.clearTimeout(entry.timer);
      entry.due = due;
      entry.timer = timers.setTimeout(() => run(meta.docId), Math.max(0, due - at));
      timersByDoc.set(meta.docId, entry);
    }
    function run(docId) {
      const entry = timersByDoc.get(docId);
      if (!entry) return Promise.resolve();
      timers.clearTimeout(entry.timer);
      timersByDoc.delete(docId);
      return syncDoc(entry.meta).catch(() => {});
    }
    // Watch one document: every change to its notes, chat or spot is
    // written to the folder after a short pause.
    function watch(meta) {
      const s = getStore();
      if (!s?.onChange || !meta?.docId) return () => {};
      return s.onChange((store, records) => {
        if (!SYNC_STORES.includes(store) || syncing.has(meta.docId)) return;
        if (!records.some(record => record.docId === meta.docId)) return;
        schedule(meta, DELAY[store]);
      });
    }
    const flush = () => Promise.all([...timersByDoc.keys()].map(run));
    async function flushPending() {
      const waiting = [...pending.values()];
      for (const meta of waiting) await syncDoc(meta).catch(() => {});
    }

    return {
      DELAY, MAX_WAIT, MAX_DEPTH,
      getFolder, setFolder, forgetFolder, chooseFolder, permission, status, allow, onState,
      get state() { return state; },
      get pendingCount() { return pending.size; },
      scan, openFile, keep, syncDoc, syncAll, watch, flush, flushPending,
      fingerprint: source => fingerprint(source, subtle || globalThis.crypto?.subtle),
      kindFor: name => kindFor(name, kinds()), metaFromCard
    };
  }

  return {
    create, fingerprint, safeName, safeFileName, docFileName, kindFor, cleanPath, reconcile, sameContent,
    combineNotes, combineChats, noteMarkdown, plainText, DB_NAME, FOLDERS, SYNC_STORES, EDGE, CHUNK
  };
});
