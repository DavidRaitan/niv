// Niv 1.15 sync: highlights in the per-document state file, and forward
// compatibility. The made-up state files in tests/fixtures/protocol/ are the
// shared fixtures (the Swift app's tests will read the same files).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const NivStoreModule = require("../niv-store.js");
const Sync = require("../niv-sync.js");
const { createFakeIndexedDB } = require("./helpers/fake-indexeddb.js");
const { fakeClock } = require("./helpers/fake-clock.js");

const FIXTURES = path.join(__dirname, "fixtures", "protocol");
const fixture = name => fs.readFileSync(path.join(FIXTURES, name), "utf8");
const FP = "f1-0123456789abcdef0123456789abcdef";
const STATE = `state/${FP}.json`;

function device(target, deviceId, clock = fakeClock()) {
  const store = NivStoreModule.create({ indexedDB: createFakeIndexedDB(), now: clock.now, deviceId });
  const bases = new Map();
  const base = { get: async key => bases.get(key), set: async (key, value) => { bases.set(key, value); } };
  const sync = Sync.createSync({ target, store, base, now: clock.now, timers: clock.timers });
  return { store, sync, clock };
}
const meta = docId => ({ docId, fp: FP, title: "The Made-up Lighthouse", file: "lighthouse.epub", path: "Books/lighthouse.epub", size: 48211 });
const highlight = (id, text, extra = {}) => ({ id, kind: "highlight", text, key: `1|${text}`, page: "1", color: "yellow", note: "", createdAt: 1, ...extra });

test("every protocol fixture is a valid state file; the newer major is marked read-only", () => {
  for (const name of fs.readdirSync(FIXTURES).filter(file => file.endsWith(".json"))) {
    const data = JSON.parse(fixture(name));
    assert.equal(data.app, "niv", name);
    assert.equal(Sync.validState(data), true, name);
    assert.equal(Sync.newerFormat(data), name === "doc-state-newer-major.json", name);
  }
  assert.equal(Sync.FORMAT, 2);
  assert.equal(Sync.MINOR, 1);
});

test("highlights from two devices meet in .niv/state, item by item, and in the readable notes", async () => {
  const target = Sync.memoryTarget();
  const mac = device(target, "dmac");
  const laptop = device(target, "dlaptop");
  await mac.store.put("highlights", { id: "m", docId: "m", title: "The Made-up Lighthouse", items: [highlight("h1", "The keeper counted every boat.", { note: "Care is repetition." })] });
  await mac.sync.syncDoc(meta("m"));
  await laptop.store.put("highlights", { id: "l", docId: "l", title: "The Made-up Lighthouse", items: [highlight("h2", "Fog arrived like a rumour.")] });
  await laptop.sync.syncDoc(meta("l"));
  await mac.sync.syncDoc(meta("m"));
  const state = JSON.parse(target.files.get(STATE));
  assert.equal(state.minor, 1);
  assert.deepEqual(state.records.highlights.items.map(item => item.id).sort(), ["h1", "h2"]);
  assert.equal(state.records.highlights.id, `fp:${FP}`);
  assert.deepEqual((await mac.store.get("highlights", "m")).items.map(item => item.id).sort(), ["h1", "h2"]);
  // A delete on one device reaches the other as a tombstone.
  const record = await laptop.store.get("highlights", "l");
  await laptop.store.put("highlights", { ...record, items: record.items.map(item => item.id === "h1" ? { id: "h1", kind: "highlight", deleted: true, updatedAt: 9e12 } : item) });
  await laptop.sync.syncDoc(meta("l"));
  await mac.sync.syncDoc(meta("m"));
  assert.equal((await mac.store.get("highlights", "m")).items.find(item => item.id === "h1").deleted, true);
  const md = target.files.get(state.readable || "notes/The Made-up Lighthouse.md");
  assert.match(md, /## Highlights\n\n> Fog arrived like a rumour\./);
  assert.doesNotMatch(md, /keeper counted/);
});

test("a later Niv's file keeps its unknown store, fields and item fields after this version merges and rewrites it", async () => {
  const target = Sync.memoryTarget();
  target.files.set(STATE, fixture("doc-state-future.json"));
  const here = device(target, "dhere");
  // This device has its own note (newer) and a highlight, so the file is rewritten.
  here.clock.t = 1766000000000;
  await here.store.put("notes", { id: "x", docId: "x", html: "<p>Written here.</p>", text: "Written here." });
  await here.store.put("highlights", { id: "x", docId: "x", title: "The Made-up Lighthouse", items: [highlight("hhere", "Salt on the rails.")] });
  const out = await here.sync.syncDoc(meta("x"));
  assert.equal(out.written, true);
  const state = JSON.parse(target.files.get(STATE));
  assert.equal(state.shelfColor, "teal", "unknown top-level field");
  assert.deepEqual(state.records.bookmarks, JSON.parse(fixture("doc-state-future.json")).records.bookmarks, "unknown store");
  assert.equal(state.minor, 7, "the newer minor is not lowered");
  assert.deepEqual(state.records.notes.ink, { strokes: 3 }, "unknown field inside a known record");
  // Never synced here before and both sides have a note: both texts stay.
  assert.match(state.records.notes.html, /Written here\.[\s\S]*A note from a later Niv\./);
  assert.equal(state.records.highlights.mood, "calm");
  const future = state.records.highlights.items.find(item => item.id === "hfut1");
  assert.equal(future.strokeWidth, 2, "unknown field inside an item");
  assert.deepEqual(future.anchor.glyphBoxes, [1, 2, 3]);
  assert.ok(state.records.highlights.items.find(item => item.id === "hhere"));
  // Round trip: reading it again changes nothing that is not ours.
  await here.sync.syncDoc(meta("x"));
  assert.equal(JSON.parse(target.files.get(STATE)).records.bookmarks.items[0].at, 4400);
});

test("a file from a newer major is read but never written over", async () => {
  const target = Sync.memoryTarget();
  const text = fixture("doc-state-newer-major.json");
  target.files.set(STATE, text);
  const here = device(target, "dhere");
  await here.store.put("highlights", { id: "x", docId: "x", items: [highlight("h1", "Salt on the rails.")] });
  const out = await here.sync.syncDoc(meta("x"));
  assert.equal(out.written, false);
  assert.equal(target.files.get(STATE), text, "byte for byte the same");
  assert.equal(target.control.writes.filter(p => p.startsWith("state/")).length, 0);
  assert.equal((await here.store.get("notes", "x")).text, "Written by a much later Niv.", "read-only, but read");
});

test("a 1.14 file (format 2, no minor) gets highlights added and keeps the rest", async () => {
  const target = Sync.memoryTarget();
  target.files.set(STATE, fixture("doc-state-2.0.json"));
  const here = device(target, "dhere");
  await here.store.put("highlights", { id: "x", docId: "x", items: [highlight("h1", "Salt on the rails.")] });
  await here.sync.syncDoc(meta("x"));
  const state = JSON.parse(target.files.get(STATE));
  assert.equal(state.format, 2);
  assert.equal(state.minor, 1);
  assert.equal(state.records.positions.offset, 5120);
  assert.match(state.records.notes.html, /keeper counted every boat twice/);
  assert.equal(state.records.highlights.items.length, 1);
});

test("the 1.15 fixture round-trips: read into a store, written back with the same items", async () => {
  const target = Sync.memoryTarget();
  const original = JSON.parse(fixture("doc-state-2.1.json"));
  target.files.set(STATE, JSON.stringify(original));
  const here = device(target, "dhere");
  await here.sync.syncDoc(meta("x"));
  const local = await here.store.get("highlights", "x");
  assert.deepEqual(local.items, original.records.highlights.items);
  await here.sync.syncDoc(meta("x"));
  assert.deepEqual(JSON.parse(target.files.get(STATE)).records.highlights.items, original.records.highlights.items);
});

test("equal times are broken by deviceId, the same way on both devices", () => {
  const a = { id: "x", docId: "x", offset: 10, updatedAt: 500, deviceId: "dAAA", deleted: false };
  const b = { id: "x", docId: "x", offset: 99, updatedAt: 500, deviceId: "dZZZ", deleted: false };
  assert.equal(Sync.reconcile("positions", a, b, 100, 1000).record.offset, 99);
  assert.equal(Sync.reconcile("positions", b, a, 100, 1000).record.offset, 99);
  assert.equal(NivStoreModule.wins(b, a), true);
  assert.equal(NivStoreModule.wins(a, b), false);
  assert.equal(NivStoreModule.wins({ ...a }, { ...a, deviceId: undefined }), true);
  // No deviceId on either side: the local copy stays (as before).
  assert.equal(NivStoreModule.wins({ id: "x", updatedAt: 5 }, { id: "x", updatedAt: 5 }), false);
});
