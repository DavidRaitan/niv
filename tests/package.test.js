const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");
const load = () => import(pathToFileURL(path.join(root, "scripts", "package.mjs")).href);

test("the store build has no dev, test or doc files, and loads only files it has", async () => {
  const { buildStore, DEV_FILES } = await load();
  const { dir, files, manifest } = buildStore({ root, zip: false });
  try {
    for (const file of DEV_FILES) assert.ok(!files.includes(file), `${file} is left out`);
    assert.ok(!files.some(file => /^(tests|project-docs|worker|types|scripts|\.github)\//.test(file)));
    for (const file of ["CLAUDE.md", "package.json", "eslint.config.mjs"]) assert.ok(!files.includes(file));
    for (const file of ["manifest.json", "background.js", "tts-player.js", "LICENSE", "NOTICE", "whats-new.json"]) assert.ok(files.includes(file), file);
    assert.ok(files.some(file => file.startsWith("vendor/pdfjs/")), "pdf.js ships");
    assert.ok(!manifest.permissions.includes("alarms"), "only the dev files used alarms");
    assert.equal(manifest.key, undefined);
    assert.equal(manifest.update_url, undefined);
    const repoManifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    assert.equal(manifest.version, repoManifest.version);
    const background = fs.readFileSync(path.join(dir, "background.js"), "utf8");
    assert.doesNotMatch(background, /dev-reload\.js|update-check\.js/);
    assert.match(background, /^importScripts\("language-utils\.js"/);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, "popup.html"), "utf8"), /update-check\.js/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("only the lines marked niv:dev-only are dropped", async () => {
  const { stripDevLines } = await load();
  assert.equal(stripDevLines("a\nb(); // niv:dev-only\nc"), "a\nc");
  assert.equal(stripDevLines('<script src="x.js"></script> <!-- niv:dev-only -->\n<p>'), "<p>");
});

test("the GitHub copy still loads its updater, and the popup works without it", () => {
  assert.match(fs.readFileSync(path.join(root, "background.js"), "utf8"), /importScripts\("dev-reload\.js", "update-check\.js"\); \/\/ niv:dev-only/);
  assert.match(fs.readFileSync(path.join(root, "popup.html"), "utf8"), /<script src="update-check\.js"><\/script> <!-- niv:dev-only -->/);
  assert.match(fs.readFileSync(path.join(root, "popup.js"), "utf8"), /if \(globalThis\.NivUpdate\) \(async \(\) => \{/);
});
