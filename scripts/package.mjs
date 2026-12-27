// Builds the Chrome Web Store copy of Niv: `npm run package` writes
// dist/niv-<version>.zip. The Store copy is the same code minus what only the
// copy loaded from the GitHub folder needs (it reloads itself while files
// change and updates itself from GitHub; the Store updates its copy), minus
// the repo's tests, docs, tools and the Worker.
//   - files: tracked by git, minus EXCLUDE_DIRS, EXCLUDE_FILES and DEV_FILES
//   - lines marked `niv:dev-only` in .js and .html files are dropped
//   - permissions only the dev files use (DEV_PERMISSIONS) leave the manifest
// Then every file the manifest, a page (<script src>, <link href>) or the
// service worker (importScripts) loads is checked to be in the package.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEV_FILES = ["dev-reload.js", "update-check.js", "self-update.js", "update.html", "update.js", "update.css"];
export const DEV_PERMISSIONS = ["alarms"];
const EXCLUDE_DIRS = ["tests/", "project-docs/", "worker/", "phone/", "types/", "scripts/", ".github/"];
const EXCLUDE_FILES = [".gitignore", "CLAUDE.md", "README.md", "PRIVACY.md", "eslint.config.mjs", "jsconfig.json", "package.json", "package-lock.json"];
const DEV_MARK = "niv:dev-only";

const here = path.dirname(fileURLToPath(import.meta.url));

export function storeFiles(root) {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  return tracked.filter(file =>
    !EXCLUDE_DIRS.some(dir => file.startsWith(dir)) &&
    !EXCLUDE_FILES.includes(file) && !DEV_FILES.includes(file) &&
    fs.existsSync(path.join(root, file)));
}

// Drops the lines marked for the GitHub copy only.
export function stripDevLines(text) {
  return text.split("\n").filter(line => !line.includes(DEV_MARK)).join("\n");
}

export function storeManifest(manifest) {
  const copy = JSON.parse(JSON.stringify(manifest));
  copy.permissions = (copy.permissions || []).filter(name => !DEV_PERMISSIONS.includes(name));
  delete copy.key;
  delete copy.update_url;
  return copy;
}

// Every local file the package loads, with who loads it.
export function loadedFiles(dir) {
  const refs = [];
  const add = (file, from) => { if (file && !/^[a-z]+:|^\/\/|^#/i.test(file)) refs.push({ file: file.replace(/^\.?\//, "").split(/[?#]/)[0], from }); };
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  add(manifest.background?.service_worker, "manifest");
  add(manifest.action?.default_popup, "manifest");
  add(manifest.options_ui?.page, "manifest");
  for (const icon of Object.values({ ...manifest.icons, ...manifest.action?.default_icon })) add(icon, "manifest");
  for (const script of manifest.content_scripts || []) for (const file of [...(script.js || []), ...(script.css || [])]) add(file, "manifest");
  for (const rules of manifest.declarative_net_request?.rule_resources || []) add(rules.path, "manifest");
  const walk = folder => fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? walk(path.join(folder, entry.name)) : [path.join(folder, entry.name)]);
  for (const full of walk(dir)) {
    const name = path.relative(dir, full).split(path.sep).join("/");
    if (name.startsWith("vendor/")) continue;
    if (name.endsWith(".html")) {
      const html = fs.readFileSync(full, "utf8");
      for (const match of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)) add(path.posix.join(path.posix.dirname(name), match[1]), name);
    } else if (name.endsWith(".js")) {
      const js = fs.readFileSync(full, "utf8");
      for (const call of js.matchAll(/importScripts\(([^)]*)\)/g)) for (const arg of call[1].matchAll(/["']([^"']+)["']/g)) add(arg[1], name);
    }
  }
  return refs;
}

export function buildStore({ root = path.resolve(here, ".."), outDir = path.join(root, "dist"), zip = true } = {}) {
  const manifest = storeManifest(JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8")));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "niv-store-"));
  const files = storeFiles(root);
  for (const file of files) {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (file === "manifest.json") fs.writeFileSync(target, JSON.stringify(manifest, null, 2) + "\n");
    else if (/\.(js|html)$/.test(file) && !file.startsWith("vendor/")) fs.writeFileSync(target, stripDevLines(fs.readFileSync(path.join(root, file), "utf8")));
    else fs.copyFileSync(path.join(root, file), target);
  }
  const missing = loadedFiles(dir).filter(ref => !fs.existsSync(path.join(dir, ref.file)));
  if (missing.length) throw new Error("The store build loads files it does not have: " + missing.map(ref => `${ref.file} (from ${ref.from})`).join(", "));
  let zipPath = null;
  if (zip) {
    fs.mkdirSync(outDir, { recursive: true });
    zipPath = path.join(outDir, `niv-${manifest.version}.zip`);
    fs.rmSync(zipPath, { force: true });
    execFileSync("zip", ["-X", "-q", "-r", zipPath, "."], { cwd: dir });
  }
  return { dir, zipPath, files, manifest };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { zipPath, files, manifest, dir } = buildStore();
  const size = fs.statSync(zipPath).size;
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`Niv ${manifest.version}: ${files.length} files, ${(size / 1024 / 1024).toFixed(2)} MB -> ${path.relative(process.cwd(), zipPath)}`);
}
