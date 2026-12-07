const test = require("node:test");
const assert = require("node:assert/strict");
const NivStoreModule = require("../niv-store.js");
const NivLibraryModule = require("../niv-library.js");
const { EXTENSION_KINDS } = require("../file-formats.js");
const { createFakeIndexedDB } = require("./helpers/fake-indexeddb.js");
const { createFakeFolder } = require("./helpers/fake-fs.js");
const { fakeClock } = require("./helpers/fake-clock.js");

// One "computer": its own IndexedDB (store + library data), sharing a folder.
function computer(folder, clock = fakeClock()) {
  const indexedDB = createFakeIndexedDB();
  const store = NivStoreModule.create({ indexedDB, now: clock.now });
  const library = NivLibraryModule.create({ indexedDB, store, kinds: EXTENSION_KINDS, now: clock.now, timers: clock.timers,
    picker: async () => folder.root });
  return { store, library, clock, indexedDB };
}

const FP = "f1-0123456789abcdef0123456789abcdef";
const STATE = `.niv/state/${FP}.json`;
const metaFor = (docId, extra = {}) => ({ docId, fp: FP, title: "Made-up Garden Book", file: "garden.epub", path: "Books/garden.epub", size: 1234, ...extra });
const readJson = async (folder, path) => JSON.parse(await folder.read(path));

test("copied files get safe names that keep their extension", () => {
  const { safeFileName } = NivLibraryModule;
  assert.equal(safeFileName("My: Book.PDF"), "My Book.pdf");
  assert.equal(safeFileName("../../etc"), "etc");
  assert.equal(safeFileName(".hidden.txt"), "hidden.txt");
  assert.equal(safeFileName("No extension"), "No extension");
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

test("the folder is a sync target: state in .niv/state, the note readable in .niv/notes", async () => {
  const folder = createFakeFolder();
  const a = computer(folder);
  await a.library.setFolder(folder.root);
  const docId = "/file-viewer.html?lib=Books%2Fgarden.epub|garden.epub — Niv Reader";
  await a.store.put("notes", { id: docId, docId, html: "<h2>Roots</h2><blockquote><p>A made-up quote.</p></blockquote><p>My <b>thought</b>.</p>", text: "Roots" });
  await a.store.put("positions", { id: `${docId}|key`, docId, offset: 500, length: 2000 });
  const out = await a.library.syncDoc(metaFor(docId));
  assert.equal(out.written, true);
  assert.deepEqual(folder.list(".niv"), ["notes", "state"]);
  assert.deepEqual(folder.list(".niv/state"), [`${FP}.json`]);
  const state = await readJson(folder, STATE);
  assert.equal(state.records.notes.id, `fp:${FP}`);
  assert.equal(state.records.positions.offset, 500);
  assert.match(await folder.read(".niv/notes/Made-up Garden Book.md"), /^> A made-up quote\.$/m);
  // The books are never touched; .niv is skipped when listing.
  await folder.write("Books/garden.epub", "made-up bytes");
  assert.deepEqual((await a.library.scan()).map(f => f.path), ["Books/garden.epub"]);
});

test("a second computer sharing the folder gets the note; an edit made there merges on reopen", async () => {
  const folder = createFakeFolder();
  const clock = fakeClock();
  const a = computer(folder, clock), b = computer(folder, clock);
  await a.library.setFolder(folder.root);
  await b.library.setFolder(folder.root);
  await a.store.put("notes", { id: "A", docId: "A", html: "<p>first</p>", text: "first" });
  await a.library.syncDoc(metaFor("A"));
  clock.t += 1000;
  await b.library.syncDoc(metaFor("B"));
  assert.equal((await b.store.get("notes", "B")).html, "<p>first</p>");
  // "Another computer" edits the JSON file by hand (newer time).
  const data = await readJson(folder, STATE);
  data.records.notes = { ...data.records.notes, html: "<p>first</p><p>added elsewhere</p>", text: "first\nadded elsewhere", updatedAt: clock.t + 5000 };
  await folder.write(STATE, JSON.stringify(data));
  clock.t += 6000;
  const out = await a.library.syncDoc(metaFor("A"));
  assert.deepEqual(out.local, ["notes"]);
  assert.equal((await a.store.get("notes", "A")).html, "<p>first</p><p>added elsewhere</p>");
  assert.match(await folder.read(".niv/notes/Made-up Garden Book.md"), /added elsewhere/);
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
  assert.equal((await a.library.syncDoc(metaFor("doc"))).skipped, "unavailable");
  assert.equal(a.library.state, "needs-permission");
  assert.equal(a.library.pendingCount, 1);
  assert.deepEqual(folder.list(), []);
  assert.equal((await a.store.get("notes", "doc")).html, "<p>written offline</p>");
  // The user clicks "Allow Niv to open your library folder".
  assert.equal((await a.library.allow()).state, "ready");
  assert.equal(a.library.pendingCount, 0);
  assert.match(await folder.read(STATE), /written offline/);
  assert.deepEqual(states, ["needs-permission", "ready"]);
  // Taken back in the middle of a write (Chrome says NotAllowedError): same.
  const realQuery = folder.root.queryPermission;
  folder.root.queryPermission = async () => "granted";
  folder.control.permission = "prompt";
  await a.store.put("notes", { id: "doc", docId: "doc", html: "<p>second</p>", text: "second" });
  assert.equal((await a.library.syncDoc(metaFor("doc"))).skipped, "needs-permission");
  assert.equal(a.library.state, "needs-permission");
  folder.root.queryPermission = realQuery;
  // Refused: still waiting, nothing lost.
  folder.control.grantOnRequest = false;
  assert.equal((await a.library.allow()).state, "needs-permission");
  assert.equal(a.library.pendingCount, 1);
  assert.equal((await a.store.get("notes", "doc")).html, "<p>second</p>");
});
