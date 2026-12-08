#!/usr/bin/env node
// Reading an AI answer that is still being written, in a real headless Chrome.
//
//   node tests/chrome/stream.mjs [--only chatgpt|claude|fallback|pause] [--verbose]
//
// A made-up local page imitates a ChatGPT-style and a Claude-style answer that
// streams in: the sites' real "still writing" markers and a stop button, text
// appended in chunks with irregular pauses (one of about 2 s mid-sentence),
// an earlier paragraph and the growing paragraph re-rendered mid-stream. The
// page is served under the site's own host by answering the browser's request
// over DevTools (Fetch.fulfillRequest), so nothing reaches the real site and no
// one is signed in. Speech is observed by replacing chrome.tts in Niv's service
// worker with a fake engine that "speaks" at a steady rate and logs each
// utterance; no audio plays.
//
// Checks, per site: Play pressed mid-stream speaks every sentence once, in
// order, to the very end; only complete sentences are spoken; the player waits
// quietly (data-niv-waiting) while it has caught up, including through the
// 2 s pause; text that arrived after Play is highlighted; playback ends by
// itself once the answer is done. Then: Pause during the stream wins (nothing
// more is spoken and nothing restarts). Exit 0 = all pass.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// NIV_EXTENSION_DIR: test another build, e.g. the unzipped store package.
const extensionDir = process.env.NIV_EXTENSION_DIR ? resolve(process.env.NIV_EXTENSION_DIR) : resolve(here, "..", "..");
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const verbose = args.includes("--verbose");
const only = option("only", "");
const chrome = process.env.CHROME || (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------------- The made-up answer ---------------- */

// Blocks of the answer; "|" marks where the stream pauses for about 2 s.
const ANSWER = [
  ["p", "Harbor lights are a small but useful topic. A keeper on the Marrow Point light climbed 112 steps each evening! The lamp burned about 3.5 liters of oil per night, which sounds like a lot."],
  ["h3", "Night routine"],
  ["p", "First, the keeper trimmed the wick and polished the glass. Then the lens turned slowly, and the beam swept the water | every ten seconds. Ships counted the flashes to know which light they saw. Was that hard to learn? Not really, sailors kept a printed list on board."],
  ["p", "Later the lamps moved to electricity, and the keepers left one by one. Today a small motor turns the lens, and a sensor switches the light on at dusk. The old logbooks are kept in a museum near the harbor."]
];
const FULL_TEXT = ANSWER.map(([, text]) => text.replace(" | ", " ")).join(" ");

// One page per site style. The stream script is the same; the markers and
// the site's habits differ:
//  - chatgpt: turn state on the turn around the answer and a stop button; the
//    site says "complete" a moment BEFORE the last words are on screen (the
//    text is still being revealed).
//  - claude: data-is-streaming on the message and a stop button; the bold
//    "**Harbor lights**" shows as raw Markdown until the whole message element
//    is replaced by a freshly rendered one mid-stream.
//  - fallback: no streaming marker at all (an unknown or changed markup), on
//    Gemini's host; only the text growing tells that it is still being written.
const HOSTS = { chatgpt: "https://chatgpt.com", claude: "https://claude.ai", fallback: "https://gemini.google.com" };
function pageHtml(site) {
  const shell = site === "chatgpt"
    ? `<main><section data-turn-id="u1"><div class="user-bubble"><p>Tell me about harbor lights.</p></div></section>
<section id="turn" data-talvt-turn-state="streaming"><div data-chatgpt-assistant-response="">
<div data-response-body="m1"><div id="answer" data-dil-response=""></div></div></div></section></main>
<form><button id="stop" type="button" data-testid="stop-button" aria-label="Stop streaming">Stop</button></form>`
    : site === "claude"
      ? `<main><div data-testid="user-message"><p>Tell me about harbor lights.</p></div><div id="turn" data-testid="assistant-message" data-is-streaming="true"><div class="font-claude-response"><div id="answer" class="standard-markdown"></div></div></div></main>
<fieldset><button id="stop" type="button" aria-label="Stop response">Stop</button></fieldset>`
      : `<main><user-query><p>Tell me about harbor lights.</p></user-query>
<model-response style="display:block"><message-content style="display:block"><div id="answer" class="markdown"></div></message-content></model-response></main>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Made-up ${site} stream</title>
<style>body{margin:0;font:17px/1.6 system-ui,sans-serif}main{max-width:680px;margin:40px auto;padding:0 24px}</style></head>
<body>${shell}<script>
(() => {
  const site = ${JSON.stringify(site)};
  const blocks = ${JSON.stringify(ANSWER)};
  let answer = document.getElementById("answer");
  const log = window.nivStreamLog = [];
  const mark = (event, extra = {}) => log.push({ t: Date.now(), event, ...extra });
  // Irregular but repeatable chunk gaps (60-300 ms).
  let seed = 7;
  const gap = () => { seed = (seed * 9301 + 49297) % 233280; return 60 + Math.round(seed / 233280 * 240); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const lastWords = blocks.at(-1)[1].split(" ").length;
  function sayDone() {
    document.getElementById("stop")?.remove();
    const turn = document.getElementById("turn");
    if (site === "chatgpt") turn.setAttribute("data-talvt-turn-state", "complete");
    if (site === "claude") turn.setAttribute("data-is-streaming", "false");
    mark("done");
  }
  // Markdown re-render mid-stream: the first paragraph comes back as new
  // nodes (bold now rendered), and the growing paragraph is replaced. Claude
  // style replaces the whole message element.
  function rerender(growing) {
    const fresh = Array.from(answer.children).map(old => {
      const element = document.createElement(old.tagName);
      const text = old.textContent.replace("**Harbor lights**", "Harbor lights");
      if (old === answer.children[0]) {
        element.append(Object.assign(document.createElement("strong"), { textContent: "Harbor lights" }), text.slice("Harbor lights".length));
      } else element.textContent = text;
      return element;
    });
    if (site === "claude") {
      const turn = document.getElementById("turn");
      const next = turn.cloneNode(false);
      next.innerHTML = '<div class="font-claude-response"><div class="standard-markdown"></div></div>';
      next.querySelector(".standard-markdown").append(...fresh);
      turn.replaceWith(next);
      answer = next.querySelector(".standard-markdown");
    } else {
      answer.children[0].replaceWith(fresh[0]);
      growing.replaceWith(fresh.at(-1));
    }
    mark("rerender");
    return fresh.at(-1);
  }
  async function run() {
    mark("start");
    for (let b = 0; b < blocks.length; b++) {
      const [tag, text] = blocks[b];
      let element = document.createElement(tag);
      answer.appendChild(element);
      const words = text.split(" ");
      let shown = "";
      for (let i = 0; i < words.length; i += 3) {
        const piece = words.slice(i, i + 3);
        if (piece[0] === "|") { mark("pause"); await wait(2000); mark("resume"); piece.shift(); }
        if (!piece.length) continue;
        // ChatGPT style: the site says "complete" while the last words are still being revealed.
        if (site === "chatgpt" && b === blocks.length - 1 && i + 3 >= lastWords) { sayDone(); await wait(250); }
        shown += (shown ? " " : "") + piece.join(" ");
        element.textContent = site === "claude" && b === 0 ? shown.replace("Harbor lights", "**Harbor lights**") : shown;
        await wait(gap());
        if (b === 3 && i === 6) element = rerender(element);
      }
    }
    mark("text-done");
    await wait(150);
    if (site !== "chatgpt") sayDone();
  }
  window.nivStream = { start: () => { run(); return true; } };
  // What the page sees of Niv's player and highlight, every 50 ms.
  const seen = window.nivSeen = [];
  setInterval(() => {
    const player = document.getElementById("niv-tts-player");
    const button = document.getElementById("niv-tts-play-button");
    let highlight = "";
    try { for (const range of CSS.highlights.get("niv-chunk") || []) highlight += range.toString(); } catch (error) {}
    seen.push({ t: Date.now(), waiting: !!player?.hasAttribute("data-niv-waiting"), button: button?.textContent || "", highlight });
  }, 50);
})();
</script></body></html>`;
}

/* ---------------- Chrome over the DevTools pipe ---------------- */

const profile = mkdtempSync(join(tmpdir(), "niv-chrome-"));
const browser = spawn(chrome, [
  "--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
  `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
  "--disable-background-networking", "--window-size=1280,900"
], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
let nextId = 1, buffer = "";
const pending = new Map(), listeners = [];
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
    } else listeners.forEach(listener => listener(message));
  }
});
const send = (method, params = {}, sessionId) => {
  const id = nextId++;
  browser.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }) + "\0");
  return new Promise((ok, reject) => pending.set(id, { ok, reject }));
};
async function finish(code) {
  try { await Promise.race([send("Browser.close"), sleep(2000)]); } catch {}
  const exited = new Promise(done => browser.once("exit", done));
  browser.kill();
  await Promise.race([exited, sleep(3000)]);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
  process.exit(code);
}
const killer = setTimeout(() => { console.error("Timed out"); finish(1); }, 180000);

const evaluateIn = sessionId => async expression => {
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
  return result.value;
};

// The fake speech engine: speaks ~110 characters a second, logs every
// utterance with its start and end, and honours stop() like chrome.tts.
const FAKE_TTS = `(() => {
  const log = globalThis.__nivSpoken = [];
  let current = null;
  const finishCurrent = type => {
    const speech = current; if (!speech) return;
    current = null; clearTimeout(speech.timer);
    speech.entry.end = Date.now(); speech.entry.how = type;
    speech.options.onEvent?.({ type, charIndex: type === "end" ? speech.text.length : 0 });
  };
  chrome.tts.speak = (text, options = {}) => {
    finishCurrent("interrupted");
    const entry = { text, start: Date.now() };
    log.push(entry);
    const speech = current = { text, options, entry };
    setTimeout(() => { if (current === speech) options.onEvent?.({ type: "start", charIndex: 0 }); }, 0);
    speech.timer = setTimeout(() => { if (current === speech) finishCurrent("end"); }, 120 + text.length * 9);
    return Promise.resolve();
  };
  chrome.tts.stop = () => finishCurrent("interrupted");
  chrome.tts.isSpeaking = async () => !!current;
  chrome.tts.getVoices = async () => [];
  return typeof chrome.tts.speak;
})()`;

const words = text => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

async function scenario(name, site, extensionId, worker) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  const evaluate = evaluateIn(sessionId);
  const host = HOSTS[site];
  const html = pageHtml(site);
  // Answer every request to the site's host here; nothing goes out.
  listeners.push(message => {
    if (message.method !== "Fetch.requestPaused" || message.sessionId !== sessionId) return;
    const ok = new URL(message.params.request.url).pathname === "/niv-stream-test";
    send("Fetch.fulfillRequest", {
      requestId: message.params.requestId, responseCode: ok ? 200 : 404,
      responseHeaders: [{ name: "content-type", value: ok ? "text/html; charset=utf-8" : "text/plain" }],
      body: Buffer.from(ok ? html : "").toString("base64")
    }, sessionId).catch(() => {});
  });
  await page("Fetch.enable", { patterns: [{ urlPattern: `${host}/*` }] });
  await page("Page.enable");
  await page("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__nivLongest = 0;
    try { new PerformanceObserver(list => { for (const e of list.getEntries())
      window.__nivLongest = Math.max(window.__nivLongest, e.duration); }).observe({ type: "longtask", buffered: true }); } catch {}` });
  await evaluateIn(worker)("__nivSpoken.length = 0");
  await page("Page.navigate", { url: `${host}/niv-stream-test` });
  for (let i = 0; i < 100 && !(await evaluate("!!document.getElementById('niv-tts-play-button') && getComputedStyle(document.getElementById('niv-tts-player')).display !== 'none'").catch(() => false)); i++) await sleep(50);

  await evaluate("nivStream.start()");
  // Press Play once the first sentence is on screen and more is coming.
  for (let i = 0; i < 100 && !(await evaluate("document.getElementById('answer').textContent.includes('topic. A keeper')")); i++) await sleep(20);
  const box = await evaluate("(() => { const r = document.getElementById('niv-tts-play-button').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
  const click = async () => {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await page("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1, ...(type === "mousePressed" && { buttons: 1 }) });
    }
  };
  const playedAt = Date.now();
  await click();

  let pausedAt = 0, spokenAtPause = 0;
  if (name === "pause") {
    // Pause after two utterances, mid-stream.
    for (let i = 0; i < 200 && (await evaluateIn(worker)("__nivSpoken.length")) < 2; i++) await sleep(25);
    await click();
    pausedAt = Date.now();
    spokenAtPause = await evaluateIn(worker)("__nivSpoken.length");
  }
  // Wait for the stream to finish, then for Niv to finish (or 4 s after a pause).
  for (let i = 0; i < 600 && !(await evaluate("nivStreamLog.some(e => e.event === 'done')")); i++) await sleep(50);
  const doneAt = (await evaluate("nivStreamLog.find(e => e.event === 'done').t"));
  if (name === "pause") await sleep(4000);
  else for (let i = 0; i < 300; i++) {
    const idle = await evaluate("document.getElementById('niv-tts-play-button').textContent === '▶'");
    if (idle) break;
    await sleep(50);
  }
  await sleep(300);

  const spoken = await evaluateIn(worker)("__nivSpoken.map(e => ({ ...e }))");
  const stream = await evaluate("nivStreamLog");
  const seen = await evaluate("nivSeen");
  const longestTaskMs = Math.round(await evaluate("window.__nivLongest || 0"));
  await send("Target.closeTarget", { targetId });

  const failures = [];
  const check = (ok, message) => { if (!ok) failures.push(message); };
  const after = seen.filter(s => s.t >= playedAt);
  const pause = stream.find(e => e.event === "pause"), resume = stream.find(e => e.event === "resume");
  if (name === "pause") {
    const later = spoken.filter(e => e.start > pausedAt + 50);
    check(spokenAtPause >= 2, `paused after ${spokenAtPause} utterances`);
    check(later.length === 0, `spoke ${later.length} utterance(s) after Pause: ${later.map(e => e.text).join(" / ")}`);
    check(seen.filter(s => s.t > pausedAt + 300).every(s => s.button === "▶" && !s.waiting), "player did not stay stopped after Pause");
  } else {
    const heard = words(spoken.map(e => e.text).join(" "));
    check(heard === words(FULL_TEXT), `spoken text differs from the answer:\n  heard: ${heard}\n  want:  ${words(FULL_TEXT)}`);
    const partial = spoken.filter(e => !/[.!?]["')\]]*$/.test(e.text.trim()));
    check(!partial.length, `spoke unfinished sentence(s): ${partial.map(e => JSON.stringify(e.text)).join(", ")}`);
    const playing = after.find(s => s.button === "⏸");
    const stoppedEarly = after.find(s => playing && s.t > playing.t && s.t < doneAt && s.button === "▶");
    check(playing && !stoppedEarly, `playback stopped before the answer was done (at +${stoppedEarly && stoppedEarly.t - playedAt} ms)`);
    const waitedInPause = after.some(s => pause && s.t > pause.t + 600 && s.t < resume.t && s.waiting);
    check(waitedInPause, "player did not show the waiting state during the 2 s pause");
    const lastLine = "The old logbooks are kept in a museum near the harbor.";
    check(after.some(s => s.highlight.includes("sensor switches the light on at dusk")), "a sentence that arrived after Play was never highlighted");
    check(spoken.some(e => e.text.includes(lastLine.slice(0, 20))), "the last sentence was not spoken");
    const ended = after.find(s => s.t > doneAt && s.button === "▶");
    check(!!ended, "playback did not end by itself after the answer was done");
    check(!after.some(s => s.t > (ended?.t ?? Infinity) && s.waiting), "still waiting after playback ended");
  }
  const result = {
    scenario: name, site, pass: !failures.length, utterances: spoken.length,
    firstSpeechMs: spoken[0] ? spoken[0].start - playedAt : null,
    endedAfterDoneMs: name === "pause" ? null : (after.find(s => s.t > doneAt && s.button === "▶")?.t ?? NaN) - doneAt,
    waitingSamples: after.filter(s => s.waiting).length, longestTaskMs,
    ...(failures.length && { failures })
  };
  if (verbose) result.spoken = spoken.map(e => `${e.start - playedAt}ms ${e.text}`);
  return result;
}

try {
  const { id } = await send("Extensions.loadUnpacked", { path: extensionDir });
  // Niv on, set from a page of the extension.
  const { targetId: setupId } = await send("Target.createTarget", { url: `chrome-extension://${id}/manifest.json` });
  const { sessionId: setup } = await send("Target.attachToTarget", { targetId: setupId, flatten: true });
  await sleep(400);
  await evaluateIn(setup)("chrome.storage.local.set({ ttsEnabled: true }).then(() => true)");
  await send("Target.closeTarget", { targetId: setupId });
  // Niv's service worker, with the fake speech engine.
  let workerTarget = null;
  for (let i = 0; i < 100 && !workerTarget; i++) {
    const { targetInfos } = await send("Target.getTargets");
    workerTarget = targetInfos.find(t => t.type === "service_worker" && t.url.startsWith(`chrome-extension://${id}/`));
    if (!workerTarget) await sleep(50);
  }
  if (!workerTarget) throw new Error("Niv's service worker did not start");
  const { sessionId: worker } = await send("Target.attachToTarget", { targetId: workerTarget.targetId, flatten: true });
  const kind = await evaluateIn(worker)(FAKE_TTS);
  if (kind !== "function") throw new Error("could not replace chrome.tts");

  const results = [];
  for (const [name, site] of [["chatgpt", "chatgpt"], ["claude", "claude"], ["fallback", "fallback"], ["pause", "chatgpt"]]) {
    if (only && only !== name) continue;
    const result = await scenario(name, site, id, worker);
    console.log(JSON.stringify(result, null, verbose ? 2 : 0));
    results.push(result);
  }
  clearTimeout(killer);
  await finish(results.every(r => r.pass) ? 0 : 1);
} catch (error) {
  console.error(error.stack || error.message);
  clearTimeout(killer);
  await finish(1);
}
