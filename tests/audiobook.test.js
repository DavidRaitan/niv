const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Voice = require("../edge-voice.js");
const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");

test("Sec-MS-GEC token matches edge-tts and stays fixed within a 5-minute window", () => {
  assert.equal(Voice.secMsGec(1764850000),
    "C860076D4F364688-D71DAA3AD2639A63B44A7E7B67FA2FDD756BC2E8011027534332D4F804E5C1EF");
  const windowStart = 1764849900; // 1764850000 floored to 300 s (Windows epoch is a multiple of 300 apart)
  assert.equal(Voice.secMsGec(windowStart + 299), Voice.secMsGec(windowStart + 1));
  assert.notEqual(Voice.secMsGec(windowStart + 301), Voice.secMsGec(windowStart + 1));
});

test("planChunks gives each paragraph its language and respects the size limit", () => {
  const chunks = Voice.planChunks("Hello there friend. This is a test.\nשלום לכולם, זו בדיקה של קריינות.\nMore English here.");
  assert.deepEqual(chunks.map(c => c.language), ["en-US", "he-IL", "en-US"]);
  const long = Voice.planChunks("A sentence that goes on. ".repeat(600), { maxBytes: 3000 });
  assert.ok(long.length > 4);
  for (const chunk of long) assert.ok(new TextEncoder().encode(Voice.escapeXml(chunk.text)).length <= 3000);
  assert.ok(long.slice(0, -1).every(c => /\.$/.test(c.text)), "cuts at sentence ends");
  // Short paragraphs in one language are joined into one request.
  assert.equal(Voice.planChunks("One.\nTwo.\nThree.").length, 1);
});

test("rate, voices and XML escaping", () => {
  assert.equal(Voice.rateFor(1), "+0%");
  assert.equal(Voice.rateFor(1.3), "+30%");
  assert.equal(Voice.rateFor(0.85), "-15%");
  assert.equal(Voice.voiceFor("he-IL", "male"), "he-IL-AvriNeural");
  assert.equal(Voice.voiceFor("xx-XX", "female"), "en-US-AvaNeural");
  assert.equal(Voice.escapeXml(`a<b & "c"`), "a&lt;b &amp; &quot;c&quot;");
});

test("makeAudiobook keeps order, retries failed requests and reports progress", async () => {
  const chunks = [{ text: "aaaa", language: "en-US" }, { text: "bb", language: "he-IL" }, { text: "cccc", language: "es-ES" }];
  const tries = {};
  const progress = [];
  const parts = await Voice.makeAudiobook(chunks, {
    concurrency: 2, kind: "male",
    synth: async (text, options) => {
      tries[text] = (tries[text] || 0) + 1;
      if (text === "bb" && tries[text] === 1) throw new Error("closed early");
      return [new Uint8Array([text.charCodeAt(0)]), new Uint8Array([options.voice.length])];
    },
    onProgress: share => progress.push(share)
  });
  assert.deepEqual(parts.filter((_, i) => i % 2 === 0).map(p => String.fromCharCode(p[0])), ["a", "b", "c"]);
  assert.equal(tries.bb, 2);
  assert.equal(progress.at(-1), 1);
});

test("makeAudiobook stops on cancel", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(Voice.makeAudiobook([{ text: "x", language: "en-US" }], { signal: controller.signal, synth: async () => [new Uint8Array(1)] }), { name: "AbortError" });
});

test("manifest rewrites the User-Agent only for the read-aloud websocket", () => {
  const manifest = JSON.parse(read("manifest.json"));
  assert.ok(manifest.permissions.includes("declarativeNetRequestWithHostAccess"));
  assert.ok(manifest.host_permissions.includes("wss://speech.platform.bing.com/*"));
  const ruleset = manifest.declarative_net_request.rule_resources[0];
  const rules = JSON.parse(read(ruleset.path));
  assert.equal(rules.length, 1);
  assert.deepEqual(rules[0].condition.resourceTypes, ["websocket"]);
  assert.match(rules[0].condition.urlFilter, /speech\.platform\.bing\.com\/consumer\/speech\/synthesize\/readaloud/);
  assert.match(rules[0].action.requestHeaders[0].value, /Edg\/1[4-9]\d\./);
});

test("sidebar has Notes | Ask | Audiobook, voice typing, and a smart Ask context", () => {
  const notes = read("reader-notes.js");
  assert.match(notes, /data-tab="audio"[^>]*>Audiobook</);
  assert.match(notes, /webkitSpeechRecognition/);
  assert.match(notes, /\[The reader is here\]/);
  assert.match(notes, /NIV_SPEAK_ANSWER/);
  const book = read("audiobook.js");
  assert.match(book, /sent to Microsoft/);
  assert.match(book, /beforeunload/);
  const theme = read("reader-theme.css");
  assert.match(theme, /\.pdf-document \{[^}]*width: auto !important/);
});

test("READ badge shows on readable tabs only", async () => {
  const src = read("background.js");
  assert.match(src, /async function syncReadableBadge/);
  assert.match(src, /text: readable \? "READ" : null/);
});

test("planChunks joins PDF lines wrapped mid-sentence and keeps a paragraph's language sticky", () => {
  const chunks = Voice.planChunks("The covenant was not a contract but a\nrelationship of mutual trust, effec-\ntive for all.\nNo me digas.");
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].language, "en-US");
  assert.equal(chunks[0].text, "The covenant was not a contract but a relationship of mutual trust, effective for all.\nNo me digas.");
});
