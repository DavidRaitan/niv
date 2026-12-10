#!/usr/bin/env node
// Screenshot any page with Niv loaded in a real, headless Google Chrome:
// a page of the extension, a web page, or a built-in sample site (to see the
// floating player on a light or dark site).
//
//   node tests/chrome/shot.mjs <target> --shot <name.png> [options]
//
//   <target>             ext:popup.html        a page of the extension
//                        site:light | site:dark a built-in sample article page
//                        https://…              any web page
//   --shot <name.png>    save here (tests/chrome/out/ unless a path is given)
//   --storage '<json>'   chrome.storage.local values to set first, e.g. '{"ttsEnabled":true}'
//   --eval "<js>"        run in the page before the shot (may be async)
//   --clip "<selector>"  shoot only this element, with --pad px around it (default 16)
//   --dark               prefers-color-scheme: dark (default light)
//   --contrast more      prefers-contrast; --reduced-transparency for that preference
//   --width/--height     viewport (default 1280 x 900), --dpr (default 2), --wait ms (default 800)
//   --hover "<selector>" move the real mouse onto that element (its first line);
//                        "a | b" moves to a, then to b. Selectors also look inside Niv's shadow root.
//   --click "<selector>" click it with the real mouse (after --hover), then wait --after ms (default 1500)
//   --cursor             draw the mouse pointer where it is (screenshots leave it out)
//
// Needs Google Chrome (or CHROME=/path/to/chrome). Like open.mjs,
// the extension is loaded over the DevTools pipe with Extensions.loadUnpacked.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// NIV_EXTENSION_DIR: test another build, e.g. the unzipped store package.
const extensionDir = process.env.NIV_EXTENSION_DIR ? resolve(process.env.NIV_EXTENSION_DIR) : resolve(here, "..", "..");
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const flag = name => args.includes(`--${name}`);
const VALUED = new Set(["shot", "storage", "eval", "clip", "pad", "contrast", "width", "height", "dpr", "wait", "hover", "click", "after"]);
const target = args.find((arg, i) => !arg.startsWith("--") && !VALUED.has(args[i - 1]?.slice(2)));
const shot = option("shot");
if (!target || !shot) {
  console.error("Usage: node tests/chrome/shot.mjs <ext:page.html|site:light|site:dark|url> --shot name.png [--dark]");
  process.exit(2);
}
const width = Number(option("width", 1280)), height = Number(option("height", 900)), dpr = Number(option("dpr", 2));
// Google Chrome where it usually is (macOS, else on the PATH), or CHROME=/path.
const chrome = process.env.CHROME || (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");

// Sample sites: plain article pages with their own light or dark colors.
const SAMPLE = dark => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sample ${dark ? "dark" : "light"} site</title>
<style>body{margin:0;font:18px/1.6 Georgia,serif;background:${dark ? "#0d1117" : "#ffffff"};color:${dark ? "#e6edf3" : "#1f2328"}}
main{max-width:640px;margin:48px auto;padding:0 24px}h1{font:700 32px/1.2 system-ui,sans-serif}
.byline{font:14px/1.4 system-ui,sans-serif;opacity:.6;margin:-8px 0 24px}</style></head>
<body><main><h1>A quiet morning</h1><p class="byline">A short story · 4 min read</p>${PARAGRAPHS.map(text => `<p>${text}</p>`).join("")}</main></body></html>`;
// Made-up text, never from a real book.
const PARAGRAPHS = [
  "The river ran slow under the bridge, and the light came in low across the water. Nobody was out yet; the town was still asleep, and the only sound was the birds in the reeds along the bank.",
  "Mira walked the length of the old towpath with her hands in her pockets. She had meant to leave early, before the bakery opened and the first carts came down the hill, but the morning had held her.",
  "At the lock she stopped and watched a heron stand perfectly still in the shallows. It did not move when she came closer. It seemed to be listening for something only it could hear.",
  "She thought about the letter in her coat. Three pages, written twice, and still not right. Some things are easier to say out loud, she decided, and easier still to hear.",
  "By the time the bells rang seven, the mist had lifted off the fields. The ferryman was untying his boat, and somewhere behind her a door opened and a radio began to play.",
  "She turned back toward the town. The letter could wait one more day."
];
let server = null, url = target;
if (target.startsWith("site:")) {
  const html = SAMPLE(target === "site:dark");
  server = createServer((req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(html); });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${server.address().port}/`;
}

const profile = mkdtempSync(join(tmpdir(), "niv-chrome-"));
const browser = spawn(chrome, [
  "--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
  `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
  "--disable-background-networking", `--window-size=${width},${height}`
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
const send = (method, params = {}, sessionId) => {
  const id = nextId++;
  browser.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }) + "\0");
  return new Promise((ok, reject) => pending.set(id, { ok, reject }));
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function finish(code) {
  try { await Promise.race([send("Browser.close"), sleep(2000)]); } catch {}
  const exited = new Promise(done => browser.once("exit", done));
  browser.kill();
  await Promise.race([exited, sleep(3000)]);
  server?.close();
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
  process.exit(code);
}
const killer = setTimeout(() => { console.error("Timed out"); finish(1); }, 90000);

try {
  const { id } = await send("Extensions.loadUnpacked", { path: extensionDir });
  if (url.startsWith("ext:")) url = `chrome-extension://${id}/${url.slice(4)}`;
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  const evaluate = async expression => {
    const { result, exceptionDetails } = await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  await page("Page.enable");
  await page("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: dpr, mobile: false });
  const features = [{ name: "prefers-color-scheme", value: flag("dark") ? "dark" : "light" }];
  if (option("contrast")) features.push({ name: "prefers-contrast", value: option("contrast") });
  if (flag("reduced-transparency")) features.push({ name: "prefers-reduced-transparency", value: "reduce" });
  await page("Emulation.setEmulatedMedia", { features });

  const storage = option("storage");
  if (storage) {
    // Storage is set from a page of the extension, before the real target loads.
    await page("Page.navigate", { url: `chrome-extension://${id}/manifest.json` });
    await sleep(400);
    await evaluate(`chrome.storage.local.set(${storage})`);
  }
  await page("Page.navigate", { url });
  await sleep(Number(option("wait", 800)));
  // The real mouse: hover shows the read-from-here ▶, a click on it starts reading.
  let mouse = null;
  const point = async selector => {
    const at = await evaluate(`(() => {
      const deep = (root, sel) => root.querySelector(sel) || [...root.querySelectorAll("*")]
        .filter(node => node.shadowRoot).map(node => deep(node.shadowRoot, sel)).find(Boolean) || null;
      const el = deep(document, ${JSON.stringify(selector)});
      if (!el) return null;
      if (el.matches("button, [role=button]")) { const r = el.getBoundingClientRect(); return { x: r.x + r.width * .62, y: r.y + r.height * .66 }; }
      const range = document.createRange(); range.selectNodeContents(el);
      const r = range.getClientRects()[0] || el.getBoundingClientRect();
      return { x: r.x + Math.min(120, r.width / 3), y: r.y + r.height / 2 }; })()`);
    if (!at) throw new Error(`Nothing to point at: ${selector}`);
    return at;
  };
  const move = async (x, y) => {
    const steps = 8, from = mouse || { x: x - 80, y: y + 40 };
    for (let i = 1; i <= steps; i++) {
      await page("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x + (x - from.x) * i / steps, y: from.y + (y - from.y) * i / steps });
      await sleep(30);
    }
    mouse = { x, y };
  };
  for (const selector of (option("hover") || "").split("|").map(s => s.trim()).filter(Boolean)) {
    const at = await point(selector);
    await move(at.x, at.y);
    await sleep(600);
  }
  if (option("click")) {
    const at = await point(option("click"));
    await move(at.x, at.y);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await page("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
    }
    await sleep(Number(option("after", 1500)));
  }
  const script = option("eval");
  const value = script ? await evaluate(`(async () => { ${script.includes("return") ? script : `return (${script})`} })()`) : undefined;
  if (script) await sleep(300);

  if (flag("cursor") && mouse) {
    // A macOS-style arrow drawn where the mouse is (screenshots never include it).
    await evaluate(`(() => { const cursor = document.createElement("div");
      cursor.style.cssText = "position:fixed;left:${mouse.x}px;top:${mouse.y}px;width:22px;height:30px;z-index:2147483647;pointer-events:none";
      cursor.innerHTML = '<svg viewBox="0 0 22 30" width="22" height="30"><path d="M2 2 L2 24 L7.5 18.5 L11.5 27.5 L15 26 L11 17 L19 17 Z" fill="#000" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
      document.documentElement.append(cursor); })()`);
    await sleep(100);
  }
  const params = { format: "png" };
  const clip = option("clip");
  if (clip) {
    const pad = Number(option("pad", 16));
    const rect = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(clip)})?.getBoundingClientRect();
      return r && { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
    if (!rect || !rect.width) throw new Error(`Nothing to clip: ${clip}`);
    const x = Math.max(0, rect.x - pad), y = Math.max(0, rect.y - pad);
    params.clip = { x, y, width: Math.min(width - x, rect.width + 2 * pad), height: Math.min(height - y, rect.height + 2 * pad), scale: 1 };
  }
  const { data } = await page("Page.captureScreenshot", params);
  const out = isAbsolute(shot) ? shot : join(here, "out", shot);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.from(data, "base64"));
  console.log(JSON.stringify({ url, shot: out, value }));
  clearTimeout(killer);
  await finish(0);
} catch (error) {
  console.error(error.message);
  clearTimeout(killer);
  await finish(1);
}
