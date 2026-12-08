#!/usr/bin/env node
// Highlights and memory (1.15) in a real, headless Google Chrome, with an
// OPFS folder standing in for the library folder and made-up books only.
// It checks, step by step:
//   1. a highlight made with real mouse input (drag over words, press a
//      colour) is drawn at once, saved, and comes back after a reload;
//   2. the why-note typed under it is saved (and Esc closes the card);
//   3. clicking the highlight opens its card again;
//   4. the highlight reaches .niv/state/<fp>.json and the readable notes;
//   5. the end-of-chapter card appears once, waits while Niv reads aloud,
//      and the answer lands in the notes under the chapter's title;
//   6. the Highlights page lists, groups and searches 2,000 made-up
//      highlights with no long task, and opens a book at its highlight, lit;
//   7. a due card shows in the panel and "Remembered" moves it on.
//
//   node tests/chrome/highlights.mjs [--count 2000] [--shots] [--timeout 60000]
//
// Prints one JSON line. --shots writes light and dark screenshots to
// tests/chrome/out/ (gitignored). Nothing is written outside a temporary
// Chrome profile; no server is started.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// NIV_EXTENSION_DIR: test another build, e.g. the unzipped store package.
const extensionDir = process.env.NIV_EXTENSION_DIR ? resolve(process.env.NIV_EXTENSION_DIR) : resolve(here, "..", "..");
const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const COUNT = Number(option("count", 2000));
const SHOTS = args.includes("--shots");
const timeout = Number(option("timeout", 60000));
// Google Chrome where it usually is (macOS, else on the PATH), or CHROME=/path.
const chrome = process.env.CHROME || (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");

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




// A made-up book in three chapters (Markdown, so the file reader makes a rail).
const para = (n, words) => Array.from({ length: n }, (_, i) => `${words} Line ${i + 1} of the made-up story walks along the pier and back again.`).join("\n\n");
const BOOK = [
  "# Chapter One: The Keeper", para(28, "The lamp turned slowly over the water."),
  "The keeper counted every boat before the tide came in.",
  para(10, "Gulls argued on the railing."),
  "# Chapter Two: The Fog", para(34, "Fog arrived like a rumour from the north."),
  "# Chapter Three: Salt", para(34, "Salt dried white on the rails."),
  "# Chapter Four: Morning", para(30, "Morning came without asking anyone.")
].join("\n\n");
const PHRASE = "The keeper counted every boat before the tide came in.";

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
  await page("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_HELPERS + "\nwindow.NivChapterPrompt = { minMs: 0 };" });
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
  const mouse = (type, x, y, extra = {}) => page("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...extra });
  const centerOf = async selector => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const click = async selector => {
    const box = await centerOf(selector);
    await mouse("mouseMoved", box.x, box.y, { button: "none" });
    await mouse("mousePressed", box.x, box.y, { buttons: 1 });
    await mouse("mouseReleased", box.x, box.y);
  };
  const press = async selector => { const box = await centerOf(selector); await mouse("mousePressed", box.x, box.y, { buttons: 1 }); return box; };
  const key = async (name, code, keyCode) => {
    await page("Input.dispatchKeyEvent", { type: "keyDown", key: name, code, windowsVirtualKeyCode: keyCode });
    await page("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode: keyCode });
  };
  const shot = async name => {
    if (!SHOTS) return;
    for (const scheme of ["light", "dark"]) {
      await page("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
      await sleep(300);
      const { data } = await page("Page.captureScreenshot", { format: "png" });
      mkdirSync(join(here, "out"), { recursive: true });
      writeFileSync(join(here, "out", `highlights-${name}-${scheme}.png`), Buffer.from(data, "base64"));
    }
    await page("Emulation.setEmulatedMedia", { features: [] });
  };
  // Where the words are on screen, from a Range over the phrase.
  const phraseBox = `(() => {
    const root = document.getElementById("niv-pdf-document");
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.nodeValue.indexOf(${JSON.stringify(PHRASE.slice(0, 20))});
      if (at < 0) continue;
      node.parentElement.scrollIntoView({ block: "center" });
      const range = document.createRange();
      range.setStart(node, at); range.setEnd(node, at + ${PHRASE.length});
      const rects = [...range.getClientRects()];
      const first = rects[0], last = rects.at(-1);
      return { x1: first.left + 1, y1: first.top + first.height / 2, x2: last.right - 1, y2: last.top + last.height / 2,
        mx: first.left + Math.min(60, first.width / 2), my: first.top + first.height / 2 };
    }
    return null;
  })()`;
  const readerReady = "['ready', 'error'].includes(document.documentElement.dataset.nivDocumentState) && !window.__nivOld";
  const docExpr = "NivStore.docIdFor(location, document.title)";
  const result = { count: COUNT };
  globalThis.__nivResult = result;
  globalThis.__nivEvaluate = evaluate;

  // 0. The made-up folder with the book.
  await go(`${base}/library.html`);
  await evaluate(`(async () => {
    await nivWrite("Books/Made-up Lighthouse.md", ${JSON.stringify(BOOK)});
    await nivWrite("Papers/Tiny Lantern Paper.pdf", ${TINY_PDF});
    await NivLibrary.setFolder(await nivFolder());
    return NivLibrary.state;
  })()`);
  const bookUrl = `${base}/file-viewer.html?lib=${encodeURIComponent("Books/Made-up Lighthouse.md")}`;
  await go(bookUrl);
  await waitFor(readerReady);
  await waitFor("document.documentElement.dataset.nivHighlights === '0/0'", 10000);

  // 1. Real mouse: drag over the phrase, then press the yellow dot.
  const box = await evaluate(phraseBox);
  await mouse("mouseMoved", box.x1, box.y1, { button: "none" });
  await mouse("mousePressed", box.x1, box.y1, { buttons: 1 });
  for (let i = 1; i <= 8; i++) await mouse("mouseMoved", box.x1 + (box.x2 - box.x1) * i / 8, box.y1 + (box.y2 - box.y1) * i / 8, { buttons: 1 });
  await mouse("mouseReleased", box.x2, box.y2);
  await waitFor("!document.querySelector('.niv-select-pop').hidden", 3000);
  result.selected = await evaluate("getSelection().toString().trim()");
  const swatch = await press(".niv-select-pop .hl-swatch[data-color=yellow]");
  // Drawn on press, before the button comes up.
  result.drawnBeforeRelease = await evaluate("new Promise(r => requestAnimationFrame(() => r(CSS.highlights.get('niv-hl-yellow')?.size === 1)))");
  await mouse("mouseReleased", swatch.x, swatch.y);
  result.drawnText = await evaluate("[...CSS.highlights.get('niv-hl-yellow')][0].toString().trim()");
  await waitFor("document.querySelector('.niv-hl-card.open') && document.activeElement?.classList.contains('hl-why')", 3000);
  result.cardPrompt = await evaluate("document.querySelector('.hl-why').placeholder");
  await sleep(450);
  await shot("reader-card");

  // 2. The why-note, typed; Esc closes the card.
  await page("Input.insertText", { text: "Care is repetition, made-up and true." });
  await key("Escape", "Escape", 27);
  await waitFor("!document.querySelector('.niv-hl-card.open')", 3000);
  result.noteSaved = await waitFor(`NivStore.get("highlights", ${docExpr}).then(r => r?.items?.some(i => i.note === "Care is repetition, made-up and true." && i.review))`, 5000) >= 0;

  // 3. Reload: it is found again and drawn; a click opens the card.
  await evaluate("window.__nivOld = 1");
  await page("Page.reload", {});
  await waitFor(readerReady);
  await waitFor("document.documentElement.dataset.nivHighlights === '1/1'", 10000);
  result.afterReload = await evaluate("[...CSS.highlights.get('niv-hl-yellow')][0].toString().trim()");
  const again = await evaluate(phraseBox);
  await mouse("mouseMoved", again.mx, again.my, { button: "none" });
  await mouse("mousePressed", again.mx, again.my, { buttons: 1 });
  await mouse("mouseReleased", again.mx, again.my);
  await waitFor("document.querySelector('.niv-hl-card.open')", 3000);
  result.clickOpensNote = await evaluate("document.querySelector('.hl-why').value");
  await key("Escape", "Escape", 27);
  result.readerLongestTaskMs = Math.round(await evaluate("window.__nivLongest"));

  // 4. In the library folder.
  const fp = await evaluate("document.documentElement.dataset.nivContentFp");
  const statePath = `.niv/state/${fp}.json`;
  result.stateMs = await waitFor(`nivRead(${JSON.stringify(statePath)}).then(t => !!t && t.includes("counted every boat") && t.includes("Care is repetition"))`, 10000);
  result.stateFormat = await evaluate(`nivRead(${JSON.stringify(statePath)}).then(t => { const d = JSON.parse(t); return d.format + "." + d.minor + " " + d.records.highlights.items.length; })`);
  result.mdHasHighlight = await waitFor("nivRead('.niv/notes/Made-up Lighthouse.md').then(t => !!t && t.includes('## Highlights') && t.includes('counted every boat'))", 10000) >= 0;

  // 5. End of a chapter: scroll from chapter one into chapter two.
  const toHeading = n => evaluate(`(() => { const h = [...document.querySelectorAll("#niv-pdf-document h1, #niv-pdf-document h2")].find(e => e.textContent.includes(${JSON.stringify(n)}));
    window.scrollTo(0, h.getBoundingClientRect().top + scrollY - 80); dispatchEvent(new Event("scroll")); return !!h; })()`);
  await toHeading("Chapter One");
  await sleep(500);
  await toHeading("Chapter Two");
  await waitFor("document.querySelector('.niv-chapter-card.open')", 5000);
  result.chapterAsked = await evaluate("document.querySelector('.niv-chapter-card .cc-title').textContent");
  await sleep(400);
  await shot("chapter-card");
  await click(".niv-chapter-card .cc-text");
  await page("Input.insertText", { text: "The keeper keeps count so the boats come home." });
  await key("Enter", "Enter", 13);
  await waitFor("document.querySelector('.niv-chapter-card').hidden", 3000);
  await waitFor(`NivStore.get("highlights", ${docExpr}).then(r => r?.items?.some(i => i.kind === "summary" && i.review && /boats come home/.test(i.text)))`, 5000);
  result.summaryInNotes = await waitFor(`NivStore.get("notes", ${docExpr}).then(n => /<h3>Chapter One: The Keeper<\\/h3><p class="note-summary">The keeper keeps count/.test(n?.html || ""))`, 5000) >= 0;
  // Back and forward again: never asked twice.
  await toHeading("Chapter One");
  await sleep(500);
  await toHeading("Chapter Two");
  await sleep(900);
  result.askedTwice = await evaluate("!document.querySelector('.niv-chapter-card').hidden");
  // While reading aloud it waits for a pause.
  await evaluate("document.documentElement.setAttribute('data-niv-playing', '')");
  await toHeading("Chapter Three");
  await sleep(900);
  result.shownWhilePlaying = await evaluate("!document.querySelector('.niv-chapter-card').hidden");
  await evaluate("document.documentElement.removeAttribute('data-niv-playing'); document.dispatchEvent(new CustomEvent('niv:playback', { detail: { playing: false } }))");
  await waitFor("document.querySelector('.niv-chapter-card.open')", 3000);
  result.shownAfterPause = await evaluate("document.querySelector('.niv-chapter-card .cc-title').textContent");
  await click(".niv-chapter-card .cc-later");

  // 5b. The PDF reader: the same, with real mouse input, and back after a reload.
  await go(`${base}/pdf-viewer.html?lib=${encodeURIComponent("Papers/Tiny Lantern Paper.pdf")}`);
  await waitFor(readerReady);
  await waitFor("document.documentElement.dataset.nivHighlights === '0/0'", 10000);
  const pdfBox = await evaluate(phraseBox.replace(JSON.stringify(PHRASE.slice(0, 20)), '"tiny paper about"').replace("at + " + PHRASE.length, "at + 25"));
  await mouse("mouseMoved", pdfBox.x1, pdfBox.y1, { button: "none" });
  await mouse("mousePressed", pdfBox.x1, pdfBox.y1, { buttons: 1 });
  for (let i = 1; i <= 6; i++) await mouse("mouseMoved", pdfBox.x1 + (pdfBox.x2 - pdfBox.x1) * i / 6, pdfBox.y1, { buttons: 1 });
  await mouse("mouseReleased", pdfBox.x2, pdfBox.y2);
  await waitFor("!document.querySelector('.niv-select-pop').hidden", 3000);
  const pdfDot = await press(".niv-select-pop .hl-swatch[data-color=green]");
  await mouse("mouseReleased", pdfDot.x, pdfDot.y);
  await key("Escape", "Escape", 27);
  await waitFor(`NivStore.get("highlights", ${docExpr}).then(r => r?.items?.length === 1)`, 5000);
  await evaluate("window.__nivOld = 1");
  await page("Page.reload", {});
  await waitFor(readerReady);
  await waitFor("document.documentElement.dataset.nivHighlights === '1/1'", 10000);
  result.pdfAfterReload = await evaluate("[...CSS.highlights.get('niv-hl-green')][0].toString().trim()");
  result.pdfPage = await evaluate(`NivStore.get("highlights", ${docExpr}).then(r => r.items[0].page + " " + r.items[0].anchor.extractorVersion)`);

  // 6. The Highlights page with COUNT made-up highlights (40 books).
  await go(`${base}/highlights.html`);
  await evaluate(`(async () => {
    const colors = ["accent", "yellow", "green", "blue"], langs = [["en", "The made-up harbor keeps its lamps lit for"], ["es", "El puerto inventado guarda sus faroles para"], ["he", "הנמל המומצא שומר על הפנסים שלו עבור"]];
    const start = Date.UTC(2025, 0, 1), span = 700 * 86400000, books = 40, per = Math.ceil(${COUNT} / books);
    const puts = [];
    for (let b = 0; b < books; b++) {
      const items = [];
      for (let i = 0; i < per && b * per + i < ${COUNT}; i++) {
        const n = b * per + i, [lang, words] = langs[n % 3], at = start + Math.floor(span * ((n * 7919) % 1000) / 1000);
        items.push({ id: "seed" + n, kind: "highlight", text: words + " sailor number " + n + (n % 50 === 7 ? " under the lantern" : ""), key: (i % 30) + "|seed" + n,
          page: String(i % 30), label: String(i % 30), chapter: "Made-up chapter " + (i % 6), color: colors[n % 4], note: n % 5 ? "" : "A made-up note " + n,
          lang, createdAt: at, updatedAt: at, deleted: false });
      }
      if (b === 0) items.push({ id: "col:Sea", kind: "collection", name: "Sea", updatedAt: start, deleted: false });
      puts.push(NivStore.put("highlights", { id: "/file-viewer.html?lib=Seed%2FBook" + b + ".md|Made-up Seed Book " + b, docId: "x", title: "Made-up Seed Book " + b, items }));
    }
    // One with a note that is due: the panel's card.
    puts.push(NivStore.put("highlights", { id: "/file-viewer.html?lib=Seed%2FDue.md|Made-up Due Book", title: "Made-up Due Book", items: [
      { id: "due1", kind: "highlight", text: "Every lighthouse is a promise kept in the dark.", key: "3|due", page: "3", label: "3", color: "green",
        note: "Promises are kept by repetition.", lang: "en", createdAt: start, updatedAt: start, deleted: false,
        review: { step: 1, due: Date.now() - 2 * 86400000, last: start, count: 1 } }] }));
    await Promise.all(puts);
  })()`);
  const started = Date.now();
  await go(`${base}/highlights.html`);
  await waitFor("document.documentElement.dataset.nivHighlightsState === 'ready'");
  result.pageReadyMs = Date.now() - started;
  result.pageRows = await evaluate("document.querySelectorAll('.hl-row').length");
  result.pageGroups = await evaluate("document.querySelectorAll('.hl-group').length");
  result.pageLoadLongestTaskMs = Math.round(await evaluate("window.__nivLongest"));
  await shot("page-books");
  await evaluate("document.documentElement.dataset.nivHighlightsState = 'busy'");
  await click("#hl-group button[data-by=month]");
  await waitFor("document.documentElement.dataset.nivHighlightsState === 'ready'");
  result.monthGroups = await evaluate("document.querySelectorAll('.hl-group').length");
  result.monthLongestTaskMs = Math.round(await evaluate("window.__nivLongest"));
  await evaluate("document.documentElement.dataset.nivHighlightsState = 'busy'");
  await click("#hl-group button[data-by=lang]");
  await waitFor("document.documentElement.dataset.nivHighlightsState === 'ready'");
  result.langGroups = await evaluate("[...document.querySelectorAll('.hl-group h2')].map(h => h.textContent).join(', ')");
  result.langLongestTaskMs = Math.round(await evaluate("window.__nivLongest"));
  await evaluate("document.documentElement.dataset.nivHighlightsState = 'busy'");
  await click("#hl-search");
  await page("Input.insertText", { text: "lantern" });
  await waitFor("document.documentElement.dataset.nivHighlightsState === 'ready'");
  result.searchLantern = await evaluate("document.querySelectorAll('.hl-row').length");
  result.markdownLines = await evaluate("NivHighlightsPage.markdown().split('\\n').filter(l => l.startsWith('> ')).length");
  result.pageLongestTaskMs = Math.round(await evaluate("window.__nivLongest"));
  // Open the real highlight from the page: the book opens there, lit.
  await evaluate("document.documentElement.dataset.nivHighlightsState = 'busy'");
  await evaluate("document.getElementById('hl-search').select()");
  await page("Input.insertText", { text: "counted every boat" });
  await waitFor("document.documentElement.dataset.nivHighlightsState === 'ready' && document.querySelectorAll('.hl-row').length === 1");
  await shot("page-search");
  await evaluate("window.__nivOld = 1");
  await click("a.hl-row");
  await waitFor(readerReady);
  await waitFor("!!document.documentElement.dataset.nivHighlightOpened", 10000);
  result.openedLit = await evaluate("CSS.highlights.get('niv-hl-focus')?.size === 1 && location.hash.startsWith('#niv-hl=')");
  result.litInView = await evaluate("(() => { const r = [...CSS.highlights.get('niv-hl-focus')][0].getBoundingClientRect(); return r.top > 0 && r.bottom < innerHeight; })()");
  await shot("reader-lit");

  // 7. The panel shows the due card.
  await go(`${base}/popup.html`);
  await waitFor("document.documentElement.dataset.nivRecall === 'due1'", 10000);
  result.panelCard = await evaluate("document.getElementById('recall-quote').textContent + ' | ' + document.getElementById('recall-note').textContent");
  await shot("panel-card");
  await click("#recall-ok");
  await waitFor("document.documentElement.dataset.nivRecall === 'answered:due1'", 5000);
  result.nextDueDays = await evaluate(`NivStore.list("highlights").then(rs => { const i = rs.flatMap(r => r.items).find(i => i.id === "due1"); return Math.round((i.review.due - Date.now()) / 86400000); })`);
  // Reopened the same day: no second card (1 a day).
  await go(`${base}/popup.html`);
  await sleep(600);
  result.secondCardSameDay = await evaluate("!document.getElementById('recall').hidden");

  // The long-task watcher itself works: a deliberate 120 ms busy loop shows up.
  await evaluate("setTimeout(() => { const end = performance.now() + 120; while (performance.now() < end); }, 0), 1");
  await sleep(300);
  result.watcherSeesBusyLoop = await evaluate("window.__nivLongest >= 100");
  result.errors = await evaluate("window.__nivErrors.slice(0, 5)");
  const ok = result.watcherSeesBusyLoop && !result.errors.length && result.drawnBeforeRelease && result.pdfAfterReload === "tiny paper about lanterns" && result.drawnText === PHRASE && result.noteSaved && result.afterReload === PHRASE && result.clickOpensNote.startsWith("Care is")
    && result.mdHasHighlight && /^2\.1 1$/.test(result.stateFormat) && /Chapter One/.test(result.chapterAsked) && result.summaryInNotes
    && !result.askedTwice && !result.shownWhilePlaying && /Chapter Two/.test(result.shownAfterPause)
    && result.pageRows === COUNT + 4 && result.searchLantern === COUNT / 50 + 1 && result.openedLit && result.litInView
    && /promise kept/.test(result.panelCard) && result.nextDueDays === 7 && !result.secondCardSameDay
    && result.pageLongestTaskMs < 50 && result.readerLongestTaskMs < 50;
  result.ok = ok;
  console.log(JSON.stringify(result));
  clearTimeout(killer);
  await finish(ok ? 0 : 1);
} catch (error) {
  console.error(error.message);
  if (globalThis.__nivResult) {
    const look = await globalThis.__nivEvaluate(`({ state: document.documentElement.dataset.nivDocumentState, hl: document.documentElement.dataset.nivHighlights,
      url: location.href, errors: window.__nivErrors || [] })`).catch(e => String(e));
    console.error(JSON.stringify({ ...globalThis.__nivResult, look }));
  }
  clearTimeout(killer);
  await finish(1);
}
