const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("both Niv readers load the notes panel after the player", () => {
  for (const page of ["file-viewer.html", "pdf-viewer.html"]) {
    const html = read(page);
    assert.ok(html.indexOf("reader-notes.js") > html.indexOf("tts-player.js"), page);
  }
});

test("notes are hidden by default, never read aloud, and saved per document", () => {
  const notes = read("reader-notes.js");
  assert.match(notes, /panel\.inert = true/);
  assert.match(notes, /actions\.append\(toggle\)/);
  assert.match(notes, /data-niv-ignore/);
  assert.match(notes, /store\.put\("notes", \{ id: key, docId: key, html, text \}\)/);
  assert.match(notes, /store\.docIdFor\(location, document\.title\)/);
  assert.match(read("niv-store.js"), /location|loc\.pathname\}\$\{loc\.search\}\|\$\{title\}/);
});
