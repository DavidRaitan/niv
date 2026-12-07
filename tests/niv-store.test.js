const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const NivStoreModule = require("../niv-store.js");
const { createFakeIndexedDB, createFakeChromeStorage } = require("./helpers/fake-indexeddb.js");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

// A store on a fresh fake IndexedDB, with a clock the test moves.
function setup(legacy = {}) {
  const indexedDB = createFakeIndexedDB();
  const chromeStorage = createFakeChromeStorage(legacy);
  const clock = { t: 1_000_000 };
  const store = NivStoreModule.create({ indexedDB, chromeStorage, now: () => clock.t, deviceId: "dev-a" });
  return { store, indexedDB, chromeStorage, clock };
}

// Made-up notes in the pre-1.13 chrome.storage.local format.
const docKey = i => `/pdf-viewer.html?url=https%3A%2F%2Fexample.test%2Fbook-${i}.pdf|Made-up Book ${i} — Niv PDF Reader`;
function oldNotes(count, start = 0) {
  return Object.fromEntries(Array.from({ length: count }, (_, i) => [docKey(start + i), {
    text: `Note for book ${start + i}`, html: `<p>Note for book ${start + i}</p>`, savedAt: 500_000 + i
  }]));
}

test("put, get, list and remove keep an id, a time and a tombstone", async () => {
  const { store, clock } = setup();
  const saved = await store.put("notes", { id: "a", docId: "a", html: "<p>hi</p>" });
  assert.equal(saved.updatedAt, clock.t);
  assert.equal(saved.deleted, false);
  assert.equal((await store.get("notes", "a")).html, "<p>hi</p>");
  clock.t += 10;
  await store.put("notes", { id: "a", docId: "a", html: "<p>again</p>" });
  assert.equal((await store.get("notes", "a")).updatedAt, clock.t);
  clock.t += 10;
  const tomb = await store.remove("notes", "a");
  assert.deepEqual(tomb, { id: "a", deleted: true, updatedAt: clock.t, deviceId: "dev-a", docId: "a" });
  assert.equal(await store.get("notes", "a"), null);
  assert.equal((await store.list("notes")).length, 0);
  const all = await store.list("notes", { includeDeleted: true });
  assert.equal(all.length, 1);
  assert.equal(all[0].html, undefined, "a tombstone keeps no content");
  assert.equal(await store.remove("notes", "missing"), null, "nothing to delete writes nothing");
  await assert.rejects(store.put("notes", { html: "no id" }), /needs an id/);
});

test("every store exists and the backend is only get, list, put and delete", async () => {
  const { store } = setup();
  for (const name of ["docs", "notes", "chats", "positions", "files"]) {
    await store.put(name, { id: `x-${name}` });
    assert.ok(await store.get(name, `x-${name}`), name);
  }
  const backend = NivStoreModule.idbBackend(createFakeIndexedDB());
  assert.deepEqual(Object.keys(backend).sort(), ["delete", "get", "list", "put"]);
});

test("no count limit: 500 documents' notes are all kept", async () => {
  const { store, clock } = setup();
  for (let i = 0; i < 500; i++) {
    clock.t++;
    await store.put("notes", { id: docKey(i), docId: docKey(i), html: `<p>${i}</p>` });
  }
  const notes = await store.list("notes");
  assert.equal(notes.length, 500);
  assert.ok(await store.get("notes", docKey(0)), "the oldest is still here");
});

test("merge: last write wins per record, a tie keeps what is here, tombstones count", async () => {
  const { store, clock } = setup();
  clock.t = 100;
  await store.put("notes", { id: "keep", html: "local newer" });
  await store.put("notes", { id: "replace", html: "local older" });
  await store.put("notes", { id: "tie", html: "local tie" });
  await store.put("notes", { id: "gone", html: "will be deleted" });
  const result = await store.merge("notes", [
    { id: "keep", html: "backup older", updatedAt: 50 },
    { id: "replace", html: "backup newer", updatedAt: 200 },
    { id: "tie", html: "backup tie", updatedAt: 100 },
    { id: "gone", deleted: true, updatedAt: 300 },
    { id: "new", html: "only in backup", updatedAt: 10 },
    { html: "no id" }, null
  ]);
  assert.deepEqual(result, { added: 1, updated: 2, kept: 4 });
  assert.equal((await store.get("notes", "keep")).html, "local newer");
  assert.equal((await store.get("notes", "replace")).html, "backup newer");
  assert.equal((await store.get("notes", "replace")).updatedAt, 200, "merged records keep their own time");
  assert.equal((await store.get("notes", "tie")).html, "local tie");
  assert.equal(await store.get("notes", "gone"), null);
  assert.equal((await store.get("notes", "new")).html, "only in backup");
  // A live record newer than a tombstone brings it back.
  await store.merge("notes", [{ id: "gone", html: "written later", updatedAt: 400 }]);
  assert.equal((await store.get("notes", "gone")).html, "written later");
  assert.equal(NivStoreModule.wins({ id: "a", updatedAt: 2 }, { id: "a", updatedAt: 1 }), true);
  assert.equal(NivStoreModule.wins({ id: "a", updatedAt: 1 }, { id: "a", updatedAt: 1 }), false);
});

test("migration moves every old note, chat and reading spot, then removes the old keys", async () => {
  const legacy = {
    nivNotes: oldNotes(150),
    nivAsk: { [docKey(3)]: { messages: [{ role: "user", text: "Made-up question?" }, { role: "assistant", text: "Made-up answer." }], savedAt: 600_000 } },
    ttsResumeSpots: { "chrome-extension://niv/pdf-viewer.html?url=x|abc123": { offset: 4200, savedAt: 700_000 } },
    ttsSpeed: 1.4
  };
  const { store, chromeStorage } = setup(legacy);
  const report = await store.migrate();
  assert.equal(report.error, undefined);
  assert.equal(report.counts.notes, 150);
  assert.equal(report.counts.chats, 1);
  assert.equal(report.counts.positions, 1);
  assert.deepEqual(report.removed.sort(), ["nivAsk", "nivNotes", "ttsResumeSpots"]);
  assert.deepEqual(Object.keys(chromeStorage.data), ["ttsSpeed"], "other settings are left alone");
  const notes = await store.list("notes");
  assert.equal(notes.length, 150);
  const first = await store.get("notes", docKey(0));
  assert.equal(first.html, "<p>Note for book 0</p>");
  assert.equal(first.updatedAt, 500_000, "the note keeps its own time");
  assert.equal((await store.get("chats", docKey(3))).messages.length, 2);
  assert.equal((await store.get("positions", "chrome-extension://niv/pdf-viewer.html?url=x|abc123")).offset, 4200);
  const doc = await store.get("docs", docKey(7));
  assert.equal(doc.title, "Made-up Book 7");
  assert.equal(doc.addedAt, 500_007);
});

test("migration is safe to run twice and never overwrites a newer note", async () => {
  const legacy = { nivNotes: oldNotes(5) };
  const { store, chromeStorage, clock } = setup(legacy);
  clock.t = 900_000;
  await store.put("notes", { id: docKey(2), docId: docKey(2), html: "<p>Written after the old copy</p>" });
  const first = await store.migrate();
  assert.deepEqual(first.removed, ["nivNotes"]);
  assert.equal((await store.get("notes", docKey(2))).html, "<p>Written after the old copy</p>");
  const again = await store.migrate();
  assert.deepEqual(again, { moved: 0, removed: [] });
  // Old keys back again (say, an old copy wrote them): merged again, nothing lost or doubled.
  await chromeStorage.set({ nivNotes: oldNotes(5) });
  const third = await store.migrate();
  assert.deepEqual(third.removed, ["nivNotes"]);
  assert.equal((await store.list("notes")).length, 5);
  assert.equal((await store.get("notes", docKey(2))).html, "<p>Written after the old copy</p>");
});

test("migration copes with partial and odd old data", async () => {
  const legacy = {
    nivNotes: {
      [docKey(1)]: { text: "Only text,\nno html <b>", savedAt: 10 },
      [docKey(2)]: { html: "<p>No time</p>" },
      [docKey(3)]: "A very old plain string note",
      [docKey(4)]: { text: "   ", html: "", savedAt: 5 },
      [docKey(5)]: null
    },
    nivAsk: { [docKey(6)]: { messages: [], savedAt: 3 }, [docKey(7)]: "junk" },
    ttsResumeSpots: { a: { offset: "12" }, b: { offset: 30 } }
  };
  const { store, chromeStorage } = setup(legacy);
  const report = await store.migrate();
  assert.equal(report.error, undefined);
  assert.equal(report.counts.notes, 3);
  assert.equal((await store.get("notes", docKey(1))).html, "<p>Only text,</p><p>no html &lt;b&gt;</p>");
  assert.equal((await store.get("notes", docKey(2))).updatedAt, 1, "no time counts as the oldest");
  assert.equal((await store.get("notes", docKey(3))).text, "A very old plain string note");
  assert.equal(await store.get("notes", docKey(4)), null, "empty notes are not copied");
  assert.equal((await store.list("chats")).length, 0);
  assert.equal((await store.list("positions")).length, 1);
  assert.deepEqual(Object.keys(chromeStorage.data), []);
});

test("a failed copy keeps the old keys, and the next run finishes the job", async () => {
  const legacy = { nivNotes: oldNotes(20) };
  const { store, indexedDB, chromeStorage } = setup(legacy);
  indexedDB.control.failPuts = 1;
  await assert.rejects(store.migrate());
  assert.equal(Object.keys(chromeStorage.data.nivNotes).length, 20, "nothing removed after a failure");
  const report = await store.migrate();
  assert.deepEqual(report.removed, ["nivNotes"]);
  assert.equal((await store.list("notes")).length, 20);
});

test("old keys changed during the copy are not removed", async () => {
  const legacy = { nivNotes: oldNotes(3) };
  const { store, chromeStorage } = setup(legacy);
  const get = chromeStorage.get.bind(chromeStorage);
  let calls = 0;
  chromeStorage.get = async keys => {
    if (++calls === 2) chromeStorage.data.nivNotes[docKey(9)] = { text: "late", html: "<p>late</p>", savedAt: 9 };
    return get(keys);
  };
  const report = await store.migrate();
  assert.deepEqual(report.removed, []);
  assert.ok(chromeStorage.data.nivNotes[docKey(9)]);
  chromeStorage.get = get;
  assert.deepEqual((await store.migrate()).removed, ["nivNotes"]);
  assert.equal((await store.list("notes")).length, 4);
});

test("backup holds notes, chats, positions and the library list, never book files", async () => {
  const { store, clock } = setup();
  await store.put("notes", { id: "n1", docId: "n1", html: "<p>note</p>" });
  await store.put("chats", { id: "n1", docId: "n1", messages: [{ role: "user", text: "q" }] });
  await store.put("positions", { id: "p1", offset: 99 });
  await store.recordOpen({ id: "n1", title: "Made-up", kind: "pdf", size: 10 });
  await store.keepFile("n1", new Blob(["made-up bytes"]));
  clock.t += 5;
  await store.remove("notes", "n1");
  const data = await store.backup();
  assert.equal(data.app, "niv");
  assert.deepEqual(Object.keys(data.stores).sort(), ["chats", "docs", "highlights", "notes", "positions"]);
  assert.equal(data.stores.notes[0].deleted, true, "tombstones travel so a delete is not undone");
  assert.doesNotMatch(JSON.stringify(data), /made-up bytes/);
});

test("restore merges a backup by updatedAt and refuses other files", async () => {
  const a = setup();
  a.clock.t = 100;
  await a.store.put("notes", { id: "x", docId: "x", html: "<p>old on this device</p>" });
  await a.store.put("notes", { id: "y", docId: "y", html: "<p>newer on this device</p>" });
  const b = setup();
  b.clock.t = 50;
  await b.store.put("notes", { id: "y", docId: "y", html: "<p>older in backup</p>" });
  b.clock.t = 200;
  await b.store.put("notes", { id: "x", docId: "x", html: "<p>newer in backup</p>" });
  await b.store.put("positions", { id: "p", offset: 7 });
  a.clock.t = 300;
  await a.store.put("notes", { id: "y", docId: "y", html: "<p>newer on this device</p>" });
  const result = await a.store.restore(JSON.parse(JSON.stringify(await b.store.backup())));
  assert.equal(result.notes.updated, 1);
  assert.equal((await a.store.get("notes", "x")).html, "<p>newer in backup</p>");
  assert.equal((await a.store.get("notes", "y")).html, "<p>newer on this device</p>");
  assert.equal((await a.store.get("positions", "p")).offset, 7);
  // Restoring the same file again changes nothing.
  const again = await a.store.restore(await b.store.backup());
  assert.equal(again.notes.added + again.notes.updated, 0);
  await assert.rejects(a.store.restore({ some: "other json" }), /not a Niv backup/);
});

test("the library card and kept files: added once, opened each time, same file not written twice", async () => {
  const { store, clock } = setup();
  clock.t = 10;
  await store.recordOpen({ id: "d", title: "Made-up", kind: "epub", size: 3, fingerprint: undefined });
  clock.t = 20;
  const card = await store.recordOpen({ id: "d", title: "Made-up", kind: "epub", size: 3 });
  assert.equal(card.addedAt, 10);
  assert.equal(card.openedAt, 20);
  assert.equal("fingerprint" in card, false);
  assert.equal(await store.keepFile("d", new Blob(["abc"])), true);
  assert.equal(await store.keepFile("d", new Blob(["xyz"])), false, "same size: already kept");
  assert.equal(await store.keepFile("d", new Blob(["abcd"])), true);
  assert.equal((await store.get("files", "d")).size, 4);
});

test("ready() asks for persistent storage once and migrates once", async () => {
  let asked = 0;
  const navigator = { storage: { persisted: async () => false, persist: async () => { asked++; return true; } } };
  const chromeStorage = createFakeChromeStorage({ nivNotes: oldNotes(2) });
  const store = NivStoreModule.create({ indexedDB: createFakeIndexedDB(), chromeStorage, navigator });
  const [one, two] = await Promise.all([store.ready(), store.ready()]);
  assert.equal(one, two);
  assert.equal(one.persisted, true);
  assert.equal(asked, 1);
  assert.deepEqual(one.migration.removed, ["nivNotes"]);
});

test("the readers, Settings and the service worker load the store; nothing keeps a count limit", () => {
  for (const page of ["pdf-viewer.html", "file-viewer.html"]) {
    const html = read(page);
    assert.ok(html.includes("niv-store.js"), page);
    assert.ok(html.indexOf('src="niv-store.js"') < html.indexOf('src="tts-player.js"'), `${page}: store before the player`);
  }
  assert.ok(read("options.html").includes("niv-store.js"));
  assert.match(read("background.js"), /importScripts\([^)]*"niv-store\.js"/);
  const manifest = JSON.parse(read("manifest.json"));
  assert.ok(manifest.permissions.includes("unlimitedStorage"));
  assert.doesNotMatch(read("reader-notes.js"), /\.slice\(0, (100|50)\)|chrome\.storage\.local\.(get|set)\((STORE|ASK_STORE)/);
  assert.doesNotMatch(read("tts-player.js"), /slice\(0, 25\)/);
});

test("Settings backs up and restores through the store", () => {
  const html = read("options.html"), js = read("options.js");
  assert.match(html, /id="notes-backup"/);
  assert.match(html, /id="notes-restore-file"[^>]*accept="\.json/);
  assert.match(js, /NivStore\.backup\(\)/);
  assert.match(js, /NivStore\.restore\(JSON\.parse/);
});

test("a quote saved while the sidebar is closed is not taken for an empty note", () => {
  // The closed sidebar is visibility: hidden, where innerText is "". Before
  // 1.13 that made "Save as quote" with the sidebar closed save nothing and
  // delete the book's note; the text is now measured on a visible copy.
  const notes = read("reader-notes.js");
  assert.match(notes, /!area\.querySelector\("\.dictation-interim"\) && panel\.classList\.contains\("open"\)/);
  assert.match(notes, /if \(html === savedHtml\) return;/);
  assert.match(notes, /addEventListener\("pagehide", flushNotes\)/);
});
