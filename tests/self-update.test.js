const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const U = require("../self-update.js");

const root = path.join(__dirname, "..");
const enc = text => new TextEncoder().encode(text);

// A small ZIP like GitHub's: everything inside "niv-main/", one file deflated.
function makeZip(files, { breakCrc = false } = {}) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, text, deflate] of [["niv-main/", null], ...files]) {
    const bytes = text == null ? Buffer.alloc(0) : Buffer.from(text);
    const packed = deflate ? zlib.deflateRawSync(bytes) : bytes;
    const crc = (U.crc32(bytes) ^ (breakCrc && text ? 1 : 0)) >>> 0;
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length + 1, 8); end.writeUInt16LE(files.length + 1, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// In-memory stand-in for a folder picked with showDirectoryPicker().
function memoryDir(files = {}, log = []) {
  const handle = prefix => ({
    async getDirectoryHandle(name, { create } = {}) {
      const dir = prefix + name + "/";
      if (!create && !Object.keys(files).some(key => key.startsWith(dir))) throw Object.assign(new Error(), { name: "NotFoundError" });
      return handle(dir);
    },
    async getFileHandle(name, { create } = {}) {
      const key = prefix + name;
      if (!(key in files) && !create) throw Object.assign(new Error(), { name: "NotFoundError" });
      return {
        async getFile() { const bytes = files[key]; return { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }; },
        async createWritable() { const parts = []; return { write: async data => parts.push(Buffer.from(data)), close: async () => { files[key] = new Uint8Array(Buffer.concat(parts)); log.push(key); } }; }
      };
    }
  });
  return handle("");
}

const MANIFEST_OLD = '{"name":"Niv","version":"1.2"}', MANIFEST_NEW = '{"name":"Niv","version":"1.3"}';
const zipFetch = zip => async url => {
  assert.match(url, /^https:\/\/codeload\.github\.com\/DavidRaitan\/niv\/zip\/refs\/heads\/main$/);
  return { ok: true, arrayBuffer: async () => zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.length) };
};

test("unzip reads stored and deflated files and drops the top folder", async () => {
  const files = await U.unzip(makeZip([["niv-main/a.txt", "plain"], ["niv-main/sub/b.js", "packed ".repeat(50), true]]));
  assert.deepEqual(files.map(file => [file.path, new TextDecoder().decode(file.bytes)]),
    [["a.txt", "plain"], ["sub/b.js", "packed ".repeat(50)]]);
});

test("a damaged file stops the update before anything is written", async () => {
  const log = [];
  const dir = memoryDir({ "manifest.json": enc(MANIFEST_OLD) }, log);
  const zip = makeZip([["niv-main/manifest.json", MANIFEST_NEW], ["niv-main/x.js", "new"]], { breakCrc: true });
  await assert.rejects(U.update(dir, { fetch: zipFetch(zip) }), /corrupt/);
  assert.deepEqual(log, []);
});

test("update writes only changed files, new folders included, manifest last", async () => {
  const log = [];
  const files = { "manifest.json": enc(MANIFEST_OLD), "same.js": enc("same"), "old.js": enc("v1") };
  const zip = makeZip([["niv-main/manifest.json", MANIFEST_NEW], ["niv-main/old.js", "v2", true], ["niv-main/same.js", "same"], ["niv-main/new/deep.css", "x"]]);
  const result = await U.update(memoryDir(files, log), { fetch: zipFetch(zip) });
  assert.deepEqual(log, ["old.js", "new/deep.css", "manifest.json"]);
  assert.equal(result.version, "1.3");
  assert.equal(new TextDecoder().decode(files["old.js"]), "v2");
  const again = await U.update(memoryDir(files), { fetch: zipFetch(zip) });
  assert.deepEqual(again.changed, []);
});

test("GitHub saying no leaves the folder alone", async () => {
  const dir = memoryDir({ "manifest.json": enc(MANIFEST_OLD) });
  await assert.rejects(U.update(dir, { fetch: async () => ({ ok: false, status: 429 }) }), /busy/);
  await assert.rejects(U.update(dir, { fetch: async () => { throw new TypeError("net"); } }), /offline/);
});

test("only the running Niv folder is accepted, and never a git copy", async () => {
  assert.deepEqual(await U.checkFolder(memoryDir({ "manifest.json": enc(MANIFEST_OLD) }), MANIFEST_OLD), { ok: true });
  assert.equal((await U.checkFolder(memoryDir({ "manifest.json": enc(MANIFEST_OLD) }), MANIFEST_NEW)).reason, "other-copy");
  assert.equal((await U.checkFolder(memoryDir({ "manifest.json": enc('{"name":"Other"}') }), null)).reason, "not-niv");
  assert.equal((await U.checkFolder(memoryDir({ "photo.jpg": enc("x") }), null)).reason, "not-niv");
  assert.equal((await U.checkFolder(memoryDir({ ".git/HEAD": enc("ref"), "manifest.json": enc(MANIFEST_OLD) }), MANIFEST_OLD)).reason, "git");
});

test("the panel opens the update page, which loads its scripts in order, and dev-reload waits for it", () => {
  const html = fs.readFileSync(path.join(root, "update.html"), "utf8");
  const order = ["update-check.js", "self-update.js", "update.js"].map(file => html.indexOf(`src="${file}"`));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])));
  assert.match(fs.readFileSync(path.join(root, "popup.js"), "utf8"), /getURL\("update\.html"\)/);
  assert.match(fs.readFileSync(path.join(root, "dev-reload.js"), "utf8"), /nivUpdating/);
});
