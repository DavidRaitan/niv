// @ts-check
// Niv's library folder (v1.14): the user picks one folder on the computer
// once; Niv lists the books and files in it, opens them in its readers,
// copies new ones in ("Keep in my library") and is a sync target for
// niv-sync.js: every document's notes, Ask chats and reading spot go to
// `.niv/state/<fingerprint>.json`, with each note also readable as
// `.niv/notes/<title>.md`. When that folder sits inside Google Drive, iCloud
// Drive or Dropbox, the user's own sync app carries it to their other
// computers: no Niv server, nothing to pay. The books are never renamed,
// moved or deleted; with no folder chosen nothing here runs.
//
// The folder handle is kept in IndexedDB "niv-library" (store "folder");
// Chrome asks the user again after a restart (queryPermission on every use,
// requestPermission only from a click). Per-device sync bases live in the
// same database (store "sync").
/**
 * @typedef {object} LibraryOptions
 * @property {IDBFactory} [indexedDB]
 * @property {object | (() => object)} [store] NivStore, or a function giving it
 * @property {Record<string, string> | (() => Record<string, string>)} [kinds] file extension -> kind
 * @property {((options?: object) => Promise<FileSystemDirectoryHandle>) | null} [picker] showDirectoryPicker
 * @property {typeof fetch | null} [fetch]
 * @property {SubtleCrypto} [subtle]
 * @property {() => number} [now]
 * @property {{ setTimeout: Function, clearTimeout: Function }} [timers]
 */
(function (root, factory) {
  const isNode = typeof module === "object" && module.exports;
  const api = factory(isNode ? require("./niv-sync.js") : root.NivSync);
  if (isNode) { module.exports = api; return; }
  if (!root.indexedDB || !root.NivSync) return;
  root.NivLibrary = api.create({
    indexedDB: root.indexedDB,
    store: () => root.NivStore,
    kinds: () => root.NivFileFormats?.EXTENSION_KINDS,
    picker: typeof root.showDirectoryPicker === "function" ? options => root.showDirectoryPicker(options) : null,
    fetch: typeof root.fetch === "function" ? (input, init) => root.fetch(input, init) : null
  });
})(globalThis, function (Sync) {
  "use strict";
  const DB_NAME = "niv-library";
  const NIV_DIR = ".niv";
  const MAX_DEPTH = 4;               // the chosen folder + 4 levels of subfolders
  const CHUNK = 1024 * 1024;         // copies are written 1 MB at a time
  const FALLBACK_KINDS = {
    pdf: "pdf", epub: "epub", docx: "docx", txt: "text", text: "text", md: "markdown", markdown: "markdown",
    csv: "csv", tsv: "tsv", json: "json", log: "log", srt: "subtitles", vtt: "subtitles"
  };
  const { safeName, fingerprint } = Sync;
  const isNotFound = error => error?.name === "NotFoundError" || error?.name === "TypeMismatchError" || error?.code === "ENOENT";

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


  // ---- The library ----
  /** @param {LibraryOptions} [options] */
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
    let flushWaiting = async () => {};  // set once the sync engine exists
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
      if (answer === "granted") await flushWaiting();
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
    /** @param {{ onBatch?: (files: any[]) => any, batch?: number, maxDepth?: number, signal?: AbortSignal }} [options] */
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
    /** @param {{ name?: string, size?: number, file?: Blob, stream?: ReadableStream, bytes?: Uint8Array, url?: string }} [source] */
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

    // ---- The folder as a sync target (niv-sync.js) ----
    // Paths are relative to .niv: "state/<fp>.json", "notes/<title>.md".
    async function guard(work) {
      try {
        return await work();
      } catch (error) {
        if (lost(error)) throw Object.assign(new Error("Niv needs your OK to open the library folder."), { code: "permission" });
        throw error;
      }
    }
    async function nivDir(dirPath, create) {
      const top = await requireFolder();
      let dir = await top.getDirectoryHandle(NIV_DIR, { create });
      for (const part of dirPath.split("/").filter(Boolean)) dir = await dir.getDirectoryHandle(part, { create });
      return dir;
    }
    const split = path => {
      const cut = path.lastIndexOf("/");
      return [path.slice(0, cut + 1), path.slice(cut + 1)];
    };
    async function writeFileText(path, text) {
      const [dirPath, name] = split(path);
      const handle = await (await nivDir(dirPath, true)).getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      try {
        await writable.write(text);
        await writable.close();
      } catch (error) {
        await writable.abort?.().catch(() => {});
        throw error;
      }
    }
    const folderTarget = {
      id: "folder",
      async available() { return !!(await writableFolder()); },
      list: prefix => guard(async () => {
        const [dirPath, start] = split(prefix);
        let dir;
        try { dir = await nivDir(dirPath, false); } catch (error) { if (isNotFound(error)) return []; throw error; }
        const out = [];
        for await (const [name, handle] of dir.entries()) if (handle.kind === "file" && name.startsWith(start)) out.push(`${dirPath}${name}`);
        return out.sort();
      }),
      read: path => guard(async () => {
        const [dirPath, name] = split(path);
        let text;
        try {
          text = await (await (await nivDir(dirPath, false)).getFileHandle(name)).getFile().then(file => file.text());
        } catch (error) {
          if (isNotFound(error)) return null;
          throw error;
        }
        try { return JSON.parse(text); } catch { throw Object.assign(new Error("Not valid JSON"), { code: "unreadable" }); }
      }),
      write: (path, data) => guard(() => writeFileText(path, JSON.stringify(data, null, 1))),
      writeText: (path, text) => guard(() => writeFileText(path, text)),
      remove: path => guard(async () => {
        const [dirPath, name] = split(path);
        try { await (await nivDir(dirPath, false)).removeEntry(name); } catch (error) { if (!isNotFound(error)) throw error; }
      })
    };
    const sync = Sync.createSync({
      target: folderTarget,
      store: getStore,
      base: {
        get: async key => (await kv.get("sync", key).catch(() => null))?.base,
        set: (key, value) => kv.put("sync", { id: key, base: value })
      },
      now, timers
    });
    flushWaiting = () => sync.flushPending();

    return {
      MAX_DEPTH, target: folderTarget, sync,
      getFolder, setFolder, forgetFolder, chooseFolder, permission, status, allow, onState,
      get state() { return state; },
      get pendingCount() { return sync.pendingCount; },
      scan, openFile, keep,
      syncDoc: sync.syncDoc, syncAll: sync.syncAll, watch: sync.watch, flush: sync.flush, flushPending: sync.flushPending,
      metaFromCard: sync.metaFromCard,
      fingerprint: source => fingerprint(source, subtle || globalThis.crypto?.subtle),
      kindFor: name => kindFor(name, kinds())
    };
  }

  return { create, fingerprint, safeName, safeFileName, kindFor, cleanPath, DB_NAME, CHUNK, MAX_DEPTH };
});
