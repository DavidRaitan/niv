const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "dev-reload.js"), "utf8");
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function load(installType, files) {
  const storage = {};
  const calls = { reload: 0, alarms: [] };
  let onAlarm = null;
  const chrome = {
    runtime: {
      getManifest: () => ({ content_scripts: [{ js: ["tts-player.js"] }] }),
      getURL: file => `ext://${file}`,
      reload: () => { calls.reload++; }
    },
    management: { getSelf: async () => ({ installType }) },
    storage: { local: {
      get: async key => ({ [key]: storage[key] }),
      set: async values => Object.assign(storage, values)
    } },
    alarms: {
      create: (name, info) => calls.alarms.push({ name, info }),
      onAlarm: { addListener: listener => { onAlarm = listener; } }
    }
  };
  const fetch = async url => ({ text: async () => files[url.replace("ext://", "")] ?? "" });
  vm.runInNewContext(source, { chrome, fetch });
  return { calls, fire: () => onAlarm?.({ name: "niv-dev-reload" }) };
}

async function settle() { for (let i = 0; i < 20; i++) await tick(); }

test("an unpacked Niv reloads itself only after its files change", async () => {
  const files = { "manifest.json": "{}", "tts-player.js": "v1" };
  const { calls, fire } = load("development", files);
  await settle();
  assert.equal(calls.alarms.length, 1);
  assert.equal(calls.alarms[0].info.periodInMinutes, 0.5);
  assert.equal(calls.reload, 0, "the first check only records the files");
  fire(); await settle();
  assert.equal(calls.reload, 0, "nothing changed");
  files["tts-player.js"] = "v2";
  fire(); await settle();
  assert.equal(calls.reload, 1);
});

test("a Web Store install never watches files", async () => {
  const { calls } = load("normal", { "manifest.json": "{}" });
  await settle();
  assert.equal(calls.alarms.length, 0);
});
