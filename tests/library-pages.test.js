// The library folder's pages load their scripts in the right order, and the
// panel, the reader sidebar and Settings lead to them.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const scripts = page => [...read(page).matchAll(/<script src="([^"]+)"/g)].map(match => match[1]);
const before = (list, a, b, page) => {
  assert.ok(list.includes(a), `${page} loads ${a}`);
  assert.ok(list.includes(b), `${page} loads ${b}`);
  assert.ok(list.indexOf(a) < list.indexOf(b), `${page}: ${a} before ${b}`);
};

test("the library, Settings and both readers load the store, then the engine, then the folder", () => {
  for (const page of ["library.html", "options.html", "pdf-viewer.html", "file-viewer.html"]) {
    const list = scripts(page);
    before(list, "niv-store.js", "niv-sync.js", page);
    before(list, "niv-sync.js", "niv-library.js", page);
  }
  before(scripts("library.html"), "niv-library.js", "library.js", "library.html");
  before(scripts("library.html"), "file-formats.js", "library.js", "library.html");
  before(scripts("options.html"), "niv-library.js", "options-library.js", "options.html");
  for (const page of ["pdf-viewer.html", "file-viewer.html"]) {
    before(scripts(page), "niv-library.js", "reader-library.js", page);
    before(scripts(page), "reader-notes.js", "reader-library.js", page);
  }
});

test("the panel, the reader sidebar and Settings lead to the library", () => {
  assert.match(read("popup.html"), /id="open-library"/);
  assert.match(read("popup.js"), /\$\("open-library"\)\.onclick = \(\) => \{ chrome\.tabs\.create\(\{ url: chrome\.runtime\.getURL\("library\.html"\) \}\)/);
  assert.match(read("reader-notes.js"), /<a class="side-library" href="library\.html"[^>]*>Library<\/a>/);
  const options = read("options.html");
  for (const id of ["library-choose", "library-allow", "library-open", "library-forget"]) assert.match(options, new RegExp(`id="${id}"`));
});

test("the library page keeps Niv's look: the settings styles, the accent, light and dark", () => {
  const html = read("library.html");
  assert.ok(html.indexOf('href="options.css"') < html.indexOf('href="library.css"'));
  for (const id of ["lib-search", "lib-list", "lib-allow-button", "lib-choose", "lib-change", "lib-forget"]) assert.match(html, new RegExp(`id="${id}"`));
  const css = read("library.css");
  assert.match(css, /var\(--niv-accent, var\(--accent\)\)/);
  // Colors come from the shared theme variables (a hex only as a var() fallback),
  // so dark mode follows the settings page.
  let bare = css;
  while (/var\([^()]*\)/.test(bare)) bare = bare.replace(/var\([^()]*\)/g, "");
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b/i);
});
