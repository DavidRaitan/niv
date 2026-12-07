const test = require("node:test");
const assert = require("node:assert/strict");
const NivStoreModule = require("../niv-store.js");
const NivLibraryModule = require("../niv-library.js");
const { EXTENSION_KINDS } = require("../file-formats.js");
const { createFakeIndexedDB } = require("./helpers/fake-indexeddb.js");
const { createFakeFolder } = require("./helpers/fake-fs.js");

// A clock and timers the test moves by hand.
function fakeClock(start = 1_700_000_000_000) {
  const clock = { t: start, queue: [], next: 1 };
  clock.now = () => clock.t;
  clock.timers = {
    setTimeout(fn, ms) { const id = clock.next++; clock.queue.push({ id, at: clock.t + ms, fn }); return id; },
    clearTimeout(id) { clock.queue = clock.queue.filter(item => item.id !== id); }
  };
  clock.advance = async ms => {
    const end = clock.t + ms;
    for (;;) {
      clock.queue.sort((a, b) => a.at - b.at);
      const item = clock.queue[0];
      if (!item || item.at > end) break;
      clock.queue.shift();
      clock.t = item.at;
      await item.fn();
      await settle();
    }
    clock.t = end;
  };
  return clock;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

// One "computer": its own IndexedDB (store + library data), sharing a folder.
function computer(folder, clock = fakeClock()) {
  const indexedDB = createFakeIndexedDB();
  const store = NivStoreModule.create({ indexedDB, now: clock.now });
  const library = NivLibraryModule.create({ indexedDB, store, kinds: EXTENSION_KINDS, now: clock.now, timers: clock.timers,
    picker: async () => folder.root });
  return { store, library, clock, indexedDB };
}

const FP = "f1-0123456789abcdef0123456789abcdef";
const metaFor = (docId, extra = {}) => ({ docId, fp: FP, title: "Made-up Garden Book", file: "garden.epub", path: "Books/garden.epub", size: 1234, ...extra });
const readJson = async (folder, path) => JSON.parse(await folder.read(path));

test("the fingerprint is the same for bytes and for a file, and reads only the edges", async () => {
  const bytes = new Uint8Array(300 * 1024).map((_, i) => (i * 7) % 251);
  const fromBytes = await NivLibraryModule.fingerprint(bytes);
  const fromBuffer = await NivLibraryModule.fingerprint(bytes.buffer);
  const fromFile = await NivLibraryModule.fingerprint(new File([bytes], "a.pdf"));
  assert.match(fromBytes, /^f1-[0-9a-f]{32}$/);
  assert.equal(fromBuffer, fromBytes);
  assert.equal(fromFile, fromBytes);
  // A file that only reads its slices: the middle is never asked for.
  const asked = [];
  const blob = new Blob([bytes]);
  const spy = { size: blob.size, slice: (a, b) => { asked.push([a, b]); return blob.slice(a, b); } };
  assert.equal(await NivLibraryModule.fingerprint(spy), fromBytes);
  assert.deepEqual(asked, [[0, 65536], [300 * 1024 - 65536, 300 * 1024]]);
  // Size and edges count; a different size or a changed first byte is another file.
  const longer = new Uint8Array(bytes.length + 1); longer.set(bytes);
  assert.notEqual(await NivLibraryModule.fingerprint(longer), fromBytes);
  const edited = bytes.slice(); edited[0] ^= 1;
  assert.notEqual(await NivLibraryModule.fingerprint(edited), fromBytes);
  // Small files (under 128 KB) are hashed whole, without counting bytes twice.
  const small = new TextEncoder().encode("A short made-up note.");
  assert.equal(await NivLibraryModule.fingerprint(new Blob([small])), await NivLibraryModule.fingerprint(small));
  assert.notEqual(await NivLibraryModule.fingerprint(new Uint8Array(0)), "");
});

test("safe names work on every computer and cloud folder", () => {
  const { safeName, safeFileName, docFileName } = NivLibraryModule;
  assert.equal(safeName('A/B: "C" <d> | e? *f*'), "A B C d e f");
  assert.equal(safeName("  ..Hidden title.  "), "Hidden title");
  assert.equal(safeName("ספר הדוגמה"), "ספר הדוגמה");
  assert.equal(safeName(""), "Untitled");
  assert.equal(safeName("CON"), "_CON");
  assert.equal(Array.from(safeName("x".repeat(200))).length, 80);
  assert.equal(safeFileName("My: Book.PDF"), "My Book.pdf");
  assert.equal(safeFileName("../../etc"), "etc");
  assert.equal(docFileName("Garden", FP), "Garden.json");
  assert.equal(docFileName("Garden", FP, true), "Garden ~012345.json");
});

test("readable kinds, hidden files and unsafe paths", () => {
  const lib = NivLibraryModule;
  assert.equal(lib.kindFor("a.PDF", EXTENSION_KINDS), "pdf");
  assert.equal(lib.kindFor("b.epub", EXTENSION_KINDS), "epub");
  assert.equal(lib.kindFor("c.md", EXTENSION_KINDS), "markdown");
  assert.equal(lib.kindFor("d.py", EXTENSION_KINDS), "code");
  assert.equal(lib.kindFor("e.srt", EXTENSION_KINDS), "subtitles");
  assert.equal(lib.kindFor("photo.jpg", EXTENSION_KINDS), "");
  assert.equal(lib.kindFor(".hidden.txt", EXTENSION_KINDS), "");
  assert.equal(lib.kindFor("~$draft.docx", EXTENSION_KINDS), "");
  assert.deepEqual(lib.cleanPath("Books/a.pdf"), ["Books", "a.pdf"]);
  for (const bad of ["../a.pdf", "Books/../../a", ".niv/notes/a.json", "a//b", "", "/a"]) assert.equal(lib.cleanPath(bad), null, bad);
});

test("reconcile: one side changed wins, tombstones count, both changed keeps both", () => {
  const { reconcile } = NivLibraryModule;
  const note = (html, updatedAt, extra = {}) => ({ id: "x", docId: "x", html, text: html.replace(/<[^>]+>/g, ""), updatedAt, deleted: false, ...extra });
  const base = 100;
  // Only the folder changed: it wins. Only this computer changed: it wins.
  assert.equal(reconcile("notes", note("<p>old</p>", 100), note("<p>new</p>", 200), base).from, "remote");
  assert.equal(reconcile("notes", note("<p>mine</p>", 200), note("<p>old</p>", 100), base).from, "local");
  // A tombstone from the other computer is respected when this side did not change.
  const tomb = { id: "x", docId: "x", deleted: true, updatedAt: 300 };
  assert.equal(reconcile("notes", note("<p>old</p>", 100), tomb, base).record.deleted, true);
  // Both changed: both texts stay, newer first, with a new time.
  const both = reconcile("notes", note("<p>Written on computer A</p>", 200), note("<p>Written on computer B</p>", 250), base, 999);
  assert.equal(both.conflict, true);
  assert.match(both.record.html, /computer B[\s\S]*Another version of this note[\s\S]*computer A/);
  assert.equal(both.record.updatedAt, 999);
  // One side only added to the other: no duplicate text.
  const grown = reconcile("notes", note("<p>One</p>", 200), note("<p>One</p><p>Two</p>", 250), base, 999);
  assert.equal(grown.record.html, "<p>One</p><p>Two</p>");
  // Deleted on one computer, edited on the other since the last sync: the edit stays.
  const kept = reconcile("notes", note("<p>edited</p>", 200), tomb, base, 999);
  assert.equal(kept.record.deleted, false);
  assert.equal(kept.record.html, "<p>edited</p>");
  assert.ok(kept.record.updatedAt > 300);
  // Never synced before and both have notes: keep both.
  assert.match(reconcile("notes", note("<p>A</p>", 200), note("<p>B</p>", 210), undefined, 999).record.html, /B[\s\S]*A/);
  // Chats keep every message; reading spots take the newer.
  const chat = (messages, updatedAt) => ({ id: "x", messages, updatedAt });
  const merged = reconcile("chats", chat([{ role: "user", text: "q1" }, { role: "assistant", text: "a1" }], 200),
    chat([{ role: "user", text: "q1" }, { role: "user", text: "q2" }], 250), base, 999).record;
  assert.deepEqual(merged.messages.map(m => m.text), ["q1", "q2", "a1"]);
  assert.equal(reconcile("positions", { id: "p", offset: 10, updatedAt: 200 }, { id: "p", offset: 50, updatedAt: 250 }, base).record.offset, 50);
});

test("note markdown keeps headings, quotes, lists and emphasis readable", () => {
  const md = NivLibraryModule.noteMarkdown(
    "<h2>Ideas</h2><p>Plain <b>bold</b> and <i>soft</i> &amp; more</p><blockquote><p>A made-up quote.</p><span class=\"note-src\">p. 4</span></blockquote><ul><li>one</li><li>two</li></ul><ol><li>first</li></ol>");
  assert.match(md, /^## Ideas/m);
  assert.match(md, /Plain \*\*bold\*\* and \*soft\* & more/);
  assert.match(md, /^> A made-up quote\. p\. 4$/m);
  assert.match(md, /^- one\n- two/m);
  assert.match(md, /^1\. first/m);
});

test("choosing, checking and forgetting the folder never touches its files", async () => {
  const folder = createFakeFolder();
  await folder.write("Books/a.txt", "made-up text");
  const { library } = computer(folder);
  assert.equal((await library.status()).state, "none");
  await library.chooseFolder();
  assert.deepEqual(await library.status(), { state: "ready", name: "Library" });
  folder.control.permission = "prompt";
  assert.equal((await library.status()).state, "needs-permission");
  assert.equal((await library.allow()).state, "ready");
  assert.equal(folder.control.requests, 1);
  await library.forgetFolder();
  assert.equal((await library.status()).state, "none");
  assert.equal(await folder.read("Books/a.txt"), "made-up text");
});

test("the folder list walks subfolders a few levels deep and skips .niv, hidden and unreadable files", async () => {
  const folder = createFakeFolder();
  await folder.write("Top.pdf", "%PDF-1.4 made up");
  await folder.write("Books/Alpha.md", "# Alpha");
  await folder.write("Books/Deep/One/Two/Three.txt", "level 4");
  await folder.write("Books/Deep/One/Two/Three/Four.txt", "level 5: too deep");
  await folder.write("Books/photo.jpg", "not a book");
  await folder.write(".niv/notes/Alpha.json", "{}");
  await folder.write(".hidden/Secret.txt", "hidden");
  await folder.write("Books/.DS_Store", "x");
  const { library } = computer(folder);
  await library.setFolder(folder.root);
  const batches = [];
  const found = await library.scan({ onBatch: batch => batches.push(batch.length), batch: 2 });
  assert.deepEqual(found.map(f => f.path).sort(), ["Books/Alpha.md", "Books/Deep/One/Two/Three.txt", "Top.pdf"]);
  const alpha = found.find(f => f.name === "Alpha.md");
  assert.equal(alpha.kind, "markdown");
  assert.equal(alpha.folder, "Books");
  assert.equal(alpha.size, 7);
  assert.ok(batches.length >= 2, "reported in batches");
  // Reading one file goes straight to the folder; bad paths are refused.
  assert.equal(await (await library.openFile("Books/Alpha.md")).text(), "# Alpha");
  await assert.rejects(library.openFile("../Top.pdf"), { code: "bad-path" });
  await assert.rejects(library.openFile(".niv/notes/Alpha.json"), { code: "bad-path" });
  await assert.rejects(library.openFile("Books/Gone.md"), { code: "missing" });
  folder.control.permission = "prompt";
  await assert.rejects(library.openFile("Books/Alpha.md"), { code: "permission" });
  await assert.rejects(library.scan(), { code: "permission" });
});

test("Keep in my library streams big files in chunks and never overwrites another file", async () => {
  const folder = createFakeFolder();
  const { library } = computer(folder);
  await library.setFolder(folder.root);
  const big = new Uint8Array(3.5 * 1024 * 1024).map((_, i) => i % 256);
  // From bytes already in memory: 1 MB writes, never one big one.
  const fromBytes = await library.keep({ name: "Made-up Atlas.pdf", bytes: big });
  assert.deepEqual(fromBytes, { path: "Made-up Atlas.pdf", already: false });
  const writes = folder.control.writes.filter(w => w.path === "Made-up Atlas.pdf");
  assert.equal(writes.length, 4);
  assert.ok(writes.every(w => w.bytes <= NivLibraryModule.CHUNK));
  assert.deepEqual(await folder.bytes("Made-up Atlas.pdf"), big);
  // Same name, same size: already there. Same name, other content: a new name.
  assert.deepEqual(await library.keep({ name: "Made-up Atlas.pdf", file: new File([big], "x") }), { path: "Made-up Atlas.pdf", already: true });
  const other = await library.keep({ name: "Made-up Atlas.pdf", file: new File([big.subarray(0, 1000)], "x") });
  assert.deepEqual(other, { path: "Made-up Atlas (2).pdf", already: false });
  // From a File: streamed (many small writes), the bytes arrive whole.
  folder.control.writes.length = 0;
  const streamed = await library.keep({ name: "Streamed.epub", file: new File([big], "Streamed.epub") });
  assert.equal(streamed.path, "Streamed.epub");
  assert.ok(folder.control.writes.length > 1);
  assert.ok(Math.max(...folder.control.writes.map(w => w.bytes)) < big.length);
  assert.equal((await folder.bytes("Streamed.epub")).length, big.length);
  // From a web address: the response body is piped, not read whole.
  const fetched = NivLibraryModule.create({ indexedDB: createFakeIndexedDB(), fetch: async () => new Response(new Blob([big]).stream()) });
  await fetched.setFolder(folder.root);
  assert.equal((await fetched.keep({ name: "From Web.pdf", url: "https://example.test/x.pdf" })).path, "From Web.pdf");
  assert.equal((await folder.bytes("From Web.pdf")).length, big.length);
  // A copy that fails halfway leaves nothing behind.
  const broken = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(10)); c.error(new Error("network dropped")); } });
  await assert.rejects(library.keep({ name: "Broken.pdf", stream: broken }), /network dropped/);
  assert.ok(!folder.list().includes("Broken.pdf"));
  // No permission: nothing is written.
  folder.control.permission = "prompt";
  await assert.rejects(library.keep({ name: "Later.pdf", bytes: big }), { code: "permission" });
});

test("notes, chats and spots are written next to the books with full records", async () => {
  const folder = createFakeFolder();
  const a = computer(folder);
  await a.library.setFolder(folder.root);
  const docId = "/file-viewer.html?lib=Books%2Fgarden.epub|garden.epub — Niv Reader";
  await a.store.put("notes", { id: docId, docId, html: "<h2>Roots</h2><blockquote><p>A made-up quote.</p></blockquote><p>My <b>thought</b>.</p>", text: "Roots\nA made-up quote.\nMy thought." });
  await a.store.put("chats", { id: docId, docId, messages: [{ role: "user", text: "What grows?" }, { role: "assistant", text: "Made-up answer." }] });
  await a.store.put("positions", { id: `${docId}|key`, docId, offset: 500, length: 2000 });
  const out = await a.library.syncDoc(metaFor(docId));
  assert.deepEqual(out.folder, ["notes", "chats", "positions"]);
  assert.deepEqual(folder.list(".niv"), ["chats", "notes", "spots"]);
  assert.deepEqual(folder.list(".niv/notes"), ["Made-up Garden Book.json", "Made-up Garden Book.md"]);
  const notes = await readJson(folder, ".niv/notes/Made-up Garden Book.json");
  assert.equal(notes.app, "niv");
  assert.equal(notes.fp, FP);
  assert.equal(notes.path, "Books/garden.epub");
  assert.equal(notes.records[0].id, `fp:${FP}`);
  assert.equal(notes.records[0].deleted, false);
  assert.ok(notes.records[0].updatedAt > 0);
  assert.match(notes.records[0].html, /A made-up quote/);
  const md = await folder.read(".niv/notes/Made-up Garden Book.md");
  assert.match(md, /^# Made-up Garden Book/);
  assert.match(md, /^> A made-up quote\.$/m);
  assert.match(md, /My \*\*thought\*\*\./);
  assert.equal((await readJson(folder, ".niv/chats/Made-up Garden Book.json")).records[0].messages.length, 2);
  assert.equal((await readJson(folder, ".niv/spots/Made-up Garden Book.json")).records[0].offset, 500);
  // Nothing changed: nothing is written again.
  folder.control.writes.length = 0;
  assert.deepEqual((await a.library.syncDoc(metaFor(docId))).folder, []);
  assert.equal(folder.control.writes.length, 0);
});

test("a second computer sharing the folder picks up the notes, and edits flow back", async () => {
  const folder = createFakeFolder();
  const clock = fakeClock();
  const a = computer(folder, clock), b = computer(folder, clock);
  await a.library.setFolder(folder.root);
  await b.library.setFolder(folder.root);
  // Different local ids (a file:// path on A, the library on B), same fingerprint.
  const idA = "/file-viewer.html?url=file%3A%2F%2F%2FUsers%2Fa%2Fgarden.epub|garden.epub — Niv Reader";
  const idB = "/file-viewer.html?lib=Books%2Fgarden.epub|garden.epub — Niv Reader";
  await a.store.put("notes", { id: idA, docId: idA, html: "<p>From computer A</p>", text: "From computer A" });
  await a.library.syncDoc(metaFor(idA));
  clock.t += 1000;
  // B opens the book: the note arrives.
  const got = await b.library.syncDoc(metaFor(idB));
  assert.deepEqual(got.local, ["notes"]);
  assert.equal((await b.store.get("notes", idB)).html, "<p>From computer A</p>");
  // B edits; A reopens and gets the edit (A did not change: a clean win, no conflict).
  clock.t += 1000;
  await b.store.put("notes", { id: idB, docId: idB, html: "<p>From computer A</p><p>And B</p>", text: "From computer A\nAnd B" });
  await b.library.syncDoc(metaFor(idB));
  const back = await a.library.syncDoc(metaFor(idA));
  assert.equal(back.conflicts, 0);
  assert.equal((await a.store.get("notes", idA)).html, "<p>From computer A</p><p>And B</p>");
  // B deletes the note; A did not touch it: the tombstone is respected on A.
  clock.t += 1000;
  await b.store.remove("notes", idB);
  await b.library.syncDoc(metaFor(idB));
  assert.equal((await readJson(folder, ".niv/notes/Made-up Garden Book.json")).records[0].deleted, true);
  assert.ok(!folder.list(".niv/notes").includes("Made-up Garden Book.md"));
  await a.library.syncDoc(metaFor(idA));
  assert.equal(await a.store.get("notes", idA), null);
  assert.equal((await a.store.get("notes", idA, { includeDeleted: true })).deleted, true);
});

test("a file edited by another computer (newer) merges into the store on reopen", async () => {
  const folder = createFakeFolder();
  const clock = fakeClock();
  const a = computer(folder, clock);
  await a.library.setFolder(folder.root);
  const id = "doc-1";
  await a.store.put("notes", { id, docId: id, html: "<p>first</p>", text: "first" });
  await a.library.syncDoc(metaFor(id));
  // "Another computer" rewrites the JSON file with a newer note.
  const path = ".niv/notes/Made-up Garden Book.json";
  const data = await readJson(folder, path);
  data.records[0] = { ...data.records[0], html: "<p>first</p><p>added elsewhere</p>", text: "first\nadded elsewhere", updatedAt: clock.t + 5000 };
  await folder.write(path, JSON.stringify(data));
  clock.t += 6000;
  const out = await a.library.syncDoc(metaFor(id));
  assert.deepEqual(out.local, ["notes"]);
  assert.equal(out.conflicts, 0);
  assert.equal((await a.store.get("notes", id)).html, "<p>first</p><p>added elsewhere</p>");
  // The .md is brought in line too.
  assert.match(await folder.read(".niv/notes/Made-up Garden Book.md"), /added elsewhere/);
});

test("a conflict keeps both notes, and both computers end with the same note", async () => {
  const folder = createFakeFolder();
  const clock = fakeClock();
  const a = computer(folder, clock), b = computer(folder, clock);
  await a.library.setFolder(folder.root);
  await b.library.setFolder(folder.root);
  await a.store.put("notes", { id: "A", docId: "A", html: "<p>shared start</p>", text: "shared start" });
  await a.library.syncDoc(metaFor("A"));
  await b.library.syncDoc(metaFor("B"));
  // Both edit while offline.
  clock.t += 1000;
  await a.store.put("notes", { id: "A", docId: "A", html: "<p>shared start</p><p>idea from A</p>", text: "shared start\nidea from A" });
  clock.t += 1000;
  await b.store.put("notes", { id: "B", docId: "B", html: "<p>shared start</p><p>idea from B</p>", text: "shared start\nidea from B" });
  await b.library.syncDoc(metaFor("B"));
  clock.t += 1000;
  const out = await a.library.syncDoc(metaFor("A"));
  assert.equal(out.conflicts, 1);
  const onA = (await a.store.get("notes", "A")).html;
  assert.match(onA, /idea from A/);
  assert.match(onA, /idea from B/);
  await b.library.syncDoc(metaFor("B"));
  assert.equal((await b.store.get("notes", "B")).html, onA);
  // Syncing again changes nothing on either side.
  assert.deepEqual(await a.library.syncDoc(metaFor("A")), { local: [], folder: [], conflicts: 0 });
});

test("a half-synced (unreadable) .niv file is never written over", async () => {
  const folder = createFakeFolder();
  const a = computer(folder);
  await a.library.setFolder(folder.root);
  await folder.write(".niv/notes/Made-up Garden Book.json", '{"app":"niv","records":[{"id":"fp:x"');
  await a.store.put("notes", { id: "d", docId: "d", html: "<p>mine</p>", text: "mine" });
  await a.library.syncDoc(metaFor("d"));
  assert.equal(await folder.read(".niv/notes/Made-up Garden Book.json"), '{"app":"niv","records":[{"id":"fp:x"');
  // The note went to the book's own ~fingerprint name instead, nothing lost.
  assert.equal((await readJson(folder, ".niv/notes/Made-up Garden Book ~012345.json")).records[0].html, "<p>mine</p>");
  assert.equal((await a.store.get("notes", "d")).html, "<p>mine</p>");
});

test("two books with the same title get their own files", async () => {
  const folder = createFakeFolder();
  const a = computer(folder);
  await a.library.setFolder(folder.root);
  await a.store.put("notes", { id: "one", docId: "one", html: "<p>book one</p>", text: "book one" });
  await a.store.put("notes", { id: "two", docId: "two", html: "<p>book two</p>", text: "book two" });
  await a.library.syncDoc(metaFor("one"));
  await a.library.syncDoc(metaFor("two", { fp: "f1-ffffffffffffffffffffffffffffffff" }));
  assert.deepEqual(folder.list(".niv/notes").filter(n => n.endsWith(".json")), ["Made-up Garden Book ~ffffff.json", "Made-up Garden Book.json"]);
  // Reopening each finds its own note.
  await a.library.syncDoc(metaFor("one"));
  assert.equal((await a.store.get("notes", "one")).html, "<p>book one</p>");
});

test("writes wait for a pause in typing; reading spots go out at most every 15 s", async () => {
  const folder = createFakeFolder();
  const clock = fakeClock();
  const a = computer(folder, clock);
  await a.library.setFolder(folder.root);
  const meta = metaFor("doc");
  a.library.watch(meta);
  const notesWrites = () => folder.control.writes.filter(w => w.path === ".niv/notes/Made-up Garden Book.json").length;
  for (let i = 0; i < 5; i++) {
    await a.store.put("notes", { id: "doc", docId: "doc", html: `<p>typing ${i}</p>`, text: `typing ${i}` });
    await clock.advance(300);
  }
  assert.equal(notesWrites(), 0, "nothing while typing");
  await clock.advance(1500);
  assert.equal(notesWrites(), 1, "one write after the pause");
  assert.match(await folder.read(".niv/notes/Made-up Garden Book.json"), /typing 4/);
  // A spot every 3 s while listening for 30 s: written about every 15 s, not every 3 s.
  const spotWrites = () => folder.control.writes.filter(w => w.path === ".niv/spots/Made-up Garden Book.json").length;
  for (let i = 1; i <= 10; i++) {
    await a.store.put("positions", { id: "doc|k", docId: "doc", offset: i * 100, length: 5000 });
    await clock.advance(3000);
  }
  assert.ok(spotWrites() >= 1 && spotWrites() <= 3, `spot writes: ${spotWrites()}`);
  await a.library.flush();
  assert.equal((await readJson(folder, ".niv/spots/Made-up Garden Book.json")).records[0].offset, 1000);
  // Other documents' changes are not this reader's business.
  folder.control.writes.length = 0;
  await a.store.put("notes", { id: "other", docId: "other", html: "<p>x</p>", text: "x" });
  await clock.advance(20000);
  assert.equal(folder.control.writes.length, 0);
});

test("when Chrome takes the permission back, writes wait and go out after Allow", async () => {
  const folder = createFakeFolder();
  const clock = fakeClock();
  const a = computer(folder, clock);
  await a.library.setFolder(folder.root);
  const states = [];
  a.library.onState(next => states.push(next));
  folder.control.permission = "prompt";
  await a.store.put("notes", { id: "doc", docId: "doc", html: "<p>written offline</p>", text: "written offline" });
  const out = await a.library.syncDoc(metaFor("doc"));
  assert.equal(out.skipped, "needs-permission");
  assert.equal(a.library.state, "needs-permission");
  assert.equal(a.library.pendingCount, 1);
  assert.deepEqual(folder.list(), []);
  // The note is safe in the store meanwhile.
  assert.equal((await a.store.get("notes", "doc")).html, "<p>written offline</p>");
  // The user clicks "Allow Niv to open your library folder".
  const allowed = await a.library.allow();
  assert.equal(allowed.state, "ready");
  assert.equal(a.library.pendingCount, 0);
  assert.match(await folder.read(".niv/notes/Made-up Garden Book.json"), /written offline/);
  assert.deepEqual(states, ["needs-permission", "ready"]);
  // Refused: still waiting, nothing lost.
  folder.control.permission = "prompt";
  folder.control.grantOnRequest = false;
  await a.store.put("notes", { id: "doc", docId: "doc", html: "<p>second</p>", text: "second" });
  await a.library.syncDoc(metaFor("doc"));
  assert.equal((await a.library.allow()).state, "needs-permission");
  assert.equal(a.library.pendingCount, 1);
});

test("the library page merges every .niv file (conflict copies too) into matching documents", async () => {
  const folder = createFakeFolder();
  const clock = fakeClock();
  const a = computer(folder, clock), b = computer(folder, clock);
  await a.library.setFolder(folder.root);
  await b.library.setFolder(folder.root);
  await a.store.put("notes", { id: "A1", docId: "A1", html: "<p>note from A</p>", text: "note from A" });
  await a.store.put("positions", { id: "A1|k", docId: "A1", offset: 750, length: 1000 });
  await a.store.put("docs", { id: "A1", title: "Made-up Garden Book", fp: FP, size: 1234, lib: "Books/garden.epub", file: "garden.epub" });
  const first = await a.library.syncAll();
  assert.equal(first.known.get(FP).note, true);
  assert.equal(first.known.get(FP).spot.offset, 750);
  assert.equal(first.known.get(FP).path, "Books/garden.epub");
  // A sync app made a conflict copy with a different note for the same book.
  const copy = await readJson(folder, ".niv/notes/Made-up Garden Book.json");
  copy.records[0] = { ...copy.records[0], html: "<p>written in the copy</p>", text: "written in the copy", updatedAt: clock.t + 10 };
  await folder.write(".niv/notes/Made-up Garden Book (1).json", JSON.stringify(copy));
  // B knows this book (opened it before) under its own id.
  await b.store.put("docs", { id: "B1", title: "Made-up Garden Book", fp: FP, size: 1234 });
  clock.t += 100;
  await b.library.syncAll();
  const onB = (await b.store.get("notes", "B1")).html;
  assert.match(onB, /note from A/);
  assert.match(onB, /written in the copy/);
  assert.equal((await b.store.get("positions", "B1|niv-folder")).offset, 750);
  // Documents with no fingerprint (from before 1.14) are left alone.
  await b.store.put("docs", { id: "old", title: "Old" });
  assert.equal((await b.library.syncAll()).docs, 1);
});
