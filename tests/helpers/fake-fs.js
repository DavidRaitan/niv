// An in-memory FileSystemDirectoryHandle, just enough for niv-library.js:
// entries(), getDirectoryHandle / getFileHandle (with { create }), removeEntry,
// getFile() (a real File), createWritable() (a real WritableStream that also
// has write/close/abort, like Chrome's), and query/requestPermission that a
// test can change (`control.permission`, `control.grantOnRequest`).
// Every write is logged in `control.writes` ({ path, bytes }) so tests can
// check that big files go in chunks.
function notFound(name) {
  return Object.assign(new Error(`A requested file or directory could not be found: ${name}`), { name: "NotFoundError" });
}

function createFakeFolder(name = "Library", control = { permission: "granted", grantOnRequest: true, writes: [], requests: 0 }) {
  function dirHandle(dirName, entries, path) {
    const handle = {
      kind: "directory", name: dirName, _entries: entries,
      async queryPermission() { return control.permission; },
      async requestPermission() {
        control.requests++;
        if (control.grantOnRequest) control.permission = "granted";
        return control.permission;
      },
      async *entries() {
        if (control.permission !== "granted") throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
        for (const [key, value] of [...entries]) yield [key, value.handle];
      },
      async getDirectoryHandle(child, { create = false } = {}) {
        const found = entries.get(child);
        if (found) {
          if (found.handle.kind !== "directory") throw Object.assign(new Error("Not a folder"), { name: "TypeMismatchError" });
          return found.handle;
        }
        if (!create) throw notFound(child);
        if (control.permission !== "granted") throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
        const made = { handle: dirHandle(child, new Map(), `${path}${child}/`) };
        entries.set(child, made);
        return made.handle;
      },
      async getFileHandle(child, { create = false } = {}) {
        const found = entries.get(child);
        if (found) {
          if (found.handle.kind !== "file") throw Object.assign(new Error("Not a file"), { name: "TypeMismatchError" });
          return found.handle;
        }
        if (!create) throw notFound(child);
        if (control.permission !== "granted") throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
        const made = { handle: fileHandle(child, `${path}${child}`) };
        entries.set(child, made);
        return made.handle;
      },
      async removeEntry(child) {
        if (!entries.has(child)) throw notFound(child);
        entries.delete(child);
      }
    };
    return handle;
  }

  function fileHandle(fileName, path) {
    const state = { bytes: new Uint8Array(0), modified: Date.now() };
    return {
      kind: "file", name: fileName, _state: state,
      async getFile() {
        if (control.permission !== "granted") throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
        return new File([state.bytes], fileName, { lastModified: state.modified });
      },
      async createWritable() {
        if (control.permission !== "granted") throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
        const parts = [];
        const toBytes = async data => {
          if (typeof data === "string") return new TextEncoder().encode(data);
          if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
          if (data instanceof ArrayBuffer) return new Uint8Array(data);
          if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
          throw new TypeError("Unsupported write");
        };
        const stream = new WritableStream({
          async write(chunk) {
            const bytes = await toBytes(chunk);
            control.writes.push({ path, bytes: bytes.byteLength });
            parts.push(bytes);
          },
          close() {
            const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
            const out = new Uint8Array(total);
            let at = 0;
            for (const part of parts) { out.set(part, at); at += part.byteLength; }
            state.bytes = out;
            state.modified = Date.now();
          }
        });
        stream.write = async data => { const writer = stream.getWriter(); try { await writer.write(data); } finally { writer.releaseLock(); } };
        stream.close = async () => { const writer = stream.getWriter(); try { await writer.close(); } finally { writer.releaseLock(); } };
        stream.abort = async () => { parts.length = 0; };
        return stream;
      }
    };
  }

  const root = dirHandle(name, new Map(), "");
  // Test helpers: put a file at a path, read one back, list what is there.
  async function at(path, { create = false } = {}) {
    const parts = path.split("/");
    let dir = root;
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create });
    return dir.getFileHandle(parts[parts.length - 1], { create });
  }
  return {
    root, control,
    async write(path, content, modified) {
      const keep = control.permission;
      control.permission = "granted";
      const handle = await at(path, { create: true });
      handle._state.bytes = typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
      if (modified) handle._state.modified = modified;
      control.permission = keep;
    },
    async read(path) {
      const keep = control.permission;
      control.permission = "granted";
      try { return new TextDecoder().decode((await at(path))._state.bytes); }
      catch { return null; }
      finally { control.permission = keep; }
    },
    async bytes(path) {
      const handle = await at(path);
      return handle._state.bytes;
    },
    list(dirPath = "") {
      let entries = root._entries;
      for (const part of dirPath ? dirPath.split("/") : []) entries = entries.get(part)?.handle._entries || new Map();
      return [...entries.keys()].sort();
    }
  };
}

module.exports = { createFakeFolder };
