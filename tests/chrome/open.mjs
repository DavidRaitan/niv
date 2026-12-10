#!/usr/bin/env node
// Opens a file in Niv's reader inside a real, headless Google Chrome and
// measures it: time to ready, the longest main-thread task, and anything a
// script asks for. Optionally saves a screenshot.
//
//   node tests/chrome/open.mjs <file> [options]
//
//   --shot <name.png>   save a screenshot (in tests/chrome/out/ unless a path is given)
//   --eval "<js>"       run in the reader once it's ready; may be async; its value is printed
//   --wait <ms>         wait after --eval before the screenshot (default 600)
//   --width/--height    window size (default 1280 x 900), --dpr <n> pixel ratio (default 2)
//   --dark              dark color scheme (default light)
//   --timeout <ms>      give up waiting for ready (default 60000)
//   --early             run --eval once the first pages show, before the book is all in
//   --slow <KB/s>       serve the file this slowly (with its size), like a slow site
//   --loading-shot <name.png> [--loading-ms 2500]  a screenshot while the book is opening
//   --seed "<js>"       run first in another Niv page (popup.html), e.g. to put made-up
//                       data in chrome.storage.local before the reader opens
//   --reload-eval "<js>" after --eval (and the shot), reload the reader, wait for ready,
//                       run this and print its value as "reloaded"
// An --eval script can use real mouse input: await nivInput({ drag: [x1, y1, x2, y2] })
// and await nivInput({ click: [x, y] }) (Input.dispatchMouseEvent).
//
// Prints one JSON line: { file, kind, readyMs, state, longestTaskMs, pages, value }.
// Needs Google Chrome (or CHROME=/path/to/chrome). Nothing is
// written outside tests/chrome/out/ and a temporary Chrome profile.
// Branded Chrome ignores --load-extension, so the extension is loaded over the
// DevTools pipe with Extensions.loadUnpacked.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createReadStream, mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// NIV_EXTENSION_DIR: test another build, e.g. the unzipped store package.
const extensionDir = process.env.NIV_EXTENSION_DIR ? resolve(process.env.NIV_EXTENSION_DIR) : resolve(here, "..", "..");
const outDir = join(here, "out");

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const flag = name => args.includes(`--${name}`);
const VALUED = new Set(["slow", "loading-shot", "loading-ms", "shot", "eval", "wait", "width", "height", "dpr", "timeout", "seed", "reload-eval"]);
const file = args.find((arg, i) => !arg.startsWith("--") && !VALUED.has(args[i - 1]?.slice(2)));
if (!file) {
  console.error("Usage: node tests/chrome/open.mjs <file> [--shot name.png] [--eval js] [--dark]");
  process.exit(2);
}
const filePath = resolve(file);
statSync(filePath);

const width = Number(option("width", 1280)), height = Number(option("height", 900));
const dpr = Number(option("dpr", 2)), timeout = Number(option("timeout", 60000));
// Google Chrome where it usually is (macOS, else on the PATH), or CHROME=/path.
const chrome = process.env.CHROME || (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");

const ext = extname(filePath).toLowerCase();
const isPdf = ext === ".pdf";
const TYPES = { ".pdf": "application/pdf", ".epub": "application/epub+zip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };

// Serve only this one file, on a free port.
const slow = Number(option("slow", 0));
const server = createServer(async (req, res) => {
  const size = statSync(filePath).size;
  res.writeHead(200, { "content-type": TYPES[ext] || "text/plain; charset=utf-8", "access-control-allow-origin": "*", "content-length": size });
  if (!slow) return createReadStream(filePath).pipe(res);
  // Ten small sends a second add up to --slow kilobytes a second.
  const chunk = Math.max(1, Math.round(slow * 1024 / 10));
  for await (const part of createReadStream(filePath, { highWaterMark: chunk })) {
    if (!res.write(part)) await new Promise(done => res.once("drain", done));
    await new Promise(done => setTimeout(done, 100));
  }
  res.end();
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const fileUrl = `http://127.0.0.1:${server.address().port}/${encodeURIComponent(basename(filePath))}`;

const profile = mkdtempSync(join(tmpdir(), "niv-chrome-"));
const browser = spawn(chrome, [
  "--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
  `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
  "--disable-background-networking", `--window-size=${width},${height}`
], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });

// DevTools protocol over the pipe: JSON messages ending in \0.
let nextId = 1, buffer = "";
const pending = new Map(), listeners = [];
browser.stdio[4].on("data", chunk => {
  buffer += chunk.toString("utf8");
  let end;
  while ((end = buffer.indexOf("\0")) >= 0) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (message.id && pending.has(message.id)) {
      const { resolve: ok, reject } = pending.get(message.id);
      pending.delete(message.id);
      message.error ? reject(new Error(`${message.error.message} ${message.error.data || ""}`)) : ok(message.result);
    } else listeners.forEach(listener => listener(message));
  }
});
function send(method, params = {}, sessionId) {
  const id = nextId++;
  browser.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }) + "\0");
  return new Promise((ok, reject) => pending.set(id, { resolve: ok, reject }));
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
const killer = setTimeout(() => { console.error("Timed out"); finish(1); }, timeout + 30000);

try {
  const { id } = await send("Extensions.loadUnpacked", { path: extensionDir });
  const reader = isPdf
    ? `chrome-extension://${id}/pdf-viewer.html?url=${encodeURIComponent(fileUrl)}`
    : `chrome-extension://${id}/file-viewer.html?url=${encodeURIComponent(fileUrl)}`;

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  await page("Page.enable");
  await page("Runtime.enable");
  await page("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: dpr, mobile: false });
  await page("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: flag("dark") ? "dark" : "light" }] });
  // Real mouse input for --eval scripts: `await nivInput({ drag: [x1, y1, x2, y2] })`
  // or `await nivInput({ click: [x, y] })`, in CSS pixels of the page.
  await page("Runtime.addBinding", { name: "__nivInputCall" });
  await page("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__nivInputWaits = new Map(); let __nivInputId = 0;
    window.nivInput = action => new Promise(done => { const id = ++__nivInputId; __nivInputWaits.set(id, done);
      __nivInputCall(JSON.stringify({ id, action })); });` });
  const mouse = (type, x, y, extra = {}) => page("Input.dispatchMouseEvent", { type, x, y, button: "left", ...extra });
  listeners.push(async message => {
    if (message.method !== "Runtime.bindingCalled" || message.params?.name !== "__nivInputCall") return;
    const { id, action } = JSON.parse(message.params.payload);
    try {
      if (action.drag) {
        const [x1, y1, x2, y2] = action.drag;
        await mouse("mouseMoved", x1, y1);
        await mouse("mousePressed", x1, y1, { clickCount: 1, buttons: 1 });
        const steps = action.steps || 10;
        for (let step = 1; step <= steps; step++) {
          await mouse("mouseMoved", x1 + (x2 - x1) * step / steps, y1 + (y2 - y1) * step / steps, { buttons: 1 });
        }
        await mouse("mouseReleased", x2, y2, { clickCount: 1 });
      } else if (action.click) {
        const [x, y] = action.click;
        await mouse("mouseMoved", x, y);
        await mouse("mousePressed", x, y, { clickCount: 1, buttons: 1 });
        await mouse("mouseReleased", x, y, { clickCount: 1 });
      }
    } finally {
      await page("Runtime.evaluate", { expression: `window.__nivInputWaits.get(${id})?.(true)` }).catch(() => {});
    }
  });
  // Record long tasks from the very start of the page.
  await page("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__nivLongest = 0;
    try { new PerformanceObserver(list => { for (const e of list.getEntries())
      window.__nivLongest = Math.max(window.__nivLongest, e.duration); }).observe({ type: "longtask", buffered: true }); } catch {}` });

  const evaluate = async (expression, awaitPromise = true) => {
    const { result, exceptionDetails } = await page("Runtime.evaluate", { expression, awaitPromise, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const runScript = script => evaluate(`(async () => { ${script.includes("return") ? script : `return (${script})`} })()`);

  const seed = option("seed");
  if (seed) {
    await page("Page.navigate", { url: `chrome-extension://${id}/popup.html` });
    for (let i = 0; i < 100 && await evaluate("document.readyState").catch(() => "") !== "complete"; i++) await new Promise(r => setTimeout(r, 50));
    await runScript(seed);
  }

  const started = Date.now();
  await page("Page.navigate", { url: reader });

  const loadingShot = option("loading-shot");
  if (loadingShot) {
    await new Promise(done => setTimeout(done, Number(option("loading-ms", 2500))));
    const { data } = await page("Page.captureScreenshot", { format: "png" });
    writeFileSync(isAbsolute(loadingShot) ? loadingShot : join(outDir, loadingShot), Buffer.from(data, "base64"));
  }

  // --early: run --eval as soon as the first pages show ("partial").
  const early = flag("early");
  let state = "", readyMs = null;
  const waitReady = async since => {
    while (Date.now() - since < timeout) {
      state = await evaluate("window.__nivOld ? 'old' : document.documentElement.dataset.nivDocumentState || ''").catch(() => "");
      if (state === "ready" || state === "error" || (early && state === "partial")) return Date.now() - since;
      await new Promise(r => setTimeout(r, 50));
    }
    return null;
  };
  readyMs = await waitReady(started);

  let value;
  const script = option("eval");
  if (script) value = await runScript(script);

  const shot = option("shot");
  if (shot) {
    await new Promise(r => setTimeout(r, Number(option("wait", 600))));
    const { data } = await page("Page.captureScreenshot", { format: "png" });
    const target = isAbsolute(shot) ? shot : join(outDir, shot);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, Buffer.from(data, "base64"));
  }

  let reloaded;
  const after = option("reload-eval");
  if (after) {
    await evaluate("window.__nivOld = 1");
    await page("Page.reload", { ignoreCache: false });
    await waitReady(Date.now());
    reloaded = await runScript(after);
  }

  const longestTaskMs = Math.round(await evaluate("window.__nivLongest || 0"));
  const pages = await evaluate("document.querySelectorAll('.pdf-page, .file-sheet, section[data-page-number]').length");
  console.log(JSON.stringify({ file: basename(filePath), kind: isPdf ? "pdf" : ext.slice(1), readyMs, state, longestTaskMs, pages, value, ...(after && { reloaded }) }));
  clearTimeout(killer);
  await finish(state === "ready" || (early && state === "partial") ? 0 : 1);
} catch (error) {
  console.error(error.message);
  clearTimeout(killer);
  await finish(1);
}
