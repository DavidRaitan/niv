const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../tts-player.js"), "utf8");

function declaration(name) {
  const start = source.search(new RegExp(`  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n  }", start) + 4);
}

function load() {
  const urlLine = source.match(/  const SPEECH_URL = .*\n/)[0];
  const context = vm.createContext({});
  vm.runInContext(urlLine + declaration("speakableUrlAt") + declaration("buildSpeechProjection") +
    declaration("splitText"), context);
  return context;
}

test("a web address is spoken as its site name, not letter by letter", () => {
  const context = load();
  const text = "Video: https://www.youtube.com/watch?v=pWTmYTtoLMo [4:07, first published 2025]";
  const projection = vm.runInContext(`buildSpeechProjection(${JSON.stringify(text)})`, context);
  assert.equal(projection.spoken, "Video: youtube.com [4:07, first published 2025]");
  // The word highlight for "youtube" lands on that part of the link.
  const start = projection.spoken.indexOf("youtube");
  assert.equal(text.slice(projection.spokenToRaw[start], projection.spokenToRaw[start + 6] + 1), "youtube");
});

test("trailing punctuation stays outside the address; plain words are untouched", () => {
  const context = load();
  const spoken = text => vm.runInContext(`buildSpeechProjection(${JSON.stringify(text)}).spoken`, context);
  assert.equal(spoken("Read it at https://torahmeirah.com/en/essays/hanukkah-5786."), "Read it at torahmeirah.com.");
  assert.equal(spoken("See (www.example.org/page) now"), "See (example.org) now");
  assert.equal(spoken("However, whatever happens, we stay."), "However, whatever happens, we stay.");
});

test("sentences are not split inside a web address or a number", () => {
  const context = load();
  const filler = "This line is long enough to need splitting at some point soon. ".repeat(3);
  const text = filler + "Video: https://www.youtube.com/watch?v=abc and version 4.07 here. Next one.";
  const chunks = vm.runInContext(`splitText(${JSON.stringify(text)})`, context);
  assert.ok(chunks.some(chunk => chunk.includes("watch?v=abc and version 4.07 here.")), chunks.join(" | "));
});

test("the sentence highlight does not stop at the ? inside a web address", () => {
  const context = vm.createContext({ Intl });
  vm.runInContext(declaration("getSentenceRange"), context);
  const text = "Video: https://www.youtube.com/watch?v=abc [4:07, first published 2025] Next one here.";
  const range = vm.runInContext(`getSentenceRange(${JSON.stringify(text)}, 3)`, context);
  assert.ok(text.slice(range.start, range.end).includes("watch?v=abc [4:07"), text.slice(range.start, range.end));
  const two = "First sentence. Second sentence.";
  const second = vm.runInContext(`getSentenceRange(${JSON.stringify(two)}, 20)`, context);
  assert.equal(two.slice(second.start, second.end), "Second sentence.");
});
