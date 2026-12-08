const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("../niv-handoff.js");

const STORE = "a".repeat(32), OLD = "b".repeat(32);

// A fake chrome for one copy; `net` routes sendMessage(id) to the other copy.
function fakeChrome({ id, installType, net }) {
  const data = {}, external = [], internal = [], tabs = [];
  const chrome = {
    runtime: {
      id, getManifest: () => ({ version: "1.16.0" }), getURL: path => `chrome-extension://${id}/${path}`,
      sendMessage: (target, message) => net(target, message, id),
      onMessageExternal: { addListener: fn => external.push(fn) },
      onMessage: { addListener: fn => internal.push(fn) }
    },
    management: { getSelf: async () => ({ installType }), uninstallSelf: async () => { chrome.uninstalled = true; } },
    storage: { local: {
      get: async key => key === null ? { ...data } : (typeof key === "string" ? (key in data ? { [key]: data[key] } : {}) : {}),
      set: async values => { Object.assign(data, JSON.parse(JSON.stringify(values))); }
    } },
    tabs: { create: info => tabs.push(info.url) },
    alarms: { create() {}, onAlarm: { addListener() {} } }
  };
  const call = (list, message, sender) => new Promise(resolve => {
    for (const fn of list) if (fn(message, sender, resolve) === true) return;
    resolve(undefined);
  });
  return { chrome, data, tabs, external: (m, s) => call(external, m, s), internal: m => call(internal, m, { id }) };
}

function fakeStore(records = {}) {
  const stores = { docs: [], notes: [], chats: [], positions: [], highlights: [], ...records };
  return {
    stores,
    backup: async () => ({ app: "niv", kind: "backup", format: 1, exportedAt: "x", stores: JSON.parse(JSON.stringify(stores)) }),
    restore: async data => { for (const [name, list] of Object.entries(data.stores)) for (const r of list) {
      const at = stores[name].findIndex(x => x.id === r.id); if (at === -1) stores[name].push(r); else stores[name][at] = r; } }
  };
}

function pair({ storeInstalled = true } = {}) {
  let old, store;
  const net = async (target, message, from) => {
    if (target === STORE && storeInstalled) return store.external(message, { id: from });
    if (target === OLD) return old.external(message, { id: from });
    throw new Error("Could not establish connection. Receiving end does not exist.");
  };
  old = fakeChrome({ id: OLD, installType: "development", net });
  store = fakeChrome({ id: STORE, installType: "normal", net });
  old.notes = fakeStore({
    notes: [{ id: "n1", updatedAt: 1 }, { id: "n2", updatedAt: 2 }, { id: "gone", updatedAt: 3, deleted: true }],
    highlights: [{ id: "h1", updatedAt: 1 }]
  });
  store.notes = fakeStore();
  old.menusOff = 0;
  Object.assign(old.data, { ttsEnabled: true, ttsAutoRead: true, ttsSpeed: 1.75, nivAccent: "plum", nivAskKeys: { openai: "secret" }, nivAskCode: "code", nivDeviceId: "dev-1" });
  old.api = H.install(old.chrome, { store: old.notes, menus: { off: () => { old.menusOff++; } } }, STORE);
  store.api = H.install(store.chrome, { store: store.notes }, STORE);
  return { old, store };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test("roles: Store ID = store copy, unpacked = GitHub copy, nothing before the item exists", () => {
  assert.equal(H.role(STORE, "normal", STORE), "store");
  assert.equal(H.role(OLD, "development", STORE), "github");
  assert.equal(H.role(OLD, "normal", STORE), "none");
  assert.equal(H.role(OLD, "development", ""), "none");
  // The real Chrome Web Store item ID: 32 letters a to p.
  assert.equal(H.STORE_ID, "jkcnakenhhdmdmkjmpgccdooflpdkmdo");
  assert.match(H.STORE_ID, /^[a-p]{32}$/);
});

test("without the Store copy the GitHub copy changes nothing", async () => {
  const { old } = pair({ storeInstalled: false });
  await tick();
  const state = await old.api.checkStoreCopy();
  assert.equal(old.data.ttsEnabled, true);
  assert.equal(old.menusOff, 0);
  assert.ok(!state.storeFound);
});

test("the GitHub copy steps aside once, offers its notes, and the Store copy opens its page once", async () => {
  const { old, store } = pair();
  await old.api.checkStoreCopy();
  assert.equal(old.data.ttsEnabled, false);
  assert.equal(old.data.ttsAutoRead, false);
  assert.equal(old.menusOff, 1);
  assert.equal(old.data.nivHandoff.storeFound, true);
  assert.deepEqual(store.tabs, [`chrome-extension://${STORE}/handoff.html`]);
  assert.equal(store.data.nivHandoff.oldId, OLD);
  assert.deepEqual(store.data.nivHandoff.offeredCounts, { docs: 0, notes: 2, chats: 0, positions: 0, highlights: 1 });
  // A developer turns the old copy back on: it is not paused again.
  old.data.ttsEnabled = true;
  await old.api.checkStoreCopy();
  assert.equal(old.data.ttsEnabled, true);
  assert.equal(old.menusOff, 1);
  assert.equal(store.tabs.length, 1, "the page opens once on its own");
  await old.internal({ type: "NIV_HANDOFF_OFFER" });
  assert.equal(store.tabs.length, 2, "and again when the user asks");
});

test("Bring them over: notes and safe settings move, deletions and secrets do not, both copies know", async () => {
  const { old, store } = pair();
  await old.api.checkStoreCopy();
  const result = await store.internal({ type: "NIV_HANDOFF_BRING" });
  assert.deepEqual(result.counts, { docs: 0, notes: 2, chats: 0, positions: 0, highlights: 1 });
  assert.deepEqual(store.notes.stores.notes.map(r => r.id), ["n1", "n2"]);
  assert.equal(store.data.ttsSpeed, 1.75);
  assert.equal(store.data.nivAccent, "plum");
  assert.equal(store.data.nivAskKeys, undefined);
  assert.equal(store.data.nivAskCode, undefined);
  assert.equal(store.data.nivDeviceId, undefined);
  assert.ok(store.data.nivHandoff.broughtAt);
  assert.ok(old.data.nivHandoff.broughtAt);
  const status = await old.internal({ type: "NIV_HANDOFF_STATUS" });
  assert.equal(status.role, "github");
  assert.ok(status.broughtAt);
  await old.internal({ type: "NIV_HANDOFF_REMOVE_OLD" });
  assert.equal(old.chrome.uninstalled, true);
});

test("the GitHub copy sends its notes only to the Store ID", async () => {
  const { old } = pair();
  assert.equal(await old.external({ type: H.MSG.EXPORT }, { id: "c".repeat(32) }), null);
  const sent = await old.external({ type: H.MSG.EXPORT }, { id: STORE });
  assert.equal(sent.backup.app, "niv");
  assert.equal(sent.settings.nivAskKeys, undefined);
});

test("the Store copy refuses anything that is not a Niv backup", () => {
  assert.throws(() => H.cleanImport({ backup: { app: "x" } }), /did not send a Niv backup/);
  const clean = H.cleanImport({ backup: { app: "niv", kind: "backup", stores: { notes: [{ id: "a", updatedAt: 1 }, { id: "b", deleted: true }], evil: [{ id: "x" }] } }, settings: { ttsSpeed: 2, nivAskKeys: "k", other: 1 } });
  assert.deepEqual(clean.backup.stores.notes.map(r => r.id), ["a"]);
  assert.equal(clean.backup.stores.evil, undefined);
  assert.deepEqual(clean.settings, { ttsSpeed: 2 });
});

test("the GitHub copy keeps its menus off after a restart once it stepped aside", () => {
  const fs = require("node:fs"), path = require("node:path");
  const bg = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
  assert.match(bg, /if \(!paused\) installContextMenus\(\);/);
  assert.match(bg, /NivHandoff\?\.install\(chrome, \{ store: globalThis\.NivStore/);
  assert.match(bg, /"niv-store\.js", "niv-handoff\.js"\);/);
});
