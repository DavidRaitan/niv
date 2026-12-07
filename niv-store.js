// Niv's local store: notes, Ask chats, reading spots and the reading library,
// kept in IndexedDB on this device with no count limit (Phase 1 of the
// next-level plan, 2026-12-07). Phase 2 syncs it to the user's own cloud.
//
// Rules that make sync simple later:
// - every record has a stable `id` and `updatedAt` (ms); a newer record wins
//   (last write wins per record, a tie keeps what is already here);
// - a delete is a tombstone { id, deleted: true, updatedAt }, never a gap;
// - the backend is four calls (get, list, put, delete by id), so another
//   backend (a library folder on disk, a cloud folder) can sit behind it.
//
// Stores: docs (id, title, kind, size, fingerprint, url, addedAt, openedAt),
// notes (docId, html, text; quotes live inside the note as blockquotes),
// chats (docId, messages), positions (id = the reader's resume key, docId,
// offset) and files (docId, Blob of a local file the user opened).
// Loaded by the readers, Settings and the service worker; node tests require it.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) { module.exports = api; return; }
  if (!root.indexedDB) return;
  root.NivStore = api.create({ indexedDB: root.indexedDB, chromeStorage: root.chrome?.storage?.local, navigator: root.navigator });
})(globalThis, function () {
  "use strict";
  const DB_NAME = "niv-store";
  const DB_VERSION = 1;
  const STORES = ["docs", "notes", "chats", "positions", "files"];
  // What a backup holds (and what Phase 2 syncs first): everything but book files.
  const BACKUP_STORES = ["docs", "notes", "chats", "positions"];
  // chrome.storage.local keys from before 1.13, moved here once and removed.
  const LEGACY = { notes: "nivNotes", chats: "nivAsk", positions: "ttsResumeSpots" };

  // Notes and chats are kept per reader page and file title, as before 1.13.
  const docIdFor = (loc, title) => `${loc.pathname}${loc.search}|${title}`;
  const titleFromDocId = id => String(id).slice(String(id).indexOf("|") + 1).replace(/ — Niv (?:PDF )?Reader$/, "");
  const escapeHtml = text => String(text).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const textToHtml = text => String(text).split(/\n/).map(line => `<p>${escapeHtml(line) || "<br>"}</p>`).join("");
  const time = value => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);

  // Last write wins: should `incoming` replace `local`?
  function wins(incoming, local) {
    if (!incoming || typeof incoming !== "object" || incoming.id == null || incoming.id === "") return false;
    if (!local) return true;
    return time(incoming.updatedAt) > time(local.updatedAt);
  }

  function idbBackend(idb, name = DB_NAME) {
    let opening = null;
    const open = () => opening || (opening = new Promise((resolve, reject) => {
      const request = idb.open(name, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const store of STORES) if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath: "id" });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = null; };
        db.onclose = () => { opening = null; };
        resolve(db);
      };
      request.onerror = () => { opening = null; reject(request.error || new Error("Could not open Niv's store")); };
    }));
    async function run(store, mode, work, durability) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = durability ? db.transaction(store, mode, { durability }) : db.transaction(store, mode);
        let result;
        work(tx.objectStore(store), value => { result = value; });
        tx.oncomplete = () => resolve(result);
        tx.onerror = tx.onabort = () => reject(tx.error || new Error("Niv's store could not save"));
      });
    }
    return {
      get: (store, id) => run(store, "readonly", (os, done) => { const r = os.get(id); r.onsuccess = () => done(r.result ?? null); }),
      list: store => run(store, "readonly", (os, done) => { const r = os.getAll(); r.onsuccess = () => done(r.result || []); }),
      // One transaction for any number of records; "strict" waits for the disk.
      put: (store, records, durability) => run(store, "readwrite", os => { for (const record of records) os.put(record); }, durability),
      delete: (store, id) => run(store, "readwrite", os => { os.delete(id); })
    };
  }

  function create({ indexedDB, backend, chromeStorage, navigator, now = Date.now } = {}) {
    const db = backend || idbBackend(indexedDB);
    const live = record => (record && !record.deleted ? record : null);

    // Who wants to know when records change (the library folder writes notes
    // next to the books). Listeners get (store, records) after the write.
    const listeners = new Set();
    const onChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };
    const emit = (store, records) => { for (const fn of listeners) { try { fn(store, records); } catch {} } };

    const get = async (store, id, { includeDeleted = false } = {}) => {
      const record = await db.get(store, id);
      return includeDeleted ? record || null : live(record);
    };
    const list = async (store, { includeDeleted = false } = {}) => {
      const all = await db.list(store);
      return includeDeleted ? all : all.filter(record => !record.deleted);
    };
    async function put(store, record) {
      if (!record || record.id == null || record.id === "") throw new Error("A record needs an id");
      const saved = { ...record, deleted: false, updatedAt: now() };
      await db.put(store, [saved]);
      emit(store, [saved]);
      return saved;
    }
    // Tombstone: the record's content goes, its id and time stay.
    async function remove(store, id) {
      const local = await db.get(store, id);
      if (!local || local.deleted) return null;
      const tomb = { id, deleted: true, updatedAt: now(), ...(local.docId && { docId: local.docId }) };
      await db.put(store, [tomb]);
      emit(store, [tomb]);
      return tomb;
    }
    // Last write wins, per record, in one transaction. Records keep their own time.
    async function merge(store, incoming, durability) {
      const local = new Map((await db.list(store)).map(record => [record.id, record]));
      const winners = [];
      let added = 0, updated = 0;
      for (const record of incoming) {
        const mine = local.get(record?.id);
        if (!wins(record, mine)) continue;
        const saved = { ...record, deleted: !!record.deleted, updatedAt: time(record.updatedAt) };
        winners.push(saved);
        local.set(saved.id, saved);
        mine ? updated++ : added++;
      }
      if (winners.length) { await db.put(store, winners, durability); emit(store, winners); }
      return { added, updated, kept: incoming.length - added - updated };
    }

    // A reader opened a document: keep its library card current.
    async function recordOpen(meta) {
      if (!meta?.id) return null;
      const local = await db.get("docs", meta.id);
      const clean = Object.fromEntries(Object.entries(meta).filter(([, value]) => value !== undefined && value !== ""));
      const at = now();
      return put("docs", { addedAt: at, ...(live(local) || {}), ...clean, openedAt: at });
    }
    // The original bytes of a local file, so the library can open it again.
    async function keepFile(docId, blob, type = "") {
      if (!docId || !blob) return false;
      const local = live(await db.get("files", docId));
      if (local?.blob && local.size === blob.size) return false;
      await put("files", { id: docId, docId, blob, size: blob.size, type: type || blob.type || "" });
      return true;
    }

    // ---- Moving pre-1.13 data out of chrome.storage.local ----
    function legacyRecords(values) {
      const out = { docs: new Map(), notes: [], chats: [], positions: [] };
      const card = (id, at) => {
        const doc = out.docs.get(id) || { id, title: titleFromDocId(id), addedAt: at, openedAt: at, updatedAt: at };
        doc.addedAt = Math.min(doc.addedAt, at);
        doc.openedAt = Math.max(doc.openedAt, at);
        doc.updatedAt = Math.max(doc.updatedAt, at);
        out.docs.set(id, doc);
      };
      // A missing time counts as the oldest possible, so it never beats real data.
      const entries = value => (value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : []);
      for (const [id, raw] of entries(values[LEGACY.notes])) {
        const value = typeof raw === "string" ? { text: raw } : raw;
        if (!id || !value || typeof value !== "object") continue;
        const text = typeof value.text === "string" ? value.text : "";
        const html = typeof value.html === "string" && value.html.trim() ? value.html : text.trim() ? textToHtml(text) : "";
        if (!html) continue;
        const at = time(value.savedAt) || 1;
        out.notes.push({ id, docId: id, html, text, updatedAt: at, deleted: false });
        card(id, at);
      }
      for (const [id, value] of entries(values[LEGACY.chats])) {
        if (!id || !Array.isArray(value?.messages) || !value.messages.length) continue;
        const at = time(value.savedAt) || 1;
        out.chats.push({ id, docId: id, messages: value.messages, updatedAt: at, deleted: false });
        card(id, at);
      }
      for (const [id, value] of entries(values[LEGACY.positions])) {
        if (!id || !Number.isInteger(value?.offset)) continue;
        out.positions.push({ id, offset: value.offset, updatedAt: time(value.savedAt) || 1, deleted: false });
      }
      return { docs: [...out.docs.values()], notes: out.notes, chats: out.chats, positions: out.positions };
    }
    const content = record => JSON.stringify({ ...record, updatedAt: 0, deleted: !!record.deleted });

    // Copy, check every record is here (or something newer is), then remove
    // the old keys, but only those nobody changed meanwhile. Safe to run again.
    async function migrate(storage = chromeStorage) {
      if (!storage?.get) return { skipped: true };
      const keys = Object.values(LEGACY);
      const before = await storage.get(keys);
      const present = keys.filter(key => before[key] != null);
      if (!present.length) return { moved: 0, removed: [] };
      const plan = legacyRecords(before);
      const report = { moved: 0, removed: [], counts: {} };
      for (const store of Object.keys(plan)) {
        await merge(store, plan[store], "strict");
        const here = new Map((await db.list(store)).map(record => [record.id, record]));
        const missing = plan[store].filter(record => {
          const mine = here.get(record.id);
          return !mine || time(mine.updatedAt) < time(record.updatedAt) ||
            (time(mine.updatedAt) === time(record.updatedAt) && content(mine) !== content(record));
        });
        if (missing.length) return { ...report, error: `${missing.length} ${store} not copied`, removed: [] };
        report.counts[store] = plan[store].length;
        if (store !== "docs") report.moved += plan[store].length;
      }
      const after = await storage.get(present);
      const unchanged = present.filter(key => JSON.stringify(after[key]) === JSON.stringify(before[key]));
      if (unchanged.length) await storage.remove(unchanged);
      report.removed = unchanged;
      return report;
    }

    // ---- Backup file: one JSON with notes, chats, positions and the library list ----
    async function backup() {
      const stores = {};
      for (const store of BACKUP_STORES) stores[store] = await db.list(store);
      return { app: "niv", kind: "backup", format: 1, exportedAt: new Date(now()).toISOString(), stores };
    }
    async function restore(data) {
      if (!data || data.app !== "niv" || data.kind !== "backup" || typeof data.stores !== "object") {
        throw new Error("This is not a Niv backup file.");
      }
      const result = {};
      for (const store of BACKUP_STORES) {
        const records = (Array.isArray(data.stores[store]) ? data.stores[store] : [])
          .filter(record => record && typeof record === "object" && typeof record.id === "string" && record.id && time(record.updatedAt));
        result[store] = await merge(store, records, "strict");
      }
      return result;
    }

    let persisting = null, readying = null;
    // Ask Chrome not to evict Niv's data under storage pressure (pages only;
    // unlimitedStorage in the manifest covers the rest).
    const persist = () => persisting || (persisting = Promise.resolve()
      .then(() => navigator?.storage?.persist ? navigator.storage.persisted().then(done => done || navigator.storage.persist()) : false)
      .catch(() => false));
    // Once per page: persistence asked, old data moved. Never rejects.
    const ready = () => readying || (readying = Promise.all([
      persist(),
      migrate().catch(error => ({ error: String(error?.message || error) }))
    ]).then(([persisted, migration]) => ({ persisted, migration })));

    return {
      STORES, BACKUP_STORES, LEGACY, wins, docIdFor, titleFromDocId, textToHtml,
      get, list, put, remove, merge, onChange, recordOpen, keepFile, migrate, backup, restore, persist, ready
    };
  }

  return { create, idbBackend, wins, docIdFor, titleFromDocId, textToHtml, STORES, BACKUP_STORES, LEGACY, DB_NAME };
});
