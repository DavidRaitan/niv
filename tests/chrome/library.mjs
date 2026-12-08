#!/usr/bin/env node
// The library folder in a real, headless Google Chrome. An OPFS folder
// (navigator.storage.getDirectory()) stands in for the folder the user
// picks, filled with made-up files: a few books plus 400 small text files.
// It checks, step by step:
//   1. the library page lists the readable files (not .niv, not photos),
//      and how fast: readyMs and the longest main-thread task;
//   2. clicking a row opens the file in Niv's reader (?lib=);
//   3. a note typed in the reader appears in .niv (state JSON + readable .md);
//   4. a .niv file edited "by another computer" merges when the book reopens;
//   5. "Keep in my library" copies a served file into the folder (real click);
//   6. a PDF in the folder opens in the PDF reader.
//
//   node tests/chrome/library.mjs [--files 400] [--timeout 60000]
//
// Prints one JSON line with every result. Needs Google Chrome
// (or CHROME=/path). Nothing is written outside a temporary
// Chrome profile; the only server is the one-file server inside this script.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// NIV_EXTENSION_DIR: test another build, e.g. the unzipped store package.
const extensionDir = process.env.NIV_EXTENSION_DIR ? resolve(process.env.NIV_EXTENSION_DIR) : resolve(here, "..", "..");
const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const FILES = Number(option("files", 400));
const SHOTS = args.includes("--shots"); // light and dark screenshots in tests/chrome/out/
const timeout = Number(option("timeout", 60000));
// Google Chrome where it usually is (macOS, else on the PATH), or CHROME=/path.
const chrome = process.env.CHROME || (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");

// A made-up text file served over http, for "Keep in my library".
const SERVED = Array.from({ length: 4000 }, (_, i) => `Made-up served line ${i}: the lantern keeper counts the boats.`).join("\n");
const server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
  res.end(SERVED);
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const servedUrl = `http://127.0.0.1:${server.address().port}/Served%20Lantern%20Notes.txt`;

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
  server.close();
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
  process.exit(code);
}
const killer = setTimeout(() => { console.error("Timed out"); finish(1); }, timeout * 3);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// In-page helpers: the OPFS stand-in folder, read and write by path.
const PAGE_HELPERS = `
  window.nivFolder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("Niv Library", { create: true });
  window.nivAt = async (path, create = false) => {
    const parts = path.split("/"); let dir = await nivFolder();
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create });
    return dir.getFileHandle(parts.at(-1), { create });
  };
  window.nivRead = async path => { try { return await (await (await nivAt(path)).getFile()).text(); } catch { return null; } };
  window.nivWrite = async (path, data) => { const w = await (await nivAt(path, true)).createWritable(); await w.write(data); await w.close(); };
  window.nivList = async dirPath => { let dir = await nivFolder(); for (const p of dirPath.split("/").filter(Boolean)) dir = await dir.getDirectoryHandle(p);
    const names = []; for await (const [name] of dir.entries()) names.push(name); return names.sort(); };
  window.__nivErrors = [];
  addEventListener("error", e => window.__nivErrors.push(String(e.message)));
  addEventListener("unhandledrejection", e => window.__nivErrors.push(String(e.reason?.stack || e.reason)));
  { const original = console.error; console.error = (...a) => { window.__nivErrors.push(a.map(x => String(x?.stack || x)).join(" ")); original(...a); }; }
  window.__nivLongest = 0;
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) window.__nivLongest = Math.max(window.__nivLongest, e.duration); })
    .observe({ type: "longtask", buffered: true }); } catch {}`;

// A tiny made-up PDF with a correct cross-reference table.
const TINY_PDF = `(() => {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    null, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const stream = "BT /F1 14 Tf 20 120 Td (A made-up tiny paper about lanterns.) Tj ET";
  objects[3] = "<< /Length " + stream.length + " >>\\nstream\\n" + stream + "\\nendstream";
  let out = "%PDF-1.4\\n"; const offsets = [];
  objects.forEach((body, i) => { offsets.push(out.length); out += (i + 1) + " 0 obj\\n" + body + "\\nendobj\\n"; });
  const xref = out.length;
  out += "xref\\n0 " + (objects.length + 1) + "\\n0000000000 65535 f \\n" + offsets.map(o => String(o).padStart(10, "0") + " 00000 n \\n").join("");
  out += "trailer\\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\\nstartxref\\n" + xref + "\\n%%EOF\\n";
  return out;
})()`;

try {
  const { id } = await send("Extensions.loadUnpacked", { path: extensionDir });
  const base = `chrome-extension://${id}`;
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  await page("Page.enable");
  await page("Runtime.enable");
  await page("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await page("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_HELPERS });
  const evaluate = async expression => {
    const { result, exceptionDetails } = await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const waitFor = async (expression, ms = timeout) => {
    const since = Date.now();
    while (Date.now() - since < ms) {
      const value = await evaluate(expression).catch(() => null);
      if (value) return Date.now() - since;
      await sleep(40);
    }
    throw new Error(`Waited too long for: ${expression}`);
  };
  const go = async url => { await evaluate("window.__nivOld = 1").catch(() => {}); await page("Page.navigate", { url }); await waitFor("!window.__nivOld && document.readyState === 'complete'"); };
  const click = async selector => {
    const box = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect(); return { x: r.left + Math.min(40, r.width / 2), y: r.top + r.height / 2 }; })()`);
    await page("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
    await page("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1, buttons: 1 });
    await page("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 });
  };
  const shot = async name => {
    if (!SHOTS) return;
    for (const scheme of ["light", "dark"]) {
      await page("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
      await sleep(250);
      const { data } = await page("Page.captureScreenshot", { format: "png" });
      mkdirSync(join(here, "out"), { recursive: true });
      writeFileSync(join(here, "out", `library-${name}-${scheme}.png`), Buffer.from(data, "base64"));
    }
    await page("Emulation.setEmulatedMedia", { features: [] });
  };
  const readerReady = "['ready', 'error'].includes(document.documentElement.dataset.nivDocumentState) && !window.__nivOld";
  const result = { files: FILES };
  globalThis.__nivResult = result;
  globalThis.__nivEvaluate = evaluate;

  // 0. The made-up folder, chosen the way the picker would (setFolder).
  await go(`${base}/library.html`);
  await evaluate(`(async () => {
    await nivWrite("Books/Made-up Garden.md", "# Made-up Garden\\n\\nThe made-up gardener plants lanterns instead of tulips. " + "Rows of light grow slowly. ".repeat(40));
    await nivWrite("Books/Plain Notes.txt", "A plain made-up text about a quiet harbor.");
    await nivWrite("Papers/Tiny Lantern Paper.pdf", ${TINY_PDF});
    await nivWrite("photo.jpg", "not a book");
    await nivWrite(".niv/leftover.txt", "Niv's own folder is never listed");
    const shelf = [];
    for (let i = 1; i <= ${FILES}; i++) shelf.push(nivWrite("Shelf/Story " + String(i).padStart(3, "0") + ".txt", "Made-up story number " + i + ". The fox counts stars."));
    await Promise.all(shelf);
    await NivLibrary.setFolder(await nivFolder());
    return NivLibrary.state;
  })()`);

  // 1. The list, timed from navigation to the rows being in.
  const started = Date.now();
  await go(`${base}/library.html`);
  await waitFor("document.documentElement.dataset.nivLibraryState === 'ready'");
  result.readyMs = Date.now() - started;
  result.rows = await evaluate("document.querySelectorAll('.lib-row').length");
  result.listedNivOrPhoto = await evaluate("[...document.querySelectorAll('.lib-row')].some(a => /leftover|photo/.test(a.title))");
  await waitFor("document.documentElement.dataset.nivLibrarySync === 'done'");
  await shot("list");
  // Search and sort, with real typing.
  await click("#lib-search");
  await page("Input.insertText", { text: "garden" });
  await waitFor("[...document.querySelectorAll('.lib-row')].length === 1");
  result.searchGarden = await evaluate("document.querySelector('.lib-row .lib-name').textContent");
  result.libraryLongestTaskMs = Math.round(await evaluate("window.__nivLongest"));

  // 2. Open the row.
  await click(".lib-row");
  await waitFor(readerReady);
  result.openedUrl = (await evaluate("location.pathname + location.search")).replace(/^\/+/, "");
  result.openedState = await evaluate("document.documentElement.dataset.nivDocumentState");
  result.openedText = await evaluate("document.getElementById('niv-pdf-document').textContent.includes('plants lanterns instead of tulips')");
  result.readerLongestTaskMs = Math.round(await evaluate("window.__nivLongest"));

  // 3. A note typed in the reader goes to .niv.
  await click(".sidebar-toggle");
  await waitFor("document.querySelector('#niv-notes.open') !== null");
  await sleep(700); // the panel slides in
  await click(".notes-text");
  await waitFor("document.activeElement?.classList.contains('notes-text')", 3000);
  await page("Input.insertText", { text: "My made-up thought about lantern rows." });
  const fp = await evaluate("document.documentElement.dataset.nivContentFp");
  result.fingerprint = fp;
  const statePath = `.niv/state/${fp}.json`;
  result.noteWrittenMs = await waitFor(`nivRead(${JSON.stringify(statePath)}).then(t => !!t && t.includes("lantern rows"))`, 10000);
  result.nivNotes = await evaluate("nivList('.niv/notes')");
  result.mdHasNote = await evaluate("nivRead('.niv/notes/Made-up Garden.md').then(t => !!t && t.includes('lantern rows'))");

  // 4. "Another computer" edits the state file; reopening merges it.
  await evaluate(`(async () => {
    const data = JSON.parse(await nivRead(${JSON.stringify(statePath)}));
    data.records.notes = { ...data.records.notes, html: data.records.notes.html + "<p>Added on another computer.</p>",
      text: data.records.notes.text + "\\nAdded on another computer.", updatedAt: Date.now() + 5000 };
    await nivWrite(${JSON.stringify(statePath)}, JSON.stringify(data));
  })()`);
  await evaluate("window.__nivOld = 1");
  await page("Page.reload", {});
  await waitFor(readerReady);
  await waitFor("document.querySelector('.notes-text')?.textContent.includes('Added on another computer')", 10000);
  result.mergedOnReopen = true;
  result.mergedKeepsOwn = await evaluate("document.querySelector('.notes-text').textContent.includes('lantern rows')");

  // 5. Keep in my library, from a web address (a real click).
  await go(`${base}/file-viewer.html?url=${encodeURIComponent(servedUrl)}`);
  await waitFor(readerReady);
  await waitFor("!document.getElementById('keep-in-library').hidden", 10000);
  await shot("reader-keep");
  await click("#keep-in-library");
  await waitFor("/Kept in your library|Already/.test(document.getElementById('keep-in-library').textContent)", 20000);
  result.keepButton = await evaluate("document.getElementById('keep-in-library').textContent");
  result.keptSameSize = await evaluate(`nivRead("Served Lantern Notes.txt").then(t => t && new TextEncoder().encode(t).length)`) === Buffer.byteLength(SERVED);

  // 6. A PDF in the folder opens in the PDF reader.
  await go(`${base}/pdf-viewer.html?lib=${encodeURIComponent("Papers/Tiny Lantern Paper.pdf")}`);
  await waitFor(readerReady);
  result.pdfState = await evaluate("document.documentElement.dataset.nivDocumentState");
  result.pdfText = await evaluate("document.getElementById('niv-pdf-document').textContent.includes('tiny paper about lanterns')");

  // The library again: the kept file is listed, the garden book shows its note.
  await go(`${base}/library.html`);
  await waitFor("document.documentElement.dataset.nivLibrarySync === 'done'");
  result.rowsAfterKeep = await evaluate("document.querySelectorAll('.lib-row').length");
  result.gardenHasNoteDot = await evaluate("[...document.querySelectorAll('.lib-row')].some(a => a.title === 'Books/Made-up Garden.md' && !a.querySelector('.lib-note').hidden)");

  result.libraryAgainLongestTaskMs = Math.round(await evaluate("window.__nivLongest"));
  // The long-task watcher itself works: a deliberate 120 ms busy loop shows up.
  await evaluate("setTimeout(() => { const end = performance.now() + 120; while (performance.now() < end); }, 0), 1");
  await sleep(300);
  result.watcherSeesBusyLoop = await evaluate("window.__nivLongest >= 100");

  const ok = result.watcherSeesBusyLoop && result.rows === FILES + 3 && !result.listedNivOrPhoto && result.openedState === "ready" && result.openedText
    && result.mdHasNote && result.mergedKeepsOwn && result.keptSameSize && result.pdfState === "ready" && result.pdfText
    && result.rowsAfterKeep === FILES + 4 && result.gardenHasNoteDot;
  result.ok = ok;
  console.log(JSON.stringify(result));
  clearTimeout(killer);
  await finish(ok ? 0 : 1);
} catch (error) {
  console.error(error.message);
  if (globalThis.__nivResult) {
    const look = await globalThis.__nivEvaluate(`(async () => ({
      state: document.documentElement.dataset.nivDocumentState, fp: document.documentElement.dataset.nivContentFp,
      lib: NivLibrary?.state, pending: NivLibrary?.pendingCount, state_files: await nivList(".niv/state").catch(e => String(e)),
      note: document.querySelector(".notes-text")?.textContent, keep: document.getElementById("keep-in-library")?.outerHTML,
      file: (await nivRead(".niv/state/" + document.documentElement.dataset.nivContentFp + ".json"))?.slice(0, 900),
      localNote: await NivStore.get("notes", NivStore.docIdFor(location, document.title)).catch(e => String(e)), docId: NivStore.docIdFor(location, document.title),
      errors: window.__nivErrors || [] }))()`).catch(e => String(e));
    console.error(JSON.stringify({ ...globalThis.__nivResult, look }));
  }
  clearTimeout(killer);
  await finish(1);
}
