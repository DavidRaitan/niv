// A tiny in-memory IndexedDB, just enough for niv-store.js: open with an
// upgrade, object stores with a keyPath, get / getAll / put / delete, and
// transactions that complete after their requests (or abort on a failure).
// `failPuts` makes the next N put transactions abort, to test error paths.
function createFakeIndexedDB() {
  const databases = new Map();
  const clone = value => { try { return structuredClone(value); } catch { return value; } };
  const later = fn => setTimeout(fn, 0);
  const control = { failPuts: 0, transactions: 0 };

  function request(executor) {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try { req.result = executor(); req.onsuccess?.({ target: req }); }
      catch (error) { req.error = error; req.onerror?.({ target: req }); }
    });
    return req;
  }

  function makeDb(data, name) {
    return {
      name,
      objectStoreNames: { contains: store => data.stores.has(store) },
      createObjectStore(store, { keyPath }) { data.stores.set(store, { keyPath, rows: new Map() }); },
      close() {},
      transaction(names, mode) {
        control.transactions++;
        const list = [].concat(names);
        for (const store of list) if (!data.stores.has(store)) throw new Error(`NotFoundError: ${store}`);
        const fail = mode === "readwrite" && control.failPuts > 0 && control.failPuts--;
        const staged = [];
        const tx = {
          error: null, oncomplete: null, onerror: null, onabort: null,
          objectStore(store) {
            const table = data.stores.get(store);
            return {
              get: id => request(() => clone(table.rows.get(id))),
              getAll: () => request(() => [...table.rows.values()].map(clone)),
              put: value => request(() => { staged.push(() => table.rows.set(value[table.keyPath], clone(value))); return value[table.keyPath]; }),
              delete: id => request(() => { staged.push(() => table.rows.delete(id)); })
            };
          }
        };
        // Requests run as microtasks; the transaction ends after them.
        later(() => later(() => {
          if (fail) { tx.error = new Error("AbortError: fake failure"); tx.onabort?.(); return; }
          for (const apply of staged) apply();
          tx.oncomplete?.();
        }));
        return tx;
      }
    };
  }

  return {
    control,
    dump: name => {
      const data = databases.get(name);
      return data && Object.fromEntries([...data.stores].map(([store, table]) => [store, [...table.rows.values()]]));
    },
    open(name, version) {
      const req = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      later(() => {
        let data = databases.get(name);
        const oldVersion = data?.version || 0;
        if (!data) databases.set(name, data = { version: 0, stores: new Map() });
        req.result = makeDb(data, name);
        if (version > oldVersion) { data.version = version; req.onupgradeneeded?.({ target: req, oldVersion }); }
        req.onsuccess?.({ target: req });
      });
      return req;
    }
  };
}

// chrome.storage.local in memory, with the same get/set/remove shape.
function createFakeChromeStorage(initial = {}) {
  const data = structuredClone(initial);
  return {
    data,
    async get(keys) {
      const list = keys == null ? Object.keys(data) : [].concat(keys);
      return Object.fromEntries(list.filter(key => key in data).map(key => [key, structuredClone(data[key])]));
    },
    async set(values) { Object.assign(data, structuredClone(values)); },
    async remove(keys) { for (const key of [].concat(keys)) delete data[key]; }
  };
}

module.exports = { createFakeIndexedDB, createFakeChromeStorage };
