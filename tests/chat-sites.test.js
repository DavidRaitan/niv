const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createDocument, parseHTML, Element, NodeFilter } = require("./helpers/chat-dom");
const { create } = require("../sites/chat-sites.js");

const player = fs.readFileSync(require.resolve("../tts-player.js"), "utf8");

function productionFunction(name, globals) {
  const start = player.indexOf(`  function ${name}(`);
  const next = player.indexOf("\n  function ", start + 1);
  // Stop at the function's closing brace so a trailing comment is not included.
  const end = player.lastIndexOf("\n  }", next) + "\n  }".length;
  return vm.runInNewContext(`(${player.slice(start, end).trim()})`, globals);
}

// The text Niv speaks for `root`, via the production text walker.
function spokenText(site, document, root) {
  const buildTextMap = productionFunction("buildTextMap", {
    document, NodeFilter, player: { contains: () => false }, playbackRoot: null,
    chatSiteIgnoreSelector: site.ignoreSelector
  });
  return buildTextMap(root, false).normText.trim();
}

/* ---------------- Fixtures (synthetic text, real attribute structure) ---------------- */

// chatgpt.com signed in, December 2026.
const CHATGPT_APP = `<main>
<section data-turn-id="u1"><div class="user-bubble"><p>Which numbers are prime?</p></div></section>
<section data-talvt-turn-state="complete"><div data-chatgpt-selection-message-id="m1">
 <div data-chatgpt-assistant-response="" data-final-response="" data-content-search-unit-key="k1">
  <div data-assistant-reasoning-summary=""><button>Thought for 12s</button><span>Weighing small numbers</span></div>
  <span class="sr-only">ChatGPT said:</span>
  <div data-response-body="m1"><div data-dil-response="" data-dil-message-id="m1">
   <p data-d-component="text" data-d-text-flow="">A prime has exactly two divisors.</p>
   <ul><li><p><strong>Two</strong> is the only even prime.</p></li><li><p><strong>Three</strong> comes next.</p></li></ul>
   <div class="code-wrap"><div data-message-content-controls=""><span>python</span><button aria-label="Copy code">Copy code</button></div><pre><code>print(2)</code></pre></div>
   <p data-d-component="text" data-d-text-flow="">Use <code>isprime</code> to check.</p>
  </div></div>
 </div>
 <div data-message-actions=""><button aria-label="Copy">Copy</button></div>
</div></section>
<section data-turn-id="u2"><div class="user-bubble"><p>And composite numbers?</p></div></section>
<section data-talvt-turn-state="streaming"><div data-chatgpt-assistant-response="">
  <div data-response-body="m2"><p data-d-component="text" data-d-text-flow="">A composite has more divisors. For exam</p></div>
</div></section>
</main>`;

// chatgpt.com/share pages, December 2026.
const CHATGPT_SHARE = `<main><ol data-conversation-transcript="">
<li data-message-role="user"><div><p>Summarize this <code>main.py</code> for me</p><pre><code>def main(): pass</code></pre></div></li>
<li data-message-role="assistant"><div data-cot=""><span>Thought for 1m 17s</span></div><div><p>The script defines one function.</p><p>It does nothing yet.</p></div></li>
</ol></main>`;

// The older app markup, still seen in cached pages and some regions.
const CHATGPT_LEGACY = `<main>
<article data-turn="user"><div data-message-author-role="user"><div class="whitespace-pre-wrap">Tell me a fact.</div></div></article>
<article data-turn="assistant"><h6 class="sr-only">ChatGPT said:</h6><div data-message-author-role="assistant" data-message-id="a1"><div class="markdown prose"><p>Honey never spoils.</p></div></div>
<div data-message-actions=""><button>Copy</button></div></article>
</main>`;

// claude.ai, mirrored from a public share page (attributes kept, text replaced).
const CLAUDE = `<main><div data-testid="transcript-list">
<div><h3 data-find-omitted="" class="sr-only">You said: Read this page</h3>
 <div data-testid="user-message"><p class="whitespace-pre-wrap">Read this page please</p></div>
 <div role="toolbar" aria-label="Message actions" data-testid="user-message-actions"><time>Mar 21</time><button aria-label="Copy">c</button></div></div>
<div data-testid="assistant-message" data-is-streaming="false">
 <h3 data-find-omitted="" class="sr-only">Claude responded: This is a short post about a tiny compiler.</h3>
 <div class="font-claude-response">
  <div data-find-omitted="" class="contents"><div><button data-testid="tool-status-pill"><span>Read a page</span></button></div>
   <span class="sr-only" role="status">Read a page</span></div>
  <div class="standard-markdown">
   <p>This is a short post about a tiny compiler.</p>
   <p>The core point: <strong>Compiler 3.02</strong> fit in <strong>39,731 bytes</strong>.</p>
   <ul><li><strong>A script library</strong>: about 90 KB</li><li><strong>A home page</strong>: about 220 KB</li></ul>
   <div data-not-prose=""><div role="group" aria-label="Code"><div><button aria-label="Copy to clipboard"></button></div><pre><code>gcc -O2 tiny.c -o tiny</code></pre></div></div>
   <p>It is about software bloat. <span data-not-prose=""><a href="https://example.com/wiki"><span>Wikipedia</span></a></span> What do we do with the bytes?</p>
  </div>
 </div>
 <div role="toolbar" aria-label="Message actions" data-testid="message-actions"><button data-testid="action-bar-copy" aria-label="Copy"></button><time>Mar 21</time></div>
</div>
<div data-testid="assistant-message" data-is-streaming="true"><div class="standard-markdown"><p>Second answer, still being</p></div></div>
</div></main>`;

/* ---------------- Site detection ---------------- */

test("chat sites are detected by host only", () => {
  assert.equal(create({ hostname: "chatgpt.com" }).site, "chatgpt");
  assert.equal(create({ hostname: "chat.openai.com" }).site, "chatgpt");
  assert.equal(create({ hostname: "claude.ai" }).site, "claude");
  assert.equal(create({ hostname: "www.claude.ai" }).site, "claude");
  for (const hostname of ["artifacts.claude.ai", "notchatgpt.com", "example.com", "openai.com"]) {
    const site = create({ hostname });
    assert.equal(site.site, "", hostname);
    assert.equal(site.ignoreSelector, "", hostname);
    assert.deepEqual(site.responseRoots(createDocument(CLAUDE)), [], hostname);
  }
});

/* ---------------- ChatGPT ---------------- */

test("ChatGPT app: each assistant answer is one root and user turns are never roots", () => {
  const site = create({ hostname: "chatgpt.com" });
  const document = createDocument(CHATGPT_APP);
  const roots = site.responseRoots(document);
  assert.equal(roots.length, 2);
  assert.ok(roots.every(root => root.hasAttribute("data-chatgpt-assistant-response")));
  assert.ok(roots.every(root => !/Which numbers|composite numbers\?/.test(root.textContent)));

  const paragraph = document.querySelector("li p");
  assert.equal(site.responseRootFor(paragraph), roots[0]);
  assert.equal(site.responseRootFor(document.querySelector(".user-bubble p")), null);
});

test("ChatGPT app: spoken text skips reasoning, labels, code blocks and actions", () => {
  const site = create({ hostname: "chatgpt.com" });
  const document = createDocument(CHATGPT_APP);
  const [first] = site.responseRoots(document);
  assert.equal(spokenText(site, document, first),
    "A prime has exactly two divisors. Two is the only even prime. Three comes next. Use isprime to check.");
});

test("ChatGPT share pages and the older markup resolve to the assistant turn", () => {
  const site = create({ hostname: "chatgpt.com" });
  const share = createDocument(CHATGPT_SHARE);
  const [answer, ...rest] = site.responseRoots(share);
  assert.equal(rest.length, 0);
  assert.equal(answer.getAttribute("data-message-role"), "assistant");
  assert.equal(spokenText(site, share, answer), "The script defines one function. It does nothing yet.");
  assert.equal(site.responseRootFor(share.querySelector("li[data-message-role='user'] p")), null);
  assert.equal(site.isUserMessage(share.querySelector("pre")), true);

  const legacy = createDocument(CHATGPT_LEGACY);
  const roots = site.responseRoots(legacy);
  assert.equal(roots.length, 1);
  assert.equal(roots[0].getAttribute("data-turn"), "assistant");
  assert.equal(spokenText(site, legacy, roots[0]), "Honey never spoils.");
  assert.equal(site.responseRootFor(legacy.querySelector(".whitespace-pre-wrap")), null);
});

test("ChatGPT streaming state comes from the turn state", () => {
  const site = create({ hostname: "chatgpt.com" });
  const [done, writing] = site.responseRoots(createDocument(CHATGPT_APP));
  assert.equal(site.isStreaming(done), false);
  assert.equal(site.isStreaming(writing), true);
  assert.equal(site.isStreaming(site.responseRoots(createDocument(CHATGPT_SHARE))[0]), false);
});

/* ---------------- Claude ---------------- */

test("Claude: answers are assistant messages; user messages resolve to no answer", () => {
  const site = create({ hostname: "claude.ai" });
  const document = createDocument(CLAUDE);
  const roots = site.responseRoots(document);
  assert.equal(roots.length, 2);
  assert.equal(site.responseRootFor(document.querySelector("[data-testid='user-message'] p")), null);
  assert.equal(site.responseRootFor(document.querySelector("li")), roots[0]);
  // Outside any message the legacy Claude heuristics decide.
  assert.equal(site.responseRootFor(document.querySelector("main")), undefined);
});

test("Claude: no duplicated first sentence, tool pills, citations or code are spoken", () => {
  const site = create({ hostname: "claude.ai" });
  const document = createDocument(CLAUDE);
  const text = spokenText(site, document, site.responseRoots(document)[0]);
  assert.equal(text,
    "This is a short post about a tiny compiler. The core point: Compiler 3.02 fit in 39,731 bytes. " +
    "A script library: about 90 KB A home page: about 220 KB It is about software bloat. " +
    "What do we do with the bytes?");
});

test("Claude streaming flag is read from the message", () => {
  const site = create({ hostname: "claude.ai" });
  const [done, writing] = site.responseRoots(createDocument(CLAUDE));
  assert.equal(site.isStreaming(done), false);
  assert.equal(site.isStreaming(writing), true);
});

/* ---------------- Picking and streaming ---------------- */

test("dock Play picks the latest answer when visible, otherwise the one on screen", () => {
  const site = create({ hostname: "claude.ai" });
  const at = (top, bottom) => ({ getBoundingClientRect: () => ({ top, bottom }) });
  const older = at(-900, -100), current = at(100, 600), latest = at(900, 1600);
  assert.equal(site.pickDefaultRoot([older, current, latest], 800), current);
  const latestOnScreen = at(500, 1600);
  assert.equal(site.pickDefaultRoot([older, current, latestOnScreen], 800), latestOnScreen);
  assert.equal(site.pickDefaultRoot([older, at(-500, -10)], 800).getBoundingClientRect().top, -500);
  assert.equal(site.pickDefaultRoot([], 800), null);
});

test("a streaming answer is read up to its last complete sentence", () => {
  const site = create({ hostname: "chatgpt.com" });
  assert.equal(site.stablePrefix("One. Pi is 3.14 and two is"), "One.");
  assert.equal(site.stablePrefix("Done! Next (really.) more"), "Done! Next (really.)");
  assert.equal(site.stablePrefix("no sentence yet"), "no sentence yet");
  assert.equal(site.stableEnd("Ends here."), 0, "a final period may still become a decimal");
});

test("continuation reads only the new complete sentences, then the rest when done", () => {
  const site = create({ hostname: "chatgpt.com" });
  const intro = "Intro words. ";
  const first = site.planContinuation(intro + "One. Two. Thr", intro.length, "One.", true);
  assert.deepEqual(first, { sourceText: "One. Two.", text: "Two." });
  assert.deepEqual(site.planContinuation(intro + "One. Two. Thr", intro.length, "One. Two.", true),
    { sourceText: "One. Two.", text: "" });
  assert.deepEqual(site.planContinuation(intro + "One. Two. Three", intro.length, "One. Two.", false),
    { sourceText: "One. Two. Three", text: "Three" });
  // A re-render that changes earlier text still resumes after the last words read.
  assert.equal(site.planContinuation("**One.** Two. Three. Four.", 0, "One. Two. Three.", true).text, "");
  assert.equal(site.planContinuation("One, two. Three. Four. Five", 0, "One two. Three.", true).text, "Four.");
});

test("a replaced answer element is found again by its text", () => {
  const site = create({ hostname: "chatgpt.com" });
  const roots = [{ text: "Other answer." }, { text: "Prefix. Read this answer now." }];
  const found = site.findReplacementRoot(roots, "Read this answer now.", root => root.text);
  assert.equal(found.root, roots[1]);
  assert.equal(found.start, "Prefix. ".length);
  assert.equal(site.findReplacementRoot(roots, "Missing.", root => root.text), null);
});

/* ---------------- Paragraph ▶ activation (Claude regression) ---------------- */

// Claude reacts to presses over a message (it focuses the whole message and
// re-renders it). The ▶ press must start playback even then.
function paragraphButtonHarness() {
  const start = player.indexOf("  let pressedAiParagraph = null;");
  const end = player.indexOf("  function setActiveAiParagraph(");
  assert.ok(start > 0 && end > start);
  const document = createDocument(CLAUDE);
  const site = create({ hostname: "claude.ai" });
  const message = site.responseRoots(document)[0];
  const blocks = root => root.querySelectorAll("p, li");
  const paragraph = message.querySelectorAll("p")[1];
  const button = new Element("button", { class: "niv-ai-paragraph-button" });
  button.appendChild(new Element("span"));
  button.rect = { left: 10, right: 44, top: 100, bottom: 134, width: 34, height: 34 };
  document.body.appendChild(button);
  const played = [], failures = [];
  const context = {
    Element, Date,
    aiParagraphButtons: new Map([[paragraph, button]]),
    activeAiParagraph: null,
    lastFocusedEmbeddedDocsUrl: "https://docs.google.com/document/d/x",
    siteAdapter: { responseRoots: () => site.responseRoots(document) },
    getAiReadableBlocks: blocks,
    normalizeWhitespace: text => String(text || "").replace(/\s+/g, " ").trim(),
    playFromElement: element => { played.push(element); return Promise.resolve(); },
    reportPlaybackFailure: error => failures.push(error.message)
  };
  const api = vm.runInNewContext(`${player.slice(start, end)}
    ({ handleAiButtonPointerDown, handleAiButtonPointerUp, handleAiButtonClick,
       setRecent: value => { recentAiControl = value; } })`, context);
  const event = (target, x = 20, y = 110) => ({
    target, button: 0, clientX: x, clientY: y, stopped: false, prevented: false,
    composedPath: () => { const path = []; for (let n = target; n; n = n.parentNode) path.push(n); return path; },
    preventDefault() { this.prevented = true; },
    stopImmediatePropagation() { this.stopped = true; }
  });
  return { api, context, document, message, paragraph, button, played, failures, event };
}

test("pressing ▶ starts playback on release and the page never sees the press", () => {
  const { api, context, paragraph, button, played, event } = paragraphButtonHarness();
  const down = event(button.children[0]);
  api.handleAiButtonPointerDown(down);
  assert.equal(down.stopped && down.prevented, true);
  assert.equal(context.lastFocusedEmbeddedDocsUrl, "");
  assert.deepEqual(played, []);
  const up = event(button.children[0]);
  api.handleAiButtonPointerUp(up);
  assert.equal(up.stopped, true);
  assert.deepEqual(played, [paragraph]);
  // The click that follows the same press does not restart playback.
  const click = event(button.children[0]);
  api.handleAiButtonClick(click);
  assert.equal(click.stopped, true);
  assert.equal(played.length, 1);
});

test("▶ still plays when the page re-renders the paragraph during the press", () => {
  const { api, context, message, paragraph, button, played, failures, event } = paragraphButtonHarness();
  api.handleAiButtonPointerDown(event(button.children[0]));
  // Claude replaces the paragraph and Niv's refresh drops the old control.
  const replacement = parseHTML(paragraph.childNodes.map(node => node.nodeValue ??
    `<strong>${node.textContent}</strong>`).join(""), new Element("p"));
  paragraph.parentNode.replaceChild(replacement, paragraph);
  button.remove();
  context.aiParagraphButtons.clear();
  api.handleAiButtonPointerUp(event(message, 25, 120));
  assert.deepEqual(failures, []);
  assert.deepEqual(played, [replacement]);
});

test("a press that falls through the just-hidden ▶ still plays that paragraph", () => {
  const { api, message, paragraph, button, played, event } = paragraphButtonHarness();
  api.setRecent({ button, element: paragraph, rect: button.rect, at: Date.now() });
  const down = event(message, 30, 115);
  api.handleAiButtonPointerDown(down);
  assert.equal(down.stopped, true, "Claude must not receive the press and focus the message");
  api.handleAiButtonPointerUp(event(message, 30, 115));
  assert.deepEqual(played, [paragraph]);
});

test("the hovered paragraph's ▶ also catches a press that hit the message", () => {
  const { api, context, message, paragraph, played, event } = paragraphButtonHarness();
  context.activeAiParagraph = paragraph;
  api.handleAiButtonPointerDown(event(message, 12, 132));
  api.handleAiButtonPointerUp(event(message, 12, 132));
  assert.deepEqual(played, [paragraph]);
});

test("ordinary presses on the page and drags off ▶ do not start playback", () => {
  const { api, message, button, played, event } = paragraphButtonHarness();
  const elsewhere = event(message, 400, 400);
  api.handleAiButtonPointerDown(elsewhere);
  api.handleAiButtonPointerUp(event(message, 400, 400));
  assert.equal(elsewhere.stopped, false);
  api.handleAiButtonPointerDown(event(button.children[0]));
  api.handleAiButtonPointerUp(event(message, 400, 400));
  assert.deepEqual(played, []);
});

test("keyboard activation of ▶ plays without a pointer press", () => {
  const { api, paragraph, button, played, event } = paragraphButtonHarness();
  api.handleAiButtonClick(event(button));
  assert.deepEqual(played, [paragraph]);
});

/* ---------------- List bullets ---------------- */

test("▶ moves left of a list item's bullet", () => {
  const document = createDocument("<ul><li><p>Item text</p></li></ul><ul style='x'><li>Inside</li></ul>");
  const inset = productionFunction("listMarkerInset", {
    NivGeometry: { firstTextLine: () => ({ top: 10, bottom: 30, left: 50, right: 300 }) },
    getComputedStyle: element => ({
      fontSize: "16px", listStylePosition: element.parentNode.getAttribute("style") ? "inside" : "outside"
    })
  });
  const rect = { top: 10, bottom: 30, left: 50, right: 300 };
  assert.equal(inset(document.querySelector("li p"), rect), 20);
  assert.equal(inset(document.querySelectorAll("li")[1], rect), 0);
  assert.equal(inset(document.createElement("p"), rect), 0);
});
