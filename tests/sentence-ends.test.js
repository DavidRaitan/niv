// Niv ends an utterance only at a real sentence end, so the voice never stops
// as if at a full stop after "Dr.", "J.", "3.5", "e.g.", an ellipsis that runs
// on, a verse reference, or a line wrapped mid-sentence in a PDF.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const L = require("../language-utils");

const chunks = (text, options = {}) =>
  L.buildAdaptiveChunks(text, { maxLength: 300, probeWords: 0, ...options }).map(chunk => chunk.text);

test("titles and abbreviations do not end a sentence", () => {
  assert.deepEqual(chunks("Dr. Smith and Mr. Jones met St. Paul. They talked."),
    ["Dr. Smith and Mr. Jones met St. Paul.", "They talked."]);
  assert.deepEqual(chunks("Use a source, e.g. Rashi, i.e. the classic one. Then stop."),
    ["Use a source, e.g. Rashi, i.e. the classic one.", "Then stop."]);
  assert.deepEqual(chunks("El Sr. García y la Dra. López llegaron. Luego se fueron."),
    ["El Sr. García y la Dra. López llegaron.", "Luego se fueron."]);
});

test("initials do not end a sentence", () => {
  assert.deepEqual(chunks("J. Sacks wrote it. R. Akiva agreed. J.R.R. Tolkien wrote books. Done."),
    ["J. Sacks wrote it.", "R. Akiva agreed.", "J.R.R. Tolkien wrote books.", "Done."]);
});

test("decimals and section numbers do not end a sentence; a year before a capital does", () => {
  assert.deepEqual(chunks("The value is 3.5 and section 1.2.3 applies. Next."),
    ["The value is 3.5 and section 1.2.3 applies.", "Next."]);
  assert.deepEqual(chunks("It ended in 1948. The next year began."), ["It ended in 1948.", "The next year began."]);
});

test("an ellipsis ends a sentence only before a capital letter", () => {
  assert.deepEqual(chunks("And then... he left. Wait… What happened? Nothing."),
    ["And then... he left.", "Wait…", "What happened?", "Nothing."]);
  assert.deepEqual(chunks("He paused . . . and went on."), ["He paused . . . and went on."]);
  assert.deepEqual(chunks("ואז... הוא הלך הביתה."), ["ואז... הוא הלך הביתה."]);
});

test("verse and page references do not end a sentence", () => {
  assert.deepEqual(chunks("See Gen. 1:1 and Ps. 23:4 for more. Also p. 45 and vol. 2 of the set. End."),
    ["See Gen. 1:1 and Ps. 23:4 for more.", "Also p. 45 and vol. 2 of the set.", "End."]);
  assert.deepEqual(chunks("As in Ber. 5a and Shab. 31a, the rule holds. Next."),
    ["As in Ber. 5a and Shab. 31a, the rule holds.", "Next."]);
});

test("Hebrew abbreviations with ״ or ׳, and a Hebrew initial, do not end a sentence", () => {
  assert.deepEqual(chunks("אמר ר׳ עקיבא שהרמב״ם צדק. ר. יוחנן חלק עליו. סוף."),
    ["אמר ר׳ עקיבא שהרמב״ם צדק.", "ר. יוחנן חלק עליו.", "סוף."]);
  assert.deepEqual(chunks('הרמב"ם כתב זאת. ואז הלך.'), ['הרמב"ם כתב זאת.', "ואז הלך."]);
});

test("closing quotes stay with their sentence; a lowercase word after ? continues it", () => {
  assert.deepEqual(chunks('He said "go." Then he left. "Really?" she asked. Yes.'),
    ['He said "go."', "Then he left.", '"Really?" she asked.', "Yes."]);
});

test("a line wrapped mid-sentence (PDF text) is not a stop; paragraphs and list items still are", () => {
  assert.deepEqual(chunks("The covenant was not a contract but a\nrelationship of mutual trust. It ends.\nNew paragraph here."),
    ["The covenant was not a contract but a relationship of mutual trust.", "It ends.", "New paragraph here."]);
  assert.deepEqual(chunks("Steps to follow\n1. Open the file.\nb. Save it."), ["Steps to follow", "1. Open the file.", "b. Save it."]);
  assert.deepEqual(chunks("Weekly report\nshort list"), ["Weekly report", "short list"]);
});

test("joinWrappedLines repairs hyphenated and wrapped PDF lines", () => {
  assert.equal(L.joinWrappedLines("It was effec-\ntive for all of the people who were\nthere, and more.\nNew paragraph."),
    "It was effective for all of the people who were there, and more.\nNew paragraph.");
  assert.equal(L.joinWrappedLines("Heading\nThe body starts here."), "Heading\nThe body starts here.");
  assert.equal(L.continuesSentence("as the Talmud teaches in a long passage about", "the nature of"), true);
  assert.equal(L.continuesSentence("The end of a sentence.", "next"), false);
});

test("a chunk of punctuation alone is never sent to the voice (it would say 'dot')", () => {
  const result = chunks("Hello there . . . \n…\n.\nThe end.");
  assert.ok(result.every(text => /[\p{L}\p{N}]/u.test(text)), JSON.stringify(result));
  assert.deepEqual(result, ["Hello there . . .", "The end."]);
});

test("isSentenceEnd and findSentenceEnd", () => {
  const text = "Dr. Cohen spoke. Then silence.";
  assert.equal(L.isSentenceEnd(text, 2), false);
  assert.equal(L.isSentenceEnd(text, 15), true);
  assert.equal(L.findSentenceEnd(text), 16);
});

// The player's own helpers use the shared rule when NivLanguage is loaded.
const source = fs.readFileSync(require.resolve("../tts-player.js"), "utf8");
function declaration(name) {
  const start = source.search(new RegExp(`  (?:async )?function ${name}\\(`));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n  }", start) + 4);
}

test("the sentence highlight in the player does not stop at Dr. or J.", () => {
  const context = vm.createContext({ Intl, NivLanguage: L });
  vm.runInContext(declaration("getSentenceRange"), context);
  const text = "Dr. Smith met J. Sacks in 1990. Then they parted.";
  const range = vm.runInContext(`getSentenceRange(${JSON.stringify(text)}, 2)`, context);
  assert.equal(text.slice(range.start, range.end), "Dr. Smith met J. Sacks in 1990.");
  const next = vm.runInContext(`getSentenceRange(${JSON.stringify(text)}, 40)`, context);
  assert.equal(text.slice(next.start, next.end), "Then they parted.");
});

test("fixed-voice splitting in the player does not break at an abbreviation", () => {
  const context = vm.createContext({ NivLanguage: L });
  vm.runInContext(declaration("splitText"), context);
  const filler = "This sentence is here only to make the text long enough to split. ".repeat(3);
  const text = filler + "Then Dr. Smith and Mr. Jones arrived at the door. End.";
  const result = vm.runInContext(`splitText(${JSON.stringify(text)})`, context);
  assert.ok(result.every(chunk => !/(?:Dr|Mr)\.$/.test(chunk)), JSON.stringify(result));
});

test("a space before a full stop is dropped from the spoken text, so it is never read as 'dot'", () => {
  const urlLine = source.match(/  const SPEECH_URL = .*\n/)[0];
  const context = vm.createContext({});
  vm.runInContext(urlLine + declaration("speakableUrlAt") + declaration("buildSpeechProjection"), context);
  const text = "The end of the line . Next part , here";
  const projection = vm.runInContext(`buildSpeechProjection(${JSON.stringify(text)})`, context);
  assert.equal(projection.spoken, "The end of the line. Next part, here");
  assert.equal(text[projection.spokenToRaw[projection.spoken.indexOf(".")]], ".");
});
