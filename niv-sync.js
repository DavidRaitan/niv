// @ts-check
// Niv's sync engine (v1.14): keeps each document's notes (quotes live inside
// them), Ask chats and reading spot the same on every device, through any
// "sync target" that can list, read, write and remove small JSON files.
// The engine never knows where those files live. Targets:
//   - the library folder (niv-library.js; inside Google Drive, iCloud Drive
//     or Dropbox, the user's own sync app carries it) - built in 1.14;
//   - later: Google Drive appDataFolder (chrome.identity) and Apple CloudKit
//     (the iPhone/iPad app) - each a drop-in target with the same 4 calls.
// With no target nothing here runs; Niv's IndexedDB store stays the source
// every page reads from, so sync is never needed to read.
//
// Target interface (paths are "/"-separated, relative to the target):
//   id                     a short name; sync bases are kept per target
//   list(prefix)  -> [path]  every file whose path starts with prefix
//   read(path)    -> object | null (missing); throws { code: "unreadable" }
//                    for a file that is not valid JSON (half-synced)
//   write(path, data), remove(path)
//   available()   -> bool   optional: false = not usable now (no permission)
//   writeText(path, text)   optional: readable copies (notes as Markdown)
// Any call may throw { code: "permission" }: the user must allow access
// again; the document waits in `pending` until flushPending().
//
// One small file per document, keyed by its content fingerprint:
//   state/<fp>.json = { app: "niv", kind: "doc-state", format: 2, minor: 1,
//     fp, title, file, path, size, url (web address, so another device can
//     fetch the book again without uploading it), openedAt, savedAt, readable,
//     records: { notes, chats, positions, highlights } }
// Format rules (project-docs/data-model.md): `format` is the major. A file
// with the major this version knows is read and written; anything this
// version does not know in it (top-level fields, records of other stores,
// fields inside records and items) is written back untouched. A file with a
// newer major is read only: its records are merged in here, the file is
// never written over. minor 1 (Niv 1.15) added records.highlights.
//   notes/<title>.md   (targets with writeText) the note, readable
// Records keep their ids, updatedAt and tombstones (deleted: true); in the
// file every id is "fp:<fingerprint>", so devices with different local ids
// meet on the same record. Books themselves are never part of the state.
//
// Fingerprint: "f1-" + the first 32 hex digits of SHA-256(size as 8 bytes
// little-endian ‖ first 64 KB ‖ last 64 KB). Same bytes = same fingerprint on
// any device, whatever the file is called; it reads two slices, never the file.
//
// Merging (per record, three-way): the target's copy and the local copy are
// compared with the version both had at the last sync on this device (the
// "base", kept per target). Only one side changed: that side wins, tombstones
// included. Both changed: a note keeps both texts (the newer first, then the
// other under "Another version of this note"), a chat keeps every message, a
// deleted-vs-edited note keeps the edit; reading spots take the newer. A
// sync app's conflict copies ("<fp> (1).json") are merged in and removed.
// A file that cannot be parsed is never written over.
//
// Cost: notes and chats are written 1.5 s after the last change (at most 15 s
// after the first); a reading spot at most every 30 s, and at once when the
// reader is hidden or closed (flush()).
/** @typedef {import("./types/records").SyncTarget} SyncTarget */
/** @typedef {import("./types/records").StateFile} StateFile */
/** @typedef {import("./types/records").NoteRecord} NoteRecord */
/** @typedef {import("./types/records").ChatRecord} ChatRecord */
/**
 * @typedef {object} SyncOptions
 * @property {SyncTarget} target
 * @property {object | (() => object)} store NivStore, or a function giving it
 * @property {{ get(key: string): any, set(key: string, value: number): any }} base the last synced times, per target
 * @property {() => number} [now]
 * @property {{ setTimeout: Function, clearTimeout: Function }} [timers]
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.NivSync = api;
})(globalThis, function () {
  "use strict";
  const STORES = ["notes", "chats", "positions", "highlights"];
  const FORMAT = 2;                  // major: files with a newer one are never written
  const MINOR = 1;                   // 1.15: records.highlights
  // Record fields this version knows; others are carried along untouched.
  const KNOWN_RECORD = new Set(["id", "docId", "updatedAt", "deleted", "deviceId", "html", "text", "messages", "offset", "length", "title", "items"]);
  const EDGE = 64 * 1024;            // fingerprint: first and last 64 KB
  const DELAY = { notes: 1500, chats: 1500 };
  const MAX_WAIT = 15000;            // notes being typed still go out this often
  const SPOT_EVERY = 30000;          // reading spots: at most this often
  const STATE_DIR = "state/";
  const READABLE_DIR = "notes/";

  const time = value => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);
  const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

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

  // Highlights and chapter summaries as Markdown (niv-highlights.js when
  // loaded; a plain list otherwise).
  function highlightsMarkdown(record) {
    const H = typeof module === "object" && module.exports && typeof require === "function" ? require("./niv-highlights.js") : globalThis.NivHighlights;
    if (H?.recordMarkdown) return H.recordMarkdown(record);
    return (record.items || []).filter(item => !item.deleted && item.kind === "highlight").map(item => `> ${String(item.text || "").replace(/\s+/g, " ")}`).join("\n\n");
  }

  // Equal content, ignoring ids (local and folder ids differ) and times.
  function sameContent(a, b) {
    if (!a || !b) return !a && !b;
    const strip = ({ id, docId, updatedAt, deviceId, ...rest }) => ({ ...rest, deleted: !!rest.deleted });
    return stable(strip(a)) === stable(strip(b));
  }
  function stable(value) {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
    return JSON.stringify(value ?? null);
  }
  const sameRecord = (a, b) => !!a && !!b && time(a.updatedAt) === time(b.updatedAt) && sameContent(a, b);

  // Both sides changed one note: keep both texts, the newer first.
  /** @param {NoteRecord} a @param {NoteRecord} b @param {number} stamp @returns {NoteRecord} */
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
  /** @param {ChatRecord} a @param {ChatRecord} b @param {number} stamp @returns {ChatRecord} */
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
  // Records newer first: time, then the writer's deviceId (so two devices
  // that saved in the same millisecond still pick the same winner).
  const isNewer = (a, b) => time(a.updatedAt) !== time(b.updatedAt) ? time(a.updatedAt) > time(b.updatedAt)
    : String(a.deviceId || "") > String(b.deviceId || "");
  const storeModule = () => (typeof module === "object" && module.exports && typeof require === "function") ? require("./niv-store.js") : globalThis.NivStore;
  function reconcile(store, local, remote, base, now = Date.now()) {
    if (!remote) return local ? { record: local, from: "local" } : null;
    if (!local) return { record: remote, from: "remote" };
    const lt = time(local.updatedAt), rt = time(remote.updatedAt);
    if (lt === rt && sameContent(local, remote)) return { record: local, from: "same" };
    // Highlights: items merge one by one whichever side changed (tombstones
    // are items, so nothing comes back); both-changed notes keep both texts.
    if (store === "highlights" && !local.deleted && !remote.deleted) {
      const both = storeModule().combineRecords(local, remote, base, Math.max(lt, rt));
      if (sameContent(both, remote)) return { record: remote, from: "remote" };
      if (sameContent(both, local)) return { record: local, from: "local" };
      return { record: { ...both, updatedAt: Math.max(now, lt + 1, rt + 1) }, from: "both" };
    }
    const localChanged = lt !== time(base), remoteChanged = rt !== time(base);
    if (!remoteChanged) return { record: local, from: "local" };
    if (!localChanged) return { record: remote, from: "remote" };
    const stamp = Math.max(now, lt + 1, rt + 1);
    if (store === "notes") return { record: combineNotes(local, remote, stamp), from: "both", conflict: true };
    if (store === "chats") return { record: combineChats(local, remote, stamp), from: "both", conflict: true };
    return isNewer(remote, local) ? { record: remote, from: "remote" } : { record: local, from: "local" };
  }

  const portable = (record, fp) => record && ({ ...record, id: `fp:${fp}`, docId: `fp:${fp}` });
  const validRecord = record => !!record && typeof record === "object" && time(record.updatedAt) > 0;
  const validState = data => !!data && data.app === "niv" && (data.kind == null || data.kind === "doc-state")
    && Number.isInteger(data.format) && data.format >= 2 && typeof data.fp === "string"
    && !!data.records && typeof data.records === "object";
  // A later Niv's file: read it, never write it.
  const newerFormat = data => validState(data) && data.format > FORMAT;
  // The record as written: this version's record plus the fields it does
  // not know from the file's copy (a newer Niv's additions).
  function withUnknown(record, old) {
    if (!record || record.deleted || !old || old.deleted) return record;
    let out = record;
    for (const key of Object.keys(old)) if (!KNOWN_RECORD.has(key) && !(key in record)) out = { ...out, [key]: old[key] };
    return out;
  }
  const statePath = fp => `${STATE_DIR}${fp}.json`;
  // "state/<fp>.json" and a sync app's copies of it ("state/<fp> (1).json",
  // "state/<fp> 2.json"...) -> fp.
  const fpOfPath = path => {
    const name = String(path).startsWith(STATE_DIR) ? String(path).slice(STATE_DIR.length) : "";
    const match = name.match(/^(f\d+-[0-9a-f]+)(?:[ _~-].*)?\.json$/i);
    return match ? match[1] : "";
  };
  const webUrl = url => (/^https?:\/\//i.test(String(url || "")) ? String(url) : "");
  const isBlocked = error => error?.code === "permission";

  // ---- The engine ----
  // target: see the interface above. store: NivStore (or a function giving
  // it). base: { get(key) -> number | undefined, set(key, number) }.
  /** @param {SyncOptions} options */
  function createSync({ target, store: storeRef, base, now = Date.now, timers = globalThis }) {
    if (!target || !base) throw new Error("A sync target and a base store are needed.");
    const getStore = () => (typeof storeRef === "function" ? storeRef() : storeRef);
    const pending = new Map();        // docId -> meta, waiting for the target
    const baseKey = (store, id) => `${target.id}|${store}|${id}`;
    // Records this engine itself just put in the store (not the reader's
    // changes): "store|id|updatedAt".
    const ownWrites = new Set();

    async function localRecord(store, docId) {
      const s = getStore();
      if (store !== "positions") return s.get(store, docId, { includeDeleted: true });
      const all = (await s.list("positions", { includeDeleted: true })).filter(record => record.docId === docId);
      return all.sort((a, b) => time(b.updatedAt) - time(a.updatedAt))[0] || null;
    }

    async function readEntry(path) {
      try {
        const data = await target.read(path);
        if (data == null) return null;
        return validState(data) ? { path, data, ...(newerFormat(data) && { newer: true }) } : { path, unreadable: true };
      } catch (error) {
        if (isBlocked(error)) throw error;
        return { path, unreadable: true };
      }
    }
    // A cache shared by one syncAll run: every state file read once.
    function newCache() {
      const files = new Map();
      return { files, paths: fp => [...files.keys()].filter(path => fpOfPath(path) === fp) };
    }

    async function readableName(meta, state) {
      if (state?.readable) return state.readable;
      // A title that is only the file name loses its extension ("Garden.md"
      // gives notes/Garden.md, not Garden.md.md).
      const named = meta.title && meta.title !== meta.file ? meta.title
        : String(meta.file || meta.title || "").replace(/\.[A-Za-z0-9]{1,10}$/, "");
      const safe = safeName(named || meta.title || meta.file);
      const plain = `${READABLE_DIR}${safe}.md`;
      const taken = await target.list(`${READABLE_DIR}${safe}`).catch(error => { if (isBlocked(error)) throw error; return []; });
      return taken.includes(plain) ? `${READABLE_DIR}${safe} ~${meta.fp.replace(/^f\d+-/, "").slice(0, 6)}.md` : plain;
    }
    // The readable copy: the note, then the highlights and chapter summaries.
    function markdownFor(meta, record, marks) {
      const note = record && !record.deleted ? noteMarkdown(record.html || escapeHtml(record.text || "")) : "";
      const hl = marks && !marks.deleted ? highlightsMarkdown(marks) : "";
      const at = Math.max(time(record?.updatedAt), time(marks?.updatedAt)) || now();
      const when = new Date(at).toISOString().slice(0, 16).replace("T", " ");
      return `# ${meta.title || meta.file || "Notes"}\n\n${[note, hl].filter(Boolean).join("\n\n")}\n\n---\nNotes kept by Niv · ${when}${meta.path ? ` · ${meta.path}` : ""}\n`;
    }
    function stateFor(meta, old, records, readable) {
      const pick = (key, fallback) => (meta[key] != null && meta[key] !== "" ? meta[key] : old?.[key] ?? fallback);
      const out = {
        // What this version does not know stays as it was.
        ...(old || {}),
        app: "niv", kind: "doc-state", format: FORMAT, minor: Math.max(MINOR, Number(old?.format === FORMAT ? old?.minor : 0) || 0), fp: meta.fp,
        title: pick("title", ""), file: pick("file", ""), path: pick("path", ""), size: pick("size", null),
        url: webUrl(meta.url) || old?.url || "",
        openedAt: Math.max(time(meta.openedAt), time(old?.openedAt)) || null,
        savedAt: new Date(now()).toISOString(),
        readable: readable || old?.readable || "",
        records: { ...(old?.records && typeof old.records === "object" ? old.records : {}) }
      };
      for (const store of STORES) if (records[store]) out.records[store] = withUnknown(portable(records[store], meta.fp), old?.records?.[store]);
      return out;
    }

    // Merge one document between the store and the target, then write the
    // target's copy if it is behind. Returns { local: [stores updated here],
    // written, conflicts } or { skipped }.
    const syncing = new Set();
    /** @param {any} meta @param {{ cache?: { files: Map<string, any>, paths(fp: string): string[] } }} [options] */
    async function syncDoc(meta, { cache } = {}) {
      if (!meta?.docId || !meta.fp) return { skipped: "no-fingerprint" };
      const result = { local: [], written: false, conflicts: 0 };
      syncing.add(meta.docId);
      try {
        if (target.available && !(await target.available())) {
          pending.set(meta.docId, meta);
          return { ...result, skipped: "unavailable" };
        }
        const s = getStore();
        const main = statePath(meta.fp);
        const paths = cache ? cache.paths(meta.fp) : (await target.list(`${STATE_DIR}${meta.fp}`)).filter(path => fpOfPath(path) === meta.fp);
        const files = [];
        for (const path of paths) {
          const entry = cache?.files.has(path) ? cache.files.get(path) : await readEntry(path);
          if (entry) files.push(entry);
        }
        const mainFile = files.find(file => file.path === main) || null;
        const copies = files.filter(file => file.path !== main && file.data);
        const finals = {}, there = mainFile?.data?.records || {};
        let behind = copies.some(copy => !copy.newer), notesNew = false;
        // A later Niv's file, or one that cannot be read: never written over.
        const keepFile = !!(mainFile?.unreadable || mainFile?.newer);
        for (const store of STORES) {
          const local = await localRecord(store, meta.docId);
          const localId = local?.id ?? (store === "positions" ? `${meta.docId}|niv-folder` : meta.docId);
          const known = await base.get(baseKey(store, localId));
          // The main file's record, with any conflict copies folded in.
          let remote = validRecord(there[store]) ? there[store] : null;
          for (const copy of copies) {
            const record = copy.data.records[store];
            if (!validRecord(record)) continue;
            remote = remote ? reconcile(store, remote, record, undefined, now()).record : record;
          }
          const out = reconcile(store, local, remote, known, now());
          if (!out) continue;
          let final = out.record;
          // The target's version wins but carries an older clock (the other
          // device's clock was behind): give it a time that wins here too.
          if (out.from === "remote" && local && time(final.updatedAt) <= time(local.updatedAt)) {
            final = { ...final, updatedAt: Math.max(now(), time(local.updatedAt) + 1) };
          }
          if (out.conflict) result.conflicts++;
          if (!local || !sameRecord(local, final)) {
            const record = { ...final, id: localId, docId: meta.docId };
            ownWrites.add(`${store}|${localId}|${time(record.updatedAt)}`);
            await s.merge(store, [record]);
            result.local.push(store);
            if (store === "notes" || store === "highlights") notesNew = true;
          }
          finals[store] = final;
          const fileHas = validRecord(there[store]) ? there[store] : null;
          // A tombstone the target never had a record for: nothing to tell.
          if (fileHas ? !sameRecord(fileHas, final) : !final.deleted) {
            behind = true;
            if (store === "notes" || store === "highlights") notesNew = true;
          }
        }
        let readable = mainFile?.data?.readable || "";
        const liveMarks = finals.highlights && !finals.highlights.deleted && (finals.highlights.items || []).some(item => !item.deleted && (item.kind === "highlight" || item.kind === "summary"));
        const liveNote = (finals.notes && !finals.notes.deleted) || liveMarks;
        if (behind && !keepFile) {
          if (target.writeText && liveNote && !readable) readable = await readableName(meta, mainFile?.data);
          const data = stateFor(meta, mainFile?.data, finals, readable);
          await target.write(main, data);
          cache?.files.set(main, { path: main, data });
          // Their content is in the main file now (a later Niv's copy stays).
          for (const copy of copies) {
            if (copy.newer) continue;
            await target.remove(copy.path).catch(error => { if (isBlocked(error)) throw error; });
            cache?.files.delete(copy.path);
          }
          result.written = true;
        }
        // The readable copy follows the note, whichever side it came from.
        if (target.writeText && notesNew && (finals.notes || finals.highlights) && !keepFile) {
          if (!liveNote) { if (readable) await target.remove(readable).catch(error => { if (isBlocked(error)) throw error; }); }
          else await target.writeText(readable || await readableName(meta, mainFile?.data), markdownFor(meta, finals.notes, finals.highlights));
        }
        for (const store of Object.keys(finals)) {
          const localId = (await localRecord(store, meta.docId))?.id;
          if (localId) await base.set(baseKey(store, localId), time(finals[store].updatedAt));
        }
        pending.delete(meta.docId);
        return result;
      } catch (error) {
        if (isBlocked(error)) { pending.set(meta.docId, meta); return { ...result, skipped: "needs-permission" }; }
        throw error;
      } finally {
        syncing.delete(meta.docId);
      }
    }

    // The library page: read every state file once, merge each into every
    // local document with the same fingerprint, write out local notes the
    // target lacks, and return what the target knows per fingerprint.
    /** @param {{ onYield?: () => any }} [options] */
    async function syncAll({ onYield } = {}) {
      if (target.available && !(await target.available())) return { known: new Map(), conflicts: 0, docs: 0, skipped: "unavailable" };
      const cache = newCache();
      const paths = (await target.list(STATE_DIR)).filter(fpOfPath);
      let count = 0;
      for (const path of paths) {
        const entry = await readEntry(path);
        if (entry) cache.files.set(path, entry);
        if (++count % 20 === 0) await onYield?.();
      }
      const docs = (await getStore().list("docs")).filter(doc => doc.fp);
      let conflicts = 0;
      count = 0;
      for (const card of docs) {
        const out = await syncDoc(metaFromCard(card), { cache });
        conflicts += out.conflicts || 0;
        if (++count % 20 === 0) await onYield?.();
      }
      return { known: knownFrom(cache), conflicts, docs: docs.length };
    }
    const metaFromCard = card => ({ docId: card.id, fp: card.fp, title: card.title, file: card.file, path: card.lib,
      size: card.size, url: card.url, openedAt: card.openedAt });
    // fp -> { fp, title, file, path, size, url, openedAt, note (has text?), spot { offset, length } }
    function knownFrom(cache) {
      const known = new Map();
      for (const { data } of cache.files.values()) {
        if (!data) continue;
        const entry = known.get(data.fp) || { fp: data.fp };
        for (const key of ["title", "file", "path", "size", "url", "openedAt"]) if (data[key] != null && data[key] !== "" && entry[key] == null) entry[key] = data[key];
        const { notes, positions } = data.records;
        if (notes && !notes.deleted && plainText(notes.html || notes.text)) entry.note = true;
        if (positions && !positions.deleted && Number.isFinite(positions.offset)
          && (!entry.spot || time(positions.updatedAt) > time(entry.spot.updatedAt))) entry.spot = positions;
        known.set(data.fp, entry);
      }
      return known;
    }

    // ---- Writing as the reader changes things ----
    const timersByDoc = new Map();
    function schedule(meta, store) {
      const at = now();
      let entry = timersByDoc.get(meta.docId);
      if (!entry) timersByDoc.set(meta.docId, entry = { meta, noteFirst: 0, noteDue: Infinity, spotDue: Infinity });
      entry.meta = meta;
      if (store === "positions") {
        // A spot changes every few seconds while listening: at most every 30 s.
        if (entry.spotDue === Infinity) entry.spotDue = at + SPOT_EVERY;
      } else {
        // Typing: 1.5 s after the last change, but never later than 15 s after the first.
        if (!entry.noteFirst) entry.noteFirst = at;
        entry.noteDue = Math.min(at + (DELAY[store] || DELAY.notes), entry.noteFirst + MAX_WAIT);
      }
      const due = Math.min(entry.noteDue, entry.spotDue);
      timers.clearTimeout(entry.timer);
      entry.timer = timers.setTimeout(() => run(meta.docId), Math.max(0, due - at));
    }
    function run(docId) {
      const entry = timersByDoc.get(docId);
      if (!entry) return Promise.resolve();
      timers.clearTimeout(entry.timer);
      timersByDoc.delete(docId);
      return syncDoc(entry.meta).catch(() => {});
    }
    // Watch one document: its notes, chat and spot go to the target after a
    // pause. Returns a function that stops watching.
    function watch(meta) {
      const s = getStore();
      if (!s?.onChange || !meta?.docId) return () => {};
      return s.onChange((store, records) => {
        if (!STORES.includes(store)) return;
        const mine = records.filter(record => record.docId === meta.docId
          && !ownWrites.delete(`${store}|${record.id}|${time(record.updatedAt)}`));
        if (mine.length) schedule(meta, store);
      });
    }
    // Write everything waiting now (the reader is hidden or closing).
    const flush = () => Promise.all([...timersByDoc.keys()].map(run));
    async function flushPending() {
      for (const meta of [...pending.values()]) await syncDoc(meta).catch(() => {});
    }

    return {
      syncDoc, syncAll, watch, flush, flushPending, metaFromCard,
      get pendingCount() { return pending.size; },
      get waiting() { return timersByDoc.size; }
    };
  }

  // An in-memory target: for tests, and the shape every other target copies.
  function memoryTarget(id = "memory", files = new Map()) {
    const control = { blocked: false, writes: [], unreadable: new Set() };
    const guard = () => { if (control.blocked) throw Object.assign(new Error("Access needs the user's OK."), { code: "permission" }); };
    return {
      id, files, control,
      async available() { return !control.blocked; },
      async list(prefix) { guard(); return [...files.keys()].filter(path => path.startsWith(prefix)).sort(); },
      async read(path) {
        guard();
        if (!files.has(path)) return null;
        try { return JSON.parse(files.get(path)); } catch { throw Object.assign(new Error("Not valid JSON"), { code: "unreadable" }); }
      },
      async write(path, data) { guard(); const text = JSON.stringify(data); control.writes.push(path); files.set(path, text); },
      async writeText(path, text) { guard(); control.writes.push(path); files.set(path, text); },
      async remove(path) { guard(); files.delete(path); }
    };
  }

  return {
    createSync, memoryTarget, fingerprint, safeName, noteMarkdown, plainText, reconcile, sameContent, isNewer, validState, newerFormat,
    combineNotes, combineChats, fpOfPath, statePath, STORES, FORMAT, MINOR, EDGE, DELAY, MAX_WAIT, SPOT_EVERY
  };
});
