const test = require("node:test");
const assert = require("node:assert/strict");
const { pick } = require("../ask-passages.js");

const filler = n => Array.from({ length: n }, (_, i) => `Section ${i}. ` + "General background about the company and its markets. ".repeat(12)).join("\n");

test("short documents are sent whole", () => {
  assert.equal(pick("A short memo.\nTwo lines.", "what is this"), "A short memo.\nTwo lines.");
});

test("long documents keep the opening, the matching passage and the reader's place, within the limit", () => {
  const doc = "Title: Merger memo\n" + filler(20) + "\nThe hydrocarbon royalty clause pays 12 percent to Allen.\n" + filler(20) +
    "\n[The reader is here]\nClosing remarks about timing.\n" + filler(20);
  const out = pick(doc, "Who gets the royalty?", 6000);
  assert.ok(out.length <= 6000 + 200);
  assert.match(out, /^Title: Merger memo/);
  assert.match(out, /royalty clause pays 12 percent/);
  assert.match(out, /\[The reader is here\]/);
  assert.match(out, /\[… left out …\]/);
  assert.ok(out.indexOf("royalty clause") < out.indexOf("[The reader is here]"), "passages stay in document order");
});

test("a question with no matching words gets passages from the whole document", () => {
  const doc = filler(60);
  const out = pick(doc, "summarize this", 6000);
  assert.match(out, /Section 0\./);
  const last = Math.max(...[...out.matchAll(/Section (\d+)\./g)].map(m => Number(m[1])));
  assert.ok(last > 40, `reaches the end of the document (last section ${last})`);
});

test("Hebrew questions match Hebrew passages", () => {
  const doc = filler(30) + "\nהחוזה קובע תמלוגים של שנים עשר אחוז לאלן.\n" + filler(30);
  assert.match(pick(doc, "מה קובע החוזה על תמלוגים?", 5000), /תמלוגים של שנים עשר/);
});
