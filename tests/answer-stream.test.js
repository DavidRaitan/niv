// Following an AI answer that is still being written (sites/answer-stream.js):
// which part is ready to read, when the answer counts as finished, and how the
// place is found again after the site re-renders. Made-up text only.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createDocument } = require("./helpers/chat-dom");
const stream = require("../sites/answer-stream.js");

const prefix = text => text.slice(0, stream.readyEnd(text));

/* ---------------- Sentence-ready splitting ---------------- */

test("only complete sentences are ready while an answer is written", () => {
  assert.equal(prefix("One. Pi is 3.14 and two is"), "One.");
  assert.equal(prefix("Done! Next (really.) more"), "Done! Next (really.)");
  assert.equal(prefix("She said “stop.” Then"), "She said “stop.”");
  assert.equal(prefix("no sentence yet"), "", "nothing is ready before the first sentence ends");
  assert.equal(stream.readyEnd("Ends here."), 0, "a final period may still become a decimal: 3. -> 3.14");
  assert.equal(prefix("Is it ready? Yes… almost"), "Is it ready? Yes…");
  assert.equal(prefix("שלום עולם. עוד"), "שלום עולם.");
  assert.ok(stream.endsSentence("All done."));
  assert.ok(stream.endsSentence("Really?” "));
  assert.ok(!stream.endsSentence("Still writing the"));
});

/* ---------------- The sites' "still writing" markers ---------------- */

const CHATGPT = `<main>
<section data-talvt-turn-state="complete"><div data-chatgpt-assistant-response=""><p>Old answer.</p></div></section>
<section data-talvt-turn-state="streaming"><div data-chatgpt-assistant-response=""><p>New answer, still</p></div></section>
</main><form><button data-testid="stop-button" aria-label="Stop streaming">Stop</button></form>`;

test("ChatGPT: the turn state decides, on the turn around the answer", () => {
  const doc = createDocument(CHATGPT);
  const [old, current] = doc.querySelectorAll("[data-chatgpt-assistant-response]");
  assert.equal(stream.signal(old, { site: "chatgpt", latest: false, doc }), "off");
  assert.equal(stream.signal(current, { site: "chatgpt", latest: true, doc }), "on");
});

test("ChatGPT without a turn state: the stop button counts for the latest answer only", () => {
  const doc = createDocument(`<main><div data-message-role="assistant"><p>Earlier.</p></div>
<div data-message-role="assistant"><p>Being written</p></div></main><button data-testid="stop-button">Stop</button>`);
  const [old, current] = doc.querySelectorAll("[data-message-role='assistant']");
  assert.equal(stream.signal(current, { site: "chatgpt", latest: true, doc }), "on");
  assert.equal(stream.signal(old, { site: "chatgpt", latest: false, doc }), "unknown");
  let asked = 0;
  stream.signal(current, { site: "chatgpt", latest: () => ++asked > 0, doc });
  assert.equal(asked, 1, "latest is asked only when a stop button is there");
  const calm = createDocument(`<div data-message-role="assistant"><p>Done.</p></div>`);
  stream.signal(calm.querySelector("div"), { site: "chatgpt", latest: () => ++asked > 0, doc: calm });
  assert.equal(asked, 1);
});

test("Claude: data-is-streaming on the message or on a wrapper around it", () => {
  const doc = createDocument(`<main>
<div data-testid="assistant-message" data-is-streaming="false"><p>Done.</p></div>
<div class="group" data-is-streaming="true"><div data-testid="assistant-message"><p>Being written</p></div></div>
</main>`);
  const [done, writing] = doc.querySelectorAll("[data-testid='assistant-message']");
  assert.equal(stream.signal(done, { site: "claude", doc }), "off");
  assert.equal(stream.signal(writing, { site: "claude", doc }), "on");
  const noFlag = createDocument(`<div data-testid="assistant-message"><p>Words</p></div><button aria-label="Stop response">x</button>`);
  assert.equal(stream.signal(noFlag.querySelector("div"), { site: "claude", doc: noFlag }), "on", "stop button");
});

test("Gemini and other AI answers: aria-busy, the stop button, else unknown", () => {
  const doc = createDocument(`<model-response><message-content><div class="markdown" aria-busy="true"><p>Being</p></div></message-content></model-response>`);
  assert.equal(stream.signal(doc.querySelector("message-content"), { site: "gemini", doc }), "on");
  const done = createDocument(`<model-response><message-content><div class="markdown" aria-busy="false"><p>Done.</p></div></message-content></model-response>`);
  assert.equal(stream.signal(done.querySelector("message-content"), { site: "gemini", doc: done }), "off");
  const plain = createDocument(`<div id="a"><p>Some answer</p></div>`);
  assert.equal(stream.signal(plain.querySelector("#a"), { site: "other", doc: plain }), "unknown");
  assert.equal(stream.signal(null), "unknown");
  assert.equal(stream.siteFor("chatgpt.com"), "chatgpt");
  assert.equal(stream.siteFor("claude.ai"), "claude");
  assert.equal(stream.siteFor("gemini.google.com"), "gemini");
  assert.equal(stream.siteFor("www.google.com"), "other");
});

/* ---------------- The finish rule ---------------- */

test("finished only when the markers have cleared AND the text has been still", () => {
  assert.equal(stream.isFinished("on", 10 * 60 * 1000), false, "never while the site says it is writing");
  assert.equal(stream.isFinished("off", 999), false);
  assert.equal(stream.isFinished("off", stream.SETTLE_MS), true);
  assert.equal(stream.isFinished("unknown", 2000), false, "a 2 s pause in a stream with no markers is ridden out");
  assert.equal(stream.isFinished("unknown", stream.QUIET_MS), true);
  assert.equal(stream.finishIn("on", 0), Infinity);
  assert.equal(stream.finishIn("off", 400), stream.SETTLE_MS - 400);
  assert.equal(stream.finishIn("unknown", 5000), 0);
  assert.equal(stream.isStalled("on", stream.STALL_MS - 1), false);
  assert.equal(stream.isStalled("on", stream.STALL_MS), true);
  assert.equal(stream.isStalled("unknown", stream.STALL_MS), false);
  assert.ok(stream.SETTLE_MS <= 1500 && stream.QUIET_MS >= 2500 && stream.QUIET_MS <= 4000);
});

/* ---------------- What to read next ---------------- */

test("continuation reads only the new complete sentences, then the rest when finished", () => {
  const intro = "Intro words. ";
  const first = stream.planNext(intro + "One. Two. Thr", intro.length, "One.", false);
  assert.equal(first.next, "Two.");
  assert.equal(first.read, "One. Two.");
  assert.equal(first.start, intro.length);
  assert.equal(stream.planNext(intro + "One. Two. Thr", intro.length, "One. Two.", false).next, "");
  const last = stream.planNext(intro + "One. Two. Three", intro.length, "One. Two.", true);
  assert.equal(last.next, "Three");
  assert.equal(last.read, "One. Two. Three");
  assert.equal((intro + "One. Two. Three").slice(last.start + last.at), "Three", "`at` points at the new text");
  assert.equal(stream.planNext("Nothing complete", 0, "", false).next, "");
  assert.equal(stream.planNext("Nothing complete", 0, "", true).next, "Nothing complete");
});

test("re-anchoring after a re-render: by text, never repeating or skipping", () => {
  // Raw Markdown turned into bold before the reading point.
  assert.equal(stream.planNext("One. Two. Three. Four. Fi", 0, "**One.** Two. Three.", false).next, "Four.");
  // Text before where reading began grew (a heading rendered above it).
  const before = "Answer text. ";
  const read = "Second part starts here. It goes on.";
  const grown = "Heading Answer text. " + read + " Then more. And";
  const plan = stream.planNext(grown, before.length, read, false);
  assert.equal(plan.next, "Then more.");
  assert.equal(plan.start, grown.indexOf("Second part"));
  // A changed comma earlier on does not lose the place.
  assert.equal(stream.planNext("One, two. Three. Four. Five", 0, "One two. Three.", false).next, "Four.");
  // A repeated phrase: the copy nearest to the place wins.
  const twice = "The bell rang. The bell rang. Then quiet. More";
  assert.equal(stream.planNext("Start. " + twice, 0, "Start. The bell rang.", false).next, "The bell rang. Then quiet.");
});

test("a replaced answer element is found again by its text", () => {
  const answers = [{ text: "Other answer." }, { text: "Prefix. Read this answer now." }];
  const found = stream.findMovedAnswer(answers, "Read this answer now.", answer => answer.text);
  assert.equal(found.answer, answers[1]);
  assert.equal(found.start, "Prefix. ".length);
  // The start was re-rendered (raw Markdown became bold): the last words find it.
  const rerendered = [{ text: "Bold title and then the rest of the answer, read so far." }];
  const moved = stream.findMovedAnswer(rerendered, "**Bold title** and then the rest of the answer, read so far.", answer => answer.text);
  assert.equal(moved.answer, rerendered[0]);
  assert.equal(stream.findMovedAnswer(answers, "Missing words here.", answer => answer.text), null);
});

// A whole made-up stream: chunks with irregular gaps, a 2 s pause mid-sentence,
// re-renders that change earlier text, and a reader that catches up. Every
// sentence must be read exactly once, in order, and only complete ones.
test("a simulated stream is read once, in order, sentence by sentence", () => {
  const sentences = [
    "Harbor lights guide ships at night.", "A keeper climbed 112 steps!", "The lamp burned 3.5 liters of oil.",
    "Was it hard?", "Not really, sailors kept a list.", "Today a sensor turns the light on at dusk."
  ];
  const full = sentences.join(" ");
  const words = full.split(" ");
  for (const markers of ["on", "unknown"]) {
    let now = 0, shown = "", changedAt = 0, start = 0, read = "";
    const spoken = [];
    let rerendered = false;
    const step = () => {
      const state = markers === "on" ? (shown.length < full.length ? "on" : "off") : "unknown";
      const finished = stream.isFinished(state, now - changedAt);
      // The site shows the first words as raw Markdown until a re-render.
      const text = rerendered ? shown : shown.replace("Harbor lights", "**Harbor lights**");
      const plan = stream.planNext(text, start, read, finished);
      start = plan.start; read = plan.read;
      if (plan.next) spoken.push(plan.next);
      return finished && !plan.next;
    };
    for (let i = 0; i < words.length; i += 2) {
      shown += (shown ? " " : "") + words.slice(i, i + 2).join(" ");
      changedAt = now;
      now += i === 8 ? 2000 : 70 + (i * 37) % 180;
      if (i === 14) rerendered = true;
      step();
    }
    let done = false;
    for (let t = 0; t < 40 && !done; t++) { now += 100; done = step(); }
    assert.ok(done, `${markers}: finished after the grace period`);
    const heard = spoken.join(" ").replace(/\*/g, "");
    assert.equal(heard, full, `${markers}: every sentence once, in order`);
    for (const part of spoken.slice(0, -1)) assert.ok(stream.endsSentence(part), `${markers}: complete sentences only: ${part}`);
  }
});

/* ---------------- Live ChatGPT findings (2026-12-08) ---------------- */

test("ChatGPT live: composer Stop button beats an early 'complete' turn state", () => {
  const doc = createDocument(`<div data-talvt-turn-state="complete"><div id="a" data-chatgpt-assistant-response="1"><p>Once</p></div></div><form><button aria-label="Stop">x</button></form>`);
  assert.equal(stream.signal(doc.querySelector("#a"), { site: "chatgpt", doc, latest: true }), "on");
  assert.equal(stream.signal(doc.querySelector("#a"), { site: "chatgpt", doc, latest: false }), "off", "older answers follow their own state");
});

test("aria-busy on buttons under an answer is ignored", () => {
  const doc = createDocument(`<div id="a"><p>Still writing</p><button aria-busy="false">Copy</button></div>`);
  assert.equal(stream.signal(doc.querySelector("#a"), { site: "other", doc }), "unknown");
});
