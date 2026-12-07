const test = require("node:test");
const assert = require("node:assert/strict");
const NivStoreModule = require("../niv-store.js");
const Sync = require("../niv-sync.js");
const { createFakeIndexedDB } = require("./helpers/fake-indexeddb.js");
const { fakeClock } = require("./helpers/fake-clock.js");

// One "device": its own store and sync bases, sharing one target.
function device(target, clock = fakeClock()) {
  const store = NivStoreModule.create({ indexedDB: createFakeIndexedDB(), now: clock.now });
  const bases = new Map();
  const base = { get: async key => bases.get(key), set: async (key, value) => { bases.set(key, value); } };
  const sync = Sync.createSync({ target, store, base, now: clock.now, timers: clock.timers });
  return { store, sync, clock, bases };
}
const FP = "f1-0123456789abcdef0123456789abcdef";
const STATE = `state/${FP}.json`;
const metaFor = (docId, extra = {}) => ({ docId, fp: FP, title: "Made-up Garden Book", file: "garden.epub", path: "Books/garden.epub", size: 1234, ...extra });
const readState = (target, path = STATE) => JSON.parse(target.files.get(path));

test("the fingerprint is the same for bytes and for a file, and reads only the edges", async () => {
  const bytes = new Uint8Array(300 * 1024).map((_, i) => (i * 7) % 251);
  const fromBytes = await Sync.fingerprint(bytes);
  assert.match(fromBytes, /^f1-[0-9a-f]{32}$/);
  assert.equal(await Sync.fingerprint(bytes.buffer), fromBytes);
  assert.equal(await Sync.fingerprint(new File([bytes], "a.pdf")), fromBytes);
  // A file that only reads its slices: the middle is never asked for.
  const asked = [];
  const blob = new Blob([bytes]);
  const spy = { size: blob.size, slice: (a, b) => { asked.push([a, b]); return blob.slice(a, b); } };
  assert.equal(await Sync.fingerprint(spy), fromBytes);
  assert.deepEqual(asked, [[0, 65536], [300 * 1024 - 65536, 300 * 1024]]);
  // Size and edges count; a different size or a changed first byte is another file.
  const longer = new Uint8Array(bytes.length + 1); longer.set(bytes);
  assert.notEqual(await Sync.fingerprint(longer), fromBytes);
  const edited = bytes.slice(); edited[0] ^= 1;
  assert.notEqual(await Sync.fingerprint(edited), fromBytes);
  // Small files (under 128 KB) are hashed whole, without counting bytes twice.
  const small = new TextEncoder().encode("A short made-up note.");
  assert.equal(await Sync.fingerprint(new Blob([small])), await Sync.fingerprint(small));
  assert.notEqual(await Sync.fingerprint(new Uint8Array(0)), "");
});

test("state files and a sync app's conflict copies are found by fingerprint", () => {
  assert.equal(Sync.statePath(FP), STATE);
  assert.equal(Sync.fpOfPath(STATE), FP);
  assert.equal(Sync.fpOfPath(`state/${FP} (1).json`), FP);
  assert.equal(Sync.fpOfPath(`state/${FP} 2.json`), FP);
  assert.equal(Sync.fpOfPath(`state/${FP}.json.tmp`), "");
  assert.equal(Sync.fpOfPath("notes/Book.md"), "");
  assert.equal(Sync.safeName('A/B: "C" <d> | e? *f*'), "A B C d e f");
  assert.equal(Sync.safeName("  ..Hidden title.  "), "Hidden title");
  assert.equal(Sync.safeName("ספר הדוגמה"), "ספר הדוגמה");
  assert.equal(Sync.safeName("CON"), "_CON");
  assert.equal(Array.from(Sync.safeName("x".repeat(200))).length, 80);
});

test("reconcile: one side changed wins, tombstones count, both changed keeps both", () => {
  const { reconcile } = Sync;
  const note = (html, updatedAt, extra = {}) => ({ id: "x", docId: "x", html, text: html.replace(/<[^>]+>/g, ""), updatedAt, deleted: false, ...extra });
  const base = 100;
  assert.equal(reconcile("notes", note("<p>old</p>", 100), note("<p>new</p>", 200), base).from, "remote");
  assert.equal(reconcile("notes", note("<p>mine</p>", 200), note("<p>old</p>", 100), base).from, "local");
  const tomb = { id: "x", docId: "x", deleted: true, updatedAt: 300 };
  assert.equal(reconcile("notes", note("<p>old</p>", 100), tomb, base).record.deleted, true);
  const both = reconcile("notes", note("<p>Written on computer A</p>", 200), note("<p>Written on computer B</p>", 250), base, 999);
  assert.equal(both.conflict, true);
  assert.match(both.record.html, /computer B[\s\S]*Another version of this note[\s\S]*computer A/);
  assert.equal(both.record.updatedAt, 999);
  assert.equal(reconcile("notes", note("<p>One</p>", 200), note("<p>One</p><p>Two</p>", 250), base, 999).record.html, "<p>One</p><p>Two</p>");
  const kept = reconcile("notes", note("<p>edited</p>", 200), tomb, base, 999);
  assert.equal(kept.record.deleted, false);
  assert.equal(kept.record.html, "<p>edited</p>");
  assert.ok(kept.record.updatedAt > 300);
  assert.match(reconcile("notes", note("<p>A</p>", 200), note("<p>B</p>", 210), undefined, 999).record.html, /B[\s\S]*A/);
  const chat = (messages, updatedAt) => ({ id: "x", messages, updatedAt });
  const merged = reconcile("chats", chat([{ role: "user", text: "q1" }, { role: "assistant", text: "a1" }], 200),
    chat([{ role: "user", text: "q1" }, { role: "user", text: "q2" }], 250), base, 999).record;
  assert.deepEqual(merged.messages.map(m => m.text), ["q1", "q2", "a1"]);
  assert.equal(reconcile("positions", { id: "p", offset: 10, updatedAt: 200 }, { id: "p", offset: 50, updatedAt: 250 }, base).record.offset, 50);
});

test("note markdown keeps headings, quotes, lists and emphasis readable", () => {
  const md = Sync.noteMarkdown(
    "<h2>Ideas</h2><p>Plain <b>bold</b> and <i>soft</i> &amp; more</p><blockquote><p>A made-up quote.</p><span class=\"note-src\">p. 4</span></blockquote><ul><li>one</li><li>two</li></ul><ol><li>first</li></ol>");
  assert.match(md, /^## Ideas/m);
  assert.match(md, /Plain \*\*bold\*\* and \*soft\* & more/);
  assert.match(md, /^> A made-up quote\. p\. 4$/m);
  assert.match(md, /^- one\n- two/m);
  assert.match(md, /^1\. first/m);
});

test("one small state file per document holds its note, chat and spot, plus the web address", async () => {
  const target = Sync.memoryTarget();
  const a = device(target);
  const docId = "/file-viewer.html?url=https%3A%2F%2Fexample.test%2Fgarden.epub|garden.epub — Niv Reader";
  await a.store.put("notes", { id: docId, docId, html: "<h2>Roots</h2><blockquote><p>A made-up quote.</p></blockquote><p>My <b>thought</b>.</p>", text: "Roots\nA made-up quote.\nMy thought." });
  await a.store.put("chats", { id: docId, docId, messages: [{ role: "user", text: "What grows?" }, { role: "assistant", text: "Made-up answer." }] });
  await a.store.put("positions", { id: `${docId}|key`, docId, offset: 500, length: 2000 });
  const out = await a.sync.syncDoc(metaFor(docId, { url: "https://example.test/garden.epub", openedAt: a.clock.t }));
  assert.equal(out.written, true);
  assert.deepEqual([...target.files.keys()].sort(), ["notes/Made-up Garden Book.md", STATE]);
  const state = readState(target);
  assert.equal(state.app, "niv");
  assert.equal(state.format, 2);
  assert.equal(state.fp, FP);
  assert.equal(state.url, "https://example.test/garden.epub");
  assert.equal(state.path, "Books/garden.epub");
  assert.equal(state.readable, "notes/Made-up Garden Book.md");
  assert.deepEqual(Object.keys(state.records).sort(), ["chats", "notes", "positions"]);
  assert.equal(state.records.notes.id, `fp:${FP}`);
  assert.equal(state.records.notes.deleted, false);
  assert.ok(state.records.notes.updatedAt > 0);
  assert.equal(state.records.chats.messages.length, 2);
  assert.equal(state.records.positions.offset, 500);
  assert.equal(state.records.positions.length, 2000);
  assert.ok(target.files.get(STATE).length < 2000, "small");
  const md = target.files.get("notes/Made-up Garden Book.md");
  assert.match(md, /^# Made-up Garden Book/);
  assert.match(md, /^> A made-up quote\.$/m);
  // Nothing changed: nothing is written again.
  target.control.writes.length = 0;
  assert.equal((await a.sync.syncDoc(metaFor(docId))).written, false);
  assert.deepEqual(target.control.writes, []);
  // file:// addresses are this computer's own: never stored.
  const other = Sync.memoryTarget();
  const b = device(other);
  await b.store.put("notes", { id: "x", docId: "x", html: "<p>n</p>", text: "n" });
  await b.sync.syncDoc(metaFor("x", { url: "file:///Users/someone/garden.epub" }));
  assert.equal(readState(other).url, "");
});

test("a second device picks up the note, edits flow back, deletes are respected", async () => {
  const target = Sync.memoryTarget();
  const clock = fakeClock();
  const a = device(target, clock), b = device(target, clock);
  // Different local ids (a file:// path on A, the library on B), same fingerprint.
  const idA = "/file-viewer.html?url=file%3A%2F%2F%2FUsers%2Fa%2Fgarden.epub|garden.epub — Niv Reader";
  const idB = "/file-viewer.html?lib=Books%2Fgarden.epub|garden.epub — Niv Reader";
  await a.store.put("notes", { id: idA, docId: idA, html: "<p>From computer A</p>", text: "From computer A" });
  await a.store.put("positions", { id: `${idA}|k`, docId: idA, offset: 900, length: 3000 });
  await a.sync.syncDoc(metaFor(idA));
  clock.t += 1000;
  const got = await b.sync.syncDoc(metaFor(idB));
  assert.deepEqual(got.local, ["notes", "positions"]);
  assert.equal((await b.store.get("notes", idB)).html, "<p>From computer A</p>");
  // B has no spot of its own yet: the device's spot waits under "<doc>|niv-folder".
  assert.equal((await b.store.get("positions", `${idB}|niv-folder`)).offset, 900);
  clock.t += 1000;
  await b.store.put("notes", { id: idB, docId: idB, html: "<p>From computer A</p><p>And B</p>", text: "From computer A\nAnd B" });
  await b.sync.syncDoc(metaFor(idB));
  const back = await a.sync.syncDoc(metaFor(idA));
  assert.equal(back.conflicts, 0);
  assert.equal((await a.store.get("notes", idA)).html, "<p>From computer A</p><p>And B</p>");
  assert.match(target.files.get("notes/Made-up Garden Book.md"), /And B/);
  // B deletes the note; A did not touch it: the tombstone wins on A, the .md goes.
  clock.t += 1000;
  await b.store.remove("notes", idB);
  await b.sync.syncDoc(metaFor(idB));
  assert.equal(readState(target).records.notes.deleted, true);
  assert.ok(!target.files.has("notes/Made-up Garden Book.md"));
  await a.sync.syncDoc(metaFor(idA));
  assert.equal(await a.store.get("notes", idA), null);
  assert.equal((await a.store.get("notes", idA, { includeDeleted: true })).deleted, true);
});

test("a file edited by another device with a slower clock still wins when only it changed", async () => {
  const target = Sync.memoryTarget();
  const clock = fakeClock();
  const a = device(target, clock);
  await a.store.put("notes", { id: "d", docId: "d", html: "<p>first</p>", text: "first" });
  await a.sync.syncDoc(metaFor("d"));
  const state = readState(target);
  state.records.notes = { ...state.records.notes, html: "<p>first</p><p>added elsewhere</p>", text: "first\nadded elsewhere", updatedAt: clock.t - 60000 };
  target.files.set(STATE, JSON.stringify(state));
  clock.t += 6000;
  const out = await a.sync.syncDoc(metaFor("d"));
  assert.deepEqual(out.local, ["notes"]);
  assert.equal(out.conflicts, 0);
  const here = await a.store.get("notes", "d");
  assert.equal(here.html, "<p>first</p><p>added elsewhere</p>");
  assert.ok(here.updatedAt >= clock.t, "restamped so it wins locally");
  assert.match(target.files.get("notes/Made-up Garden Book.md"), /added elsewhere/);
});

test("a conflict keeps both notes, and both devices end with the same note", async () => {
  const target = Sync.memoryTarget();
  const clock = fakeClock();
  const a = device(target, clock), b = device(target, clock);
  await a.store.put("notes", { id: "A", docId: "A", html: "<p>shared start</p>", text: "shared start" });
  await a.sync.syncDoc(metaFor("A"));
  await b.sync.syncDoc(metaFor("B"));
  clock.t += 1000;
  await a.store.put("notes", { id: "A", docId: "A", html: "<p>shared start</p><p>idea from A</p>", text: "shared start\nidea from A" });
  clock.t += 1000;
  await b.store.put("notes", { id: "B", docId: "B", html: "<p>shared start</p><p>idea from B</p>", text: "shared start\nidea from B" });
  await b.sync.syncDoc(metaFor("B"));
  clock.t += 1000;
  const out = await a.sync.syncDoc(metaFor("A"));
  assert.equal(out.conflicts, 1);
  const onA = (await a.store.get("notes", "A")).html;
  assert.match(onA, /idea from B[\s\S]*Another version[\s\S]*idea from A/);
  await b.sync.syncDoc(metaFor("B"));
  assert.equal((await b.store.get("notes", "B")).html, onA);
  assert.deepEqual(await a.sync.syncDoc(metaFor("A")), { local: [], written: false, conflicts: 0 });
  assert.deepEqual(await b.sync.syncDoc(metaFor("B")), { local: [], written: false, conflicts: 0 });
});

test("a sync app's conflict copy is merged in and removed; an unreadable file is never written over", async () => {
  const target = Sync.memoryTarget();
  const clock = fakeClock();
  const a = device(target, clock);
  await a.store.put("notes", { id: "d", docId: "d", html: "<p>main text</p>", text: "main text" });
  await a.sync.syncDoc(metaFor("d"));
  const copy = readState(target);
  copy.records.notes = { ...copy.records.notes, html: "<p>text in the copy</p>", text: "text in the copy", updatedAt: clock.t + 10 };
  target.files.set(`state/${FP} (1).json`, JSON.stringify(copy));
  clock.t += 100;
  const out = await a.sync.syncDoc(metaFor("d"));
  assert.equal(out.written, true);
  assert.ok(!target.files.has(`state/${FP} (1).json`));
  const html = (await a.store.get("notes", "d")).html;
  assert.match(html, /main text/);
  assert.match(html, /text in the copy/);
  assert.equal(readState(target).records.notes.html, html);
  // Half-synced: the file is left exactly as it is, the note stays safe here.
  const broken = '{"app":"niv","format":2,"records":{"notes":';
  target.files.set(STATE, broken);
  await a.store.put("notes", { id: "d", docId: "d", html: "<p>newer</p>", text: "newer" });
  await a.sync.syncDoc(metaFor("d"));
  assert.equal(target.files.get(STATE), broken);
  assert.equal((await a.store.get("notes", "d")).html, "<p>newer</p>");
});

test("two books with the same title keep their own readable notes", async () => {
  const target = Sync.memoryTarget();
  const a = device(target);
  const other = "f1-ffffffffffffffffffffffffffffffff";
  await a.store.put("notes", { id: "one", docId: "one", html: "<p>book one</p>", text: "book one" });
  await a.store.put("notes", { id: "two", docId: "two", html: "<p>book two</p>", text: "book two" });
  await a.sync.syncDoc(metaFor("one"));
  await a.sync.syncDoc(metaFor("two", { fp: other }));
  assert.match(target.files.get("notes/Made-up Garden Book.md"), /book one/);
  assert.match(target.files.get("notes/Made-up Garden Book ~ffffff.md"), /book two/);
  await a.store.put("notes", { id: "two", docId: "two", html: "<p>book two, more</p>", text: "book two, more" });
  await a.sync.syncDoc(metaFor("two", { fp: other }));
  assert.match(target.files.get("notes/Made-up Garden Book ~ffffff.md"), /more/);
  assert.match(target.files.get("notes/Made-up Garden Book.md"), /book one/);
});

test("notes wait for a pause in typing; reading spots go out at most every 30 s, and at once on flush", async () => {
  const target = Sync.memoryTarget();
  const clock = fakeClock();
  const a = device(target, clock);
  a.sync.watch(metaFor("doc"));
  const writes = () => target.control.writes.filter(path => path === STATE).length;
  for (let i = 0; i < 5; i++) {
    await a.store.put("notes", { id: "doc", docId: "doc", html: `<p>typing ${i}</p>`, text: `typing ${i}` });
    await clock.advance(300);
  }
  assert.equal(writes(), 0, "nothing while typing");
  await clock.advance(1500);
  assert.equal(writes(), 1, "one write after the pause");
  assert.match(target.files.get(STATE), /typing 4/);
  // Typing without a pause for 20 s still goes out by 15 s.
  target.control.writes.length = 0;
  for (let i = 0; i < 20; i++) {
    await a.store.put("notes", { id: "doc", docId: "doc", html: `<p>long ${i}</p>`, text: `long ${i}` });
    await clock.advance(1000);
  }
  assert.equal(writes(), 1, "at most every 15 s while typing");
  await clock.advance(2000);
  // A spot every 3 s while listening for 60 s: two writes, not twenty.
  target.control.writes.length = 0;
  for (let i = 1; i <= 20; i++) {
    await a.store.put("positions", { id: "doc|k", docId: "doc", offset: i * 100, length: 5000 });
    await clock.advance(3000);
  }
  assert.equal(writes(), 2, `spot writes: ${writes()}`);
  // Hiding or closing the reader writes the last spot at once.
  await a.store.put("positions", { id: "doc|k", docId: "doc", offset: 2500, length: 5000 });
  await a.sync.flush();
  assert.equal(readState(target).records.positions.offset, 2500);
  assert.equal(a.sync.waiting, 0);
  // The engine's own merges and other documents do not trigger writes.
  target.control.writes.length = 0;
  await a.store.put("notes", { id: "other", docId: "other", html: "<p>x</p>", text: "x" });
  await a.sync.syncDoc(metaFor("doc"));
  await clock.advance(40000);
  assert.deepEqual(target.control.writes, []);
});

test("when the target needs permission, documents wait and go out later", async () => {
  const target = Sync.memoryTarget();
  const a = device(target);
  target.control.blocked = true;
  await a.store.put("notes", { id: "doc", docId: "doc", html: "<p>written offline</p>", text: "written offline" });
  assert.equal((await a.sync.syncDoc(metaFor("doc"))).skipped, "unavailable");
  assert.equal(a.sync.pendingCount, 1);
  assert.equal(target.files.size, 0);
  // Taken back in the middle of a sync: same.
  target.control.blocked = false;
  target.available = async () => true;
  target.control.blocked = true;
  assert.equal((await a.sync.syncDoc(metaFor("doc"))).skipped, "needs-permission");
  assert.equal(a.sync.pendingCount, 1);
  assert.equal((await a.store.get("notes", "doc")).html, "<p>written offline</p>");
  target.control.blocked = false;
  await a.sync.flushPending();
  assert.equal(a.sync.pendingCount, 0);
  assert.match(target.files.get(STATE), /written offline/);
});

test("syncAll merges every state file into matching documents and reports what the target knows", async () => {
  const target = Sync.memoryTarget();
  const clock = fakeClock();
  const a = device(target, clock), b = device(target, clock);
  await a.store.put("notes", { id: "A1", docId: "A1", html: "<p>note from A</p>", text: "note from A" });
  await a.store.put("positions", { id: "A1|k", docId: "A1", offset: 750, length: 1000 });
  await a.store.put("docs", { id: "A1", title: "Made-up Garden Book", fp: FP, size: 1234, lib: "Books/garden.epub", file: "garden.epub", url: "https://example.test/g.epub" });
  const first = await a.sync.syncAll();
  const known = first.known.get(FP);
  assert.equal(known.note, true);
  assert.equal(known.spot.offset, 750);
  assert.equal(known.path, "Books/garden.epub");
  assert.equal(known.url, "https://example.test/g.epub");
  await b.store.put("docs", { id: "B1", title: "Made-up Garden Book", fp: FP, size: 1234 });
  await b.store.put("docs", { id: "old", title: "Old (from before 1.14, no fingerprint)" });
  clock.t += 100;
  const onB = await b.sync.syncAll({ onYield: async () => {} });
  assert.equal(onB.docs, 1);
  assert.equal((await b.store.get("notes", "B1")).html, "<p>note from A</p>");
  assert.equal((await b.store.get("positions", "B1|niv-folder")).offset, 750);
});

test("a title that is only the file name gives a readable note without the extension", async () => {
  const target = Sync.memoryTarget();
  const a = device(target);
  await a.store.put("notes", { id: "f", docId: "f", html: "<p>file note</p>", text: "file note" });
  await a.sync.syncDoc(metaFor("f", { title: "Made-up Shore.md", file: "Made-up Shore.md" }));
  assert.match(target.files.get("notes/Made-up Shore.md"), /file note/);
  assert.equal(target.files.has("notes/Made-up Shore.md.md"), false);
  // A real title (a web page, say) is kept whole.
  const other = "f1-eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
  await a.store.put("notes", { id: "w", docId: "w", html: "<p>web note</p>", text: "web note" });
  await a.sync.syncDoc(metaFor("w", { fp: other, title: "Version 2.0 notes", file: "" }));
  assert.match(target.files.get("notes/Version 2.0 notes.md"), /web note/);
});
