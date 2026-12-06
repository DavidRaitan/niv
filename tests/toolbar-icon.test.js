// The toolbar icon follows Chrome's light/dark mode: the manifest's light set
// by default, the white-fill set on dark toolbars. The worker has no
// matchMedia, so offscreen.js (reason MATCH_MEDIA) and the popup tell it.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const manifest = JSON.parse(read("manifest.json"));
const SIZES = ["16", "32", "48", "128"];

// A chrome stub where every API exists: listeners are recorded, calls resolve to {}.
function chromeStub(overrides, listeners) {
  const make = name => new Proxy(function () {}, {
    get(_, key) {
      const full = `${name}.${String(key)}`;
      if (full in overrides) return overrides[full];
      if (key === "addListener") return fn => { (listeners[name] ||= []).push(fn); };
      if (key === "then") return undefined;
      return make(full);
    },
    apply: () => Promise.resolve({})
  });
  return make("chrome");
}

function background(store = {}, session = {}) {
  const listeners = {}, icons = [], created = [];
  let open = false;
  const pick = (area, key) => Promise.resolve(key in area ? { [key]: area[key] } : {});
  const chrome = chromeStub({
    "chrome.storage.local.get": key => pick(store, key),
    "chrome.storage.session.get": key => pick(session, key),
    "chrome.storage.session.set": async values => { Object.assign(session, values); },
    "chrome.runtime.getURL": value => `chrome-extension://niv/${value}`,
    "chrome.runtime.id": "niv",
    "chrome.runtime.getContexts": async () => (open ? [{ contextType: "OFFSCREEN_DOCUMENT" }] : []),
    "chrome.offscreen.createDocument": async options => { created.push(options); open = true; },
    "chrome.action.setIcon": async details => { icons.push(details.path); }
  }, listeners);
  const context = vm.createContext({ chrome, importScripts() {}, URL, URLSearchParams, AbortSignal, console,
    setTimeout, clearTimeout, NivLanguage: {} });
  vm.runInContext(read("background.js"), context);
  const send = (message, sender) => listeners["chrome.runtime.onMessage"].forEach(fn => fn(message, sender, () => {}));
  const choose = value => {
    const oldValue = store.nivToolbarIcon;
    store.nivToolbarIcon = value;
    listeners["chrome.storage.onChanged"].forEach(fn => fn({ nivToolbarIcon: { oldValue, newValue: value } }, "local"));
  };
  return { listeners, icons, created, send, choose, session };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const LIGHT = Object.fromEntries(SIZES.map(size => [size, `icons/icon${size}.png`]));
const DARK = Object.fromEntries(SIZES.map(size => [size, `icons/icon${size}-dark.png`]));
const OFFSCREEN = { url: "chrome-extension://niv/offscreen.html" };

test("the manifest's default toolbar icon is the light set, and both sets exist at every size", () => {
  const light = Object.fromEntries(SIZES.map(size => [size, `icons/icon${size}.png`]));
  assert.deepEqual(manifest.action.default_icon, light);
  assert.deepEqual(manifest.icons, light);
  for (const size of SIZES) {
    for (const file of [`icons/icon${size}.png`, `icons/icon${size}-dark.png`]) {
      const png = fs.readFileSync(path.join(root, file));
      assert.equal(png.readUInt32BE(16), Number(size), `${file} width`);
      assert.equal(png.readUInt32BE(20), Number(size), `${file} height`);
    }
  }
  for (const master of ["light-16.svg", "light-32.svg", "light.svg", "dark-16.svg", "dark.svg"]) {
    assert.match(read(`icons/src/${master}`), /^<!-- Niv toolbar icon master/);
  }
});

test("Niv opens the offscreen page on install and on browser start, for the clipboard and light/dark mode", async () => {
  for (const event of ["chrome.runtime.onInstalled", "chrome.runtime.onStartup"]) {
    const f = background();
    f.listeners[event].forEach(fn => fn({ reason: "install" }));
    await tick();
    assert.equal(f.created.length, 1, event);
    assert.deepEqual([...f.created[0].reasons], ["CLIPBOARD", "MATCH_MEDIA"]);
    assert.equal(f.created[0].url, "offscreen.html");
  }
});

test("NIV_THEME from Niv's own pages swaps the toolbar icon; web pages cannot", async () => {
  const f = background();
  f.send({ type: "NIV_THEME", dark: true }, { url: "chrome-extension://niv/offscreen.html" });
  await tick();
  assert.deepEqual({ ...f.icons.at(-1) }, Object.fromEntries(SIZES.map(size => [size, `icons/icon${size}-dark.png`])));
  f.send({ type: "NIV_THEME", dark: false }, { url: "chrome-extension://niv/popup.html" });
  await tick();
  assert.deepEqual({ ...f.icons.at(-1) }, manifest.action.default_icon);
  f.send({ type: "NIV_THEME", dark: true }, { url: "https://example.com/", tab: { id: 4 } });
  await tick();
  assert.equal(f.icons.length, 2);
});

test("offscreen.js reports light/dark mode on load and whenever it changes, and still reads the clipboard", () => {
  const sent = [], query = { matches: false, listeners: [], addEventListener(type, fn) { this.listeners.push(fn); } };
  let onMessage = null;
  const context = vm.createContext({
    chrome: { runtime: { onMessage: { addListener: fn => { onMessage = fn; } }, sendMessage: message => { sent.push(message); return Promise.resolve(); } } },
    matchMedia: media => { assert.equal(media, "(prefers-color-scheme: dark)"); return query; }
  });
  vm.runInContext(read("offscreen.js"), context);
  assert.deepEqual(sent.map(m => ({ ...m })), [{ type: "NIV_THEME", dark: false }]);
  query.matches = true;
  query.listeners.forEach(fn => fn());
  assert.deepEqual({ ...sent.at(-1) }, { type: "NIV_THEME", dark: true });
  assert.equal(typeof onMessage, "function");
});

test("the popup reports light/dark mode too, as a backup", () => {
  assert.match(read("popup.js"), /sendMessage\(\{ type: "NIV_THEME", dark: matchMedia\("\(prefers-color-scheme: dark\)"\)\.matches \}\)/);
});

test("Settings → Toolbar icon: Black and White pin the icon, even when NIV_THEME arrives", async () => {
  const f = background({ nivToolbarIcon: "white" });
  f.send({ type: "NIV_THEME", dark: false }, OFFSCREEN);
  await tick();
  assert.deepEqual({ ...f.icons.at(-1) }, DARK);
  f.choose("black");
  await tick();
  assert.deepEqual({ ...f.icons.at(-1) }, LIGHT);
  f.send({ type: "NIV_THEME", dark: true }, OFFSCREEN);
  await tick();
  assert.deepEqual({ ...f.icons.at(-1) }, LIGHT);
});

test("Match Chrome (the default) goes back to following Chrome's light/dark mode", async () => {
  const f = background({ nivToolbarIcon: "white" });
  f.send({ type: "NIV_THEME", dark: false }, OFFSCREEN);
  await tick();
  assert.deepEqual({ ...f.icons.at(-1) }, DARK);
  f.choose("auto");
  await tick();
  assert.deepEqual({ ...f.icons.at(-1) }, LIGHT);
  f.send({ type: "NIV_THEME", dark: true }, OFFSCREEN);
  await tick();
  assert.deepEqual({ ...f.icons.at(-1) }, DARK);
  assert.equal(f.session.nivChromeDark, true);
  // Unknown values count as Match Chrome.
  f.choose("purple");
  await tick();
  assert.deepEqual({ ...f.icons.at(-1) }, DARK);
});

test("the toolbar icon choice is applied again on browser start and install", async () => {
  for (const event of ["chrome.runtime.onInstalled", "chrome.runtime.onStartup"]) {
    const white = background({ nivToolbarIcon: "white" });
    white.listeners[event].forEach(fn => fn({ reason: "update" }));
    await tick();
    assert.deepEqual({ ...white.icons.at(-1) }, DARK, event);
    // Match Chrome after a worker restart: the last light/dark reading is kept in session storage.
    const auto = background({}, { nivChromeDark: true });
    auto.listeners[event].forEach(fn => fn({ reason: "update" }));
    await tick();
    assert.deepEqual({ ...auto.icons.at(-1) }, DARK, event);
    assert.equal(auto.created.length, 1, event);
  }
});

test("Settings has a Toolbar icon row: Match Chrome, Black, White, with a plain hint", () => {
  const html = read("options.html"), js = read("options.js");
  const row = html.slice(html.indexOf('<span class="name">Toolbar icon</span>'));
  assert.match(row, /Pick White if you use a dark Chrome theme\./);
  assert.match(row, /class="segmented" role="radiogroup" aria-label="Toolbar icon"/);
  const values = [...row.slice(0, row.indexOf("</div>")).matchAll(/name="toolbar-icon" value="(\w+)"><span>([^<]+)</g)].map(m => [m[1], m[2]]);
  assert.deepEqual(values, [["auto", "Match Chrome"], ["black", "Black"], ["white", "White"]]);
  assert.match(js, /chrome\.storage\.local\.set\(\{ nivToolbarIcon: input\.value \}\)/);
  assert.match(js, /: "auto";/);
  assert.match(js, /sendMessage\(\{ type: "NIV_THEME", dark: matchMedia\("\(prefers-color-scheme: dark\)"\)\.matches \}\)/);
});
