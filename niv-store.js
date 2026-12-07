// @ts-check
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
// offset), files (docId, Blob of a local file the user opened) and, since
// 1.15, highlights (one record per document: { docId, title, items }, every
// item with its own id, updatedAt and tombstone; see niv-highlights.js and
// project-docs/data-model.md). Equal times are broken by the writer's
// deviceId (one per install), so every device picks the same winner.
// Loaded by the readers, Settings and the service worker; node tests require it.
/** @typedef {import("./types/records").BaseRecord} BaseRecord */
/** @typedef {import("./types/records").Item} Item */
/** @typedef {import("./types/records").HighlightsRecord} HighlightsRecord */
/**
 * Four calls by id; IndexedDB by default, any other backend can sit behind it.
 * @typedef {object} StoreBackend
 * @property {(store: string, id: string) => Promise<any>} get
 * @property {(store: string) => Promise<any[]>} list
 * @property {(store: string, records: any[], durability?: "strict" | "relaxed" | "default") => Promise<any>} put
 * @property {(store: string, id: string) => Promise<any>} delete
 */
/**
 * @typedef {object} StoreOptions
 * @property {IDBFactory} [indexedDB]
 * @property {StoreBackend} [backend] instead of IndexedDB (the tests use one in memory)
 * @property {{ get(keys?: any): Promise<any>, set(items: object): Promise<any>, remove(keys: string | string[]): Promise<any> }} [chromeStorage]
 *   chrome.storage.local: the device id and the 1.12 data moved in by migrate()
 * @property {{ storage?: StorageManager }} [navigator] for navigator.storage.persist()
 * @property {() => number} [now]
 * @property {string} [deviceId] fixed device id (tests)
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) { module.exports = api; return; }
  if (!root.indexedDB) return;
  root.NivStore = api.create({ indexedDB: root.indexedDB, chromeStorage: root.chrome?.storage?.local, navigator: root.navigator });
})(globalThis, function () {
  "use strict";
  const DB_NAME = "niv-store";
  const DB_VERSION = 2;
  const STORES = ["docs", "notes", "chats", "positions", "files", "highlights"];
  // What a backup holds (and what Phase 2 syncs first): everything but book files.
  const BACKUP_STORES = ["docs", "notes", "chats", "positions", "highlights"];
  // Stores whose records hold items merged one by one (not last write wins).
  const ITEM_STORES = ["highlights"];
  const DEVICE_KEY = "nivDeviceId";
  // chrome.storage.local keys from before 1.13, moved here once and removed.
  const LEGACY = { notes: "nivNotes", chats: "nivAsk", positions: "ttsResumeSpots" };

  // Notes and chats are kept per reader page and file title, as before 1.13.
  const docIdFor = (loc, title) => `${loc.pathname}${loc.search}|${title}`;
  const titleFromDocId = id => String(id).slice(String(id).indexOf("|") + 1).replace(/ — Niv (?:PDF )?Reader$/, "");
  const escapeHtml = text => String(text).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const textToHtml = text => String(text).split(/\n/).map(line => `<p>${escapeHtml(line) || "<br>"}</p>`).join("");
  const time = value => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);

  // Last write wins: should `incoming` replace `local`? Equal times: the
  // higher deviceId wins, so two devices always agree (no deviceId on both:
  // the local one stays).
  /** @param {BaseRecord | Item | null | undefined} incoming @param {BaseRecord | Item | null | undefined} local */
  function wins(incoming, local) {
    if (!incoming || typeof incoming !== "object" || incoming.id == null || incoming.id === "") return false;
    if (!local) return true;
    const it = time(incoming.updatedAt), lt = time(local.updatedAt);
    if (it !== lt) return it > lt;
    return String(incoming.deviceId || "") > String(local.deviceId || "");
  }
  // The same rule as a comparison: > 0 when a is newer than b.
  const newer = (a, b) => (time(a.updatedAt) - time(b.updatedAt)) || (String(a.deviceId || "") > String(b.deviceId || "") ? 1 : String(a.deviceId || "") < String(b.deviceId || "") ? -1 : 0);

  // ---- Items (highlights): merged one by one ----
  const clean = text => String(text || "").replace(/\s+/g, " ").trim();
  // Same words on the same page = the same highlight (the 1.12.4 rule).
  function keyOf(text, page) {
    const words = String(text || "").normalize("NFC").replace(/[‘’‚‛]/g, "'").replace(/[“”„‟]/g, '"').replace(/\s+/g, " ").trim();
    return words ? `${String(page || "").trim()}|${words}` : "";
  }
  function stable(value) {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
    return JSON.stringify(value ?? null);
  }
  const isLive = item => !!item && !item.deleted;
  // Fields this version knows on an item; anything else came from a newer
  // Niv and is carried along untouched when this version's copy wins.
  const KNOWN_ITEM = new Set(["id", "kind", "updatedAt", "deleted", "deviceId", "createdAt", "text", "key", "page", "label",
    "chapter", "chapterKey", "color", "note", "lang", "review", "anchor", "name"]);
  function carryUnknown(winner, loser) {
    if (!loser || !isLive(winner)) return winner;
    let out = winner;
    for (const key of Object.keys(loser)) if (!KNOWN_ITEM.has(key) && !(key in winner)) out = { ...out, [key]: loser[key] };
    return out;
  }
  const itemTomb = (item, stamp) => ({ id: item.id, kind: item.kind, deleted: true, updatedAt: stamp,
    ...(item.deviceId ? { deviceId: item.deviceId } : {}), ...(item.key ? { key: item.key } : {}), ...(item.chapterKey ? { chapterKey: item.chapterKey } : {}) });
  // Union by id; the newer item wins (ties by deviceId), a tombstone is an
  // item too. `base` = the record's time at the last sync on this device:
  // when both sides changed one highlight's note (or summary) since then,
  // it keeps both texts. The same words on the same page under two ids
  // (made on two devices) become one: the older id stays, the other turns
  // into a tombstone. Commutative, and running it twice changes nothing.
  /**
   * @param {Item[]} [local]
   * @param {Item[]} [remote]
   * @param {number | null} [base]
   * @returns {Item[]}
   */
  function combineItems(local = [], remote = [], base) {
    const byId = new Map();
    for (const item of local) if (item?.id) byId.set(item.id, item);
    for (const item of remote) {
      if (!item?.id) continue;
      const mine = byId.get(item.id);
      if (!mine) { byId.set(item.id, item); continue; }
      let order = newer(item, mine);
      if (!order) { const a = stable(item), b = stable(mine); order = a === b ? 0 : a > b ? 1 : -1; }
      if (!order) continue;
      const [win, lose] = order > 0 ? [item, mine] : [mine, item];
      let winner = carryUnknown(win, lose);
      const bothChanged = base != null && time(mine.updatedAt) > time(base) && time(item.updatedAt) > time(base);
      if (bothChanged && isLive(win) && isLive(lose)) {
        const field = win.kind === "summary" ? "text" : "note";
        const a = clean(win[field]), b = clean(lose[field]);
        if (a && b && !a.includes(b) && !b.includes(a)) winner = { ...winner, [field]: `${win[field]}\n\n${lose[field]}` };
      }
      byId.set(item.id, winner);
    }
    const firstByKey = new Map();
    const ordered = [...byId.values()].sort((a, b) => time(a.createdAt) - time(b.createdAt) || String(a.id).localeCompare(String(b.id)));
    for (const item of ordered) {
      if (item.kind !== "highlight" || !isLive(item)) continue;
      const key = item.key || keyOf(item.text, item.page);
      const first = firstByKey.get(key);
      if (!first) { firstByKey.set(key, item.id); continue; }
      const keeper = byId.get(first);
      const stamp = Math.max(time(keeper.updatedAt), time(item.updatedAt));
      const notes = [keeper.note, item.note].map(clean);
      const note = notes[0] && notes[1] && !notes[0].includes(notes[1]) && !notes[1].includes(notes[0])
        ? `${keeper.note}\n\n${item.note}` : (notes[0].length >= notes[1].length ? keeper.note : item.note) || "";
      const latest = newer(item, keeper) > 0 ? item : keeper;
      byId.set(first, { ...keeper, color: latest.color, note, review: keeper.review || item.review, updatedAt: stamp });
      byId.set(item.id, itemTomb(item, stamp));
    }
    return [...byId.values()];
  }
  // Two whole records (sync, restore): items combined, the newer record's
  // other fields, unknown fields of the older one carried along.
  /**
   * @param {HighlightsRecord | null | undefined} local
   * @param {HighlightsRecord | null | undefined} remote
   * @param {number | null} [base]
   * @param {number} [stamp]
   * @returns {HighlightsRecord | null | undefined}
   */
  function combineRecords(local, remote, base, stamp) {
    if (!remote) return local;
    if (!local) return remote;
    const [win, lose] = newer(remote, local) > 0 ? [remote, local] : [local, remote];
    const items = combineItems(local.items || [], remote.items || [], base);
    const out = { ...lose, ...win, items, deleted: false, updatedAt: Math.max(time(local.updatedAt), time(remote.updatedAt), time(stamp)) };
    if (win.deleted && lose.deleted) return { ...win };
    return out;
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

  /** @param {StoreOptions} [options] */
  function create({ indexedDB, backend, chromeStorage, navigator, now = Date.now, deviceId } = {}) {
    const db = backend || idbBackend(indexedDB);
    // One id per install, made once (chrome.storage.local nivDeviceId).
    let devicing = null;
    const device = () => devicing || (devicing = (async () => {
      if (deviceId) return deviceId;
      const made = `d${Math.floor(now()).toString(36)}${Math.random().toString(36).slice(2, 10)}`;
      try {
        const saved = chromeStorage?.get ? (await chromeStorage.get(DEVICE_KEY))[DEVICE_KEY] : "";
        if (saved) return saved;
        if (chromeStorage?.set) await chromeStorage.set({ [DEVICE_KEY]: made });
      } catch {}
      return made;
    })());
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
      const saved = { ...record, deleted: false, updatedAt: now(), deviceId: await device() };
      await db.put(store, [saved]);
      emit(store, [saved]);
      return saved;
    }
    // Tombstone: the record's content goes, its id and time stay.
    async function remove(store, id) {
      const local = await db.get(store, id);
      if (!local || local.deleted) return null;
      const tomb = { id, deleted: true, updatedAt: now(), deviceId: await device(), ...(local.docId && { docId: local.docId }) };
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
        // Highlights: both copies' items are kept (item by item), whichever record is newer.
        if (ITEM_STORES.includes(store) && mine && record?.id != null && !record.deleted && !mine.deleted) {
          const both = combineRecords(mine, record);
          if (stable(both) === stable(mine)) continue;
          winners.push(both);
          local.set(both.id, both);
          updated++;
          continue;
        }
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
      STORES, BACKUP_STORES, LEGACY, wins, docIdFor, titleFromDocId, textToHtml, combineItems, combineRecords, keyOf,
      get, list, put, remove, merge, onChange, recordOpen, keepFile, migrate, backup, restore, persist, ready, deviceId: device
    };
  }

  return { create, idbBackend, wins, newer, docIdFor, titleFromDocId, textToHtml, combineItems, combineRecords, keyOf, stable,
    STORES, BACKUP_STORES, ITEM_STORES, LEGACY, DB_NAME };
});
