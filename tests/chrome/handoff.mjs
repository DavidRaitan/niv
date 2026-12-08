#!/usr/bin/env node
// The handover from the GitHub copy of Niv to the Chrome Web Store copy, in
// a real, headless Google Chrome with both copies installed side by side.
// The Store copy is the real store build (scripts/package.mjs) given a test
// key, so it gets a known ID; both copies are told that ID instead of the
// real Store ID. Made-up notes only. It checks, step by step:
//   1. the GitHub copy alone changes nothing;
//   2. once the Store copy is there, the GitHub copy pauses (reading off) and
//      the Store copy opens "Bring your notes over" with the right counts;
//   3. a real click on "Bring them over" moves notes, highlights and safe
//      settings, never AI keys or deleted notes;
//   4. the GitHub copy's panel then offers "Remove this copy".
//
//   node tests/chrome/handoff.mjs [--timeout 60000]
//
// Prints one JSON line with every result. Needs Google Chrome (or CHROME=/path).
import { spawn, execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildStore } from "../../scripts/package.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const timeout = Number(option("timeout", 60000));
const chrome = process.env.CHROME || (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");

// A test key and the extension ID Chrome derives from it (sha256, a-p).
const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "der" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
const TEST_ID = [...createHash("sha256").update(publicKey).digest("hex").slice(0, 32)].map(d => String.fromCharCode(97 + parseInt(d, 16))).join("");
const pointAt = dir => {
  const file = join(dir, "niv-handoff.js");
  const text = readFileSync(file, "utf8");
  const next = text.replace(/const STORE_ID = "[a-p]*";/, `const STORE_ID = "${TEST_ID}";`);
  if (next === text) throw new Error("niv-handoff.js has no STORE_ID line to point at the test copy");
  writeFileSync(file, next);
};

// The GitHub copy: the repo's files as they are (dev files included).
const work = mkdtempSync(join(tmpdir(), "niv-handoff-"));
const githubDir = join(work, "github");
for (const file of execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean)) {
  if (/^(tests|project-docs|worker|node_modules)\//.test(file)) continue;
  mkdirSync(dirname(join(githubDir, file)), { recursive: true });
  try { cpSync(join(root, file), join(githubDir, file)); } catch {}
}
pointAt(githubDir);
// The Store copy: the real store build, plus the test key.
const store = buildStore({ root, zip: false });
const storeDir = store.dir;
const manifest = JSON.parse(readFileSync(join(storeDir, "manifest.json"), "utf8"));
manifest.key = publicKey.toString("base64");
writeFileSync(join(storeDir, "manifest.json"), JSON.stringify(manifest, null, 2));
pointAt(storeDir);

const profile = mkdtempSync(join(tmpdir(), "niv-chrome-"));
const browser = spawn(chrome, [
  "--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
  `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
  "--disable-background-networking", "--window-size=1280,900"
], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });

let nextId = 1, buffer = "";
const pending = new Map();
browser.stdio[4].on("data", chunk => {
  buffer += chunk.toString("utf8");
  let end;
  while ((end = buffer.indexOf("\0")) >= 0) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (message.id && pending.has(message.id)) {
      const { ok, reject } = pending.get(message.id);
      pending.delete(message.id);
      message.error ? reject(new Error(`${message.error.message} ${message.error.data || ""}`)) : ok(message.result);
    }
  }
});
function send(method, params = {}, sessionId) {
  const id = nextId++;
  browser.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }) + "\0");
  return new Promise((ok, reject) => pending.set(id, { ok, reject }));
}
let finished = false;
async function finish(code) {
  if (finished) return;
  finished = true;
  try { await Promise.race([send("Browser.close"), new Promise(r => setTimeout(r, 2000))]); } catch {}
  const exited = new Promise(done => browser.once("exit", done));
  browser.kill();
  await Promise.race([exited, new Promise(r => setTimeout(r, 3000))]);
  for (const dir of [profile, work, storeDir]) try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
  process.exit(code);
}
const killer = setTimeout(() => { console.error("Timed out"); finish(1); }, timeout * 3);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// A page to drive: open (or attach to) a target, evaluate in it, click in it.
async function attach(targetId) {
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  await page("Runtime.enable");
  const evaluate = async expression => {
    const { result, exceptionDetails } = await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const waitFor = async (expression, ms = timeout) => {
    const since = Date.now();
    for (;;) {
      try { const value = await evaluate(expression); if (value) return value; } catch {}
      if (Date.now() - since > ms) throw new Error(`Waited too long for ${expression}`);
      await sleep(150);
    }
  };
  const click = async selector => {
    const box = await waitFor(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el || el.hidden || el.disabled) return null;
      const r = el.getBoundingClientRect(); return r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await page("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
  };
  return { page, evaluate, waitFor, click };
}
async function open(url) {
  const { targetId } = await send("Target.createTarget", { url });
  const tab = await attach(targetId);
  await tab.waitFor("document.readyState === 'complete'");
  return tab;
}
async function findTab(prefix, ms = timeout) {
  const since = Date.now();
  for (;;) {
    const { targetInfos } = await send("Target.getTargets");
    const found = targetInfos.find(t => t.type === "page" && t.url.startsWith(prefix));
    if (found) return found;
    if (Date.now() - since > ms) return null;
    await sleep(200);
  }
}
const status = tab => tab.evaluate(`chrome.runtime.sendMessage({ type: "NIV_HANDOFF_STATUS" })`);

const results = { testId: TEST_ID };
const fail = [];
const check = (name, ok, detail) => { results[name] = ok ? "ok" : detail ?? false; if (!ok) fail.push(name); };

try {
  // 1. The GitHub copy alone, with made-up notes, a deleted note, settings and an AI key.
  const { id: oldId } = await send("Extensions.loadUnpacked", { path: githubDir });
  const old = await open(`chrome-extension://${oldId}/options.html`);
  await old.waitFor("globalThis.NivStore && NivStore.ready ? NivStore.ready().then(() => true) : !!globalThis.NivStore");
  await old.evaluate(`(async () => {
    await NivStore.put("notes", { id: "made-up-note-1", docId: "made-up-doc", text: "A made-up note about lanterns." });
    await NivStore.put("notes", { id: "made-up-note-2", docId: "made-up-doc", text: "A second made-up note." });
    await NivStore.put("notes", { id: "made-up-note-gone", docId: "made-up-doc", text: "Deleted." });
    await NivStore.remove("notes", "made-up-note-gone");
    await NivStore.put("highlights", { id: "made-up-hl-1", docId: "made-up-doc", text: "the lantern keeper counts the boats" });
    await chrome.storage.local.set({ ttsSpeed: 1.4, ttsEnabled: true, ttsAutoRead: true, nivAskKeys: { openai: "made-up-not-a-key" } });
    return true;
  })()`);
  const alone = await status(old);
  check("aloneNoChange", alone?.role === "github" && !alone?.storeFound && !alone?.pausedAt, alone);

  // 2. Install the Store copy; the GitHub copy finds it, pauses once and offers.
  const { id: storeId } = await send("Extensions.loadUnpacked", { path: storeDir });
  check("storeIdFromKey", storeId === TEST_ID, storeId);
  const found = await status(old);
  check("githubFoundStore", found?.storeFound && found?.pausedAt, found);
  const paused = await old.evaluate(`chrome.storage.local.get(["ttsEnabled", "ttsAutoRead"])`);
  check("githubPaused", paused.ttsEnabled === false && paused.ttsAutoRead === false, paused);
  const sheet = await findTab(`chrome-extension://${storeId}/handoff.html`);
  check("storePageOpened", !!sheet, "no handoff.html tab");
  if (!sheet) throw new Error("The Store copy did not open handoff.html");
  const page = await attach(sheet.targetId);
  const counts = await page.waitFor(`document.querySelectorAll("#counts li").length ? [...document.querySelectorAll("#counts li")].map(li => li.textContent) : null`);
  check("countsShown", counts.join("|") === "2 notes|1 highlight", counts);

  // 3. A real click on "Bring them over".
  await page.click("#bring");
  const title = await page.waitFor(`document.getElementById("title").textContent === "Your notes are here" ? document.getElementById("title").textContent : (document.getElementById("message").classList.contains("error") ? "ERROR: " + document.getElementById("message").textContent : null)`);
  check("broughtOver", title === "Your notes are here", title);
  // handoff.html has no NivStore: look from one of the Store copy's own pages.
  const mine = await open(`chrome-extension://${storeId}/options.html`);
  await mine.waitFor("!!globalThis.NivStore");
  const arrived = await mine.evaluate(`(async () => ({
    notes: (await NivStore.list("notes")).map(n => n.id).sort(),
    deleted: !!(await NivStore.get("notes", "made-up-note-gone")),
    highlights: (await NivStore.list("highlights")).map(h => h.text),
    settings: await chrome.storage.local.get(["ttsSpeed", "nivAskKeys"])
  }))()`).catch(error => ({ error: String(error) }));
  check("notesArrived", JSON.stringify(arrived.notes) === JSON.stringify(["made-up-note-1", "made-up-note-2"]) && !arrived.deleted, arrived);
  check("highlightsArrived", arrived.highlights?.[0] === "the lantern keeper counts the boats", arrived.highlights);
  check("safeSettingsOnly", arrived.settings?.ttsSpeed === 1.4 && arrived.settings?.nivAskKeys === undefined, arrived.settings);

  // 4. The GitHub copy's panel now offers to remove itself; its notes are untouched.
  const panel = await open(`chrome-extension://${oldId}/popup.html`);
  const action = await panel.waitFor(`(() => { const s = document.getElementById("handoff"); return s && !s.hidden ? document.getElementById("handoff-action").textContent : null; })()`);
  check("panelOffersRemove", /remove/i.test(action), action);
  const kept = await old.evaluate(`NivStore.list("notes").then(list => list.length)`);
  check("oldNotesKept", kept === 2, kept);
  const errors = await page.evaluate("window.__nivErrors || []").catch(() => []);
  check("noPageErrors", !errors.length, errors);
} catch (error) {
  results.error = String(error?.stack || error);
  fail.push("error");
}
console.log(JSON.stringify({ pass: !fail.length, fail, ...results }));
clearTimeout(killer);
await finish(fail.length ? 1 : 0);
