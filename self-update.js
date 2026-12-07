// One-click update for copies installed from GitHub with "Load unpacked".
// Chrome can't update those, but it lets a page write to a folder the user
// picked. So once the user has chosen their Niv folder, Niv downloads only
// GitHub's ZIP (the same one the README links to), unpacks it here, and
// writes only the files that changed into that same folder; notes and
// settings stay, because the folder (and so the extension) is the same. Each
// file's checksum is verified before anything is written. The ZIP avoids
// GitHub's API, which allows only 60 requests an hour per network. A git copy
// is left alone (use `git pull` there).
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivSelfUpdate = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const ZIP_URL = "https://codeload.github.com/DavidRaitan/niv/zip/refs/heads/main";

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  async function inflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // Reads a ZIP into [{ path, bytes }], dropping the top folder ("niv-main/").
  // Throws "corrupt" when any file's size or checksum is wrong.
  async function unzip(buffer) {
    const data = new Uint8Array(buffer);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let end = -1;
    for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) throw new Error("corrupt");
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    const files = [];
    for (let n = 0; n < count; n++) {
      if (view.getUint32(at, true) !== 0x02014b50) throw new Error("corrupt");
      const method = view.getUint16(at + 10, true), crc = view.getUint32(at + 16, true);
      const packed = view.getUint32(at + 20, true), size = view.getUint32(at + 24, true);
      const nameLength = view.getUint16(at + 28, true), extra = view.getUint16(at + 30, true), comment = view.getUint16(at + 32, true);
      const local = view.getUint32(at + 42, true);
      const name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLength));
      at += 46 + nameLength + extra + comment;
      if (name.endsWith("/")) continue;
      if (view.getUint32(local, true) !== 0x04034b50) throw new Error("corrupt");
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const raw = data.subarray(start, start + packed);
      const bytes = method === 0 ? raw.slice() : method === 8 ? await inflate(raw) : null;
      if (!bytes || bytes.length !== size || crc32(bytes) !== crc) throw new Error("corrupt");
      const path = name.split("/").slice(1).join("/");
      if (path && !path.split("/").some(part => part === ".." || part === ".git")) files.push({ path, bytes });
    }
    return files;
  }

  const sameBytes = (a, b) => a && b && a.length === b.length && a.every((byte, i) => byte === b[i]);

  async function folderAt(dir, parts, create) {
    for (const part of parts) dir = await dir.getDirectoryHandle(part, { create });
    return dir;
  }

  async function readFile(dir, path) {
    try {
      const parts = path.split("/");
      const folder = await folderAt(dir, parts.slice(0, -1), false);
      const file = await (await folder.getFileHandle(parts.at(-1))).getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      return null;
    }
  }

  async function writeFile(dir, path, bytes) {
    const parts = path.split("/");
    const folder = await folderAt(dir, parts.slice(0, -1), true);
    const writable = await (await folder.getFileHandle(parts.at(-1), { create: true })).createWritable();
    await writable.write(bytes);
    await writable.close();
  }

  async function hasEntry(dir, name) {
    try { await dir.getDirectoryHandle(name); return true; } catch (error) { /* not a folder */ }
    try { await dir.getFileHandle(name); return true; } catch (error) { return false; }
  }

  // Is this the folder this copy of Niv runs from? Its manifest must match
  // the running one byte for byte, so a second copy or another folder is refused.
  async function checkFolder(dir, runningManifest) {
    if (await hasEntry(dir, ".git")) return { ok: false, reason: "git" };
    const bytes = await readFile(dir, "manifest.json");
    if (!bytes) return { ok: false, reason: "not-niv" };
    const text = new TextDecoder().decode(bytes);
    let name = "";
    try { name = JSON.parse(text).name; } catch (error) { /* not JSON */ }
    if (name !== "Niv") return { ok: false, reason: "not-niv" };
    if (runningManifest != null && text !== runningManifest) return { ok: false, reason: "other-copy" };
    return { ok: true };
  }

  // Writes every file that differs from GitHub main. manifest.json goes last,
  // so a half-finished update never looks finished. Nothing is deleted.
  async function update(dir, { fetch: fetchImpl = globalThis.fetch, onProgress = () => {} } = {}) {
    let response;
    try { response = await fetchImpl(ZIP_URL, { cache: "no-store" }); } catch (error) { throw new Error("offline", { cause: error }); }
    if (!response.ok) throw new Error(response.status === 403 || response.status === 429 ? "busy" : "offline");
    const files = await unzip(await response.arrayBuffer());
    if (!files.some(file => file.path === "manifest.json")) throw new Error("corrupt");
    onProgress(0.4);
    const changed = [];
    for (const file of files) {
      if (!sameBytes(await readFile(dir, file.path), file.bytes)) changed.push(file);
    }
    changed.sort((a, b) => (a.path === "manifest.json") - (b.path === "manifest.json"));
    for (const [index, file] of changed.entries()) {
      await writeFile(dir, file.path, file.bytes);
      onProgress(0.4 + 0.6 * (index + 1) / changed.length);
    }
    const manifest = changed.find(file => file.path === "manifest.json");
    const version = manifest ? JSON.parse(new TextDecoder().decode(manifest.bytes)).version : null;
    return { changed: changed.map(file => file.path), version };
  }

  return { crc32, unzip, checkFolder, update, readFile };
});
