const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "update-check.js"), "utf8");
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0)); };

function load({ installType = "development", local = "1.2", remote = "1.3", stored, online = true } = {}) {
  const storage = stored ? { nivUpdate: stored } : {};
  const calls = { badge: [], fetches: 0, alarms: [] };
  const chrome = {
    runtime: { getManifest: () => ({ version: local }) },
    management: { getSelf: async () => ({ installType }) },
    storage: { local: { get: async key => ({ [key]: storage[key] }), set: async values => Object.assign(storage, values) } },
    alarms: { create: (name, info) => calls.alarms.push({ name, info }), onAlarm: { addListener() {} } },
    action: { setBadgeText: async ({ text }) => { calls.badge.push(text); }, setBadgeBackgroundColor: async () => {} }
  };
  const fetch = async () => {
    calls.fetches++;
    if (!online) throw new Error("offline");
    return { ok: true, json: async () => ({ version: remote }) };
  };
  const context = { chrome, fetch };
  context.globalThis = context;
  vm.runInNewContext(source, context);
  return { calls, storage, api: context.NivUpdate };
}

test("versions compare number by number", () => {
  const { api } = load({ installType: "normal" });
  assert.equal(api.isNewer("1.10", "1.9"), true);
  assert.equal(api.isNewer("1.2", "1.2.0"), false);
  assert.equal(api.isNewer("1.2.1", "1.2"), true);
  assert.equal(api.isNewer("1.9.1", "1.9"), true);
  assert.equal(api.isNewer("1.10", "1.9.1"), true);
  assert.equal(api.isNewer("1.1", "1.2"), false);
  assert.equal(api.isNewer(undefined, "1.2"), false);
});

test("an unpacked copy checks GitHub and shows NEW when a newer version is out", async () => {
  const { calls, storage } = load();
  await settle();
  assert.equal(calls.fetches, 1);
  assert.equal(storage.nivUpdate.version, "1.3");
  assert.equal(calls.badge.at(-1), "NEW");
  assert.deepEqual(JSON.parse(JSON.stringify(calls.alarms[0])), { name: "niv-update-check", info: { periodInMinutes: 1440 } });
});

test("the same version clears the badge, and a recent check is not repeated", async () => {
  const { calls } = load({ remote: "1.2", stored: { version: "1.2", checkedAt: Date.now() } });
  await settle();
  assert.equal(calls.fetches, 0);
  assert.equal(calls.badge.at(-1), "");
});

test("offline keeps the last known version", async () => {
  const { calls, storage } = load({ online: false, stored: { version: "1.3", checkedAt: 0 } });
  await settle();
  assert.equal(calls.fetches, 1);
  assert.equal(storage.nivUpdate.version, "1.3");
  assert.equal(calls.badge.at(-1), "NEW");
});

test("Web Store copies never check", async () => {
  const { calls } = load({ installType: "normal" });
  await settle();
  assert.equal(calls.fetches, 0);
  assert.equal(calls.badge.length, 0);
});

test("the popup loads the checker before its own script", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "popup.html"), "utf8");
  assert.ok(html.indexOf("update-check.js") > 0 && html.indexOf("update-check.js") < html.indexOf("popup.js"));
});
