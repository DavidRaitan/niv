// Library sync in Niv's readers (v1.14). Once a document is in:
//  - its notes, Ask chat and reading spot are merged with the library
//    folder's copy (niv-sync.js through niv-library.js), then every change is
//    written back after a short pause, and at once when the page is hidden
//    or closed;
//  - "Keep in my library" copies the open file into the folder, streamed
//    (a picked file, a web address or a file:// file; never read whole);
//  - when Chrome wants the user's OK again, one small "Allow Niv to open your
//    library folder" button asks (requestPermission needs a click).
// With no folder chosen, the buttons stay hidden and nothing is synced.
(() => {
  const library = globalThis.NivLibrary;
  const store = globalThis.NivStore;
  const actions = document.querySelector(".pdf-actions");
  if (!library || !store || !actions) return;

  const button = (id, text, title) => {
    const element = document.createElement("button");
    element.type = "button";
    element.id = id;
    element.textContent = text;
    element.title = title;
    element.hidden = true;
    actions.insertBefore(element, actions.querySelector(".sidebar-toggle"));
    return element;
  };
  const keepButton = button("keep-in-library", "Keep in my library", "Copy this file into your library folder");
  const allowButton = button("allow-library-sync", "Allow Niv to open your library folder",
    "Chrome asks again after a restart. Your notes are safe meanwhile.");

  let meta = null;
  let stopWatching = null;
  let kept = false;
  const source = () => globalThis.NivReaderSource || {};

  function currentMeta() {
    const fp = document.documentElement.dataset.nivContentFp;
    if (!fp) return null;
    const root = document.getElementById("niv-pdf-document");
    const docId = store.docIdFor(location, document.title);
    const from = source();
    return {
      docId, fp, title: store.titleFromDocId(docId), file: from.name || "", path: from.lib || "",
      size: Number(root?.dataset.nivDocumentSize) || from.size || null,
      url: root?.dataset.nivDocumentUrl || from.url || "", openedAt: Date.now()
    };
  }

  async function refresh() {
    const { state } = await library.status().catch(() => ({ state: "none" }));
    keepButton.hidden = state === "none" || !meta || !!source().lib || kept;
    allowButton.hidden = state !== "needs-permission";
    return state;
  }
  library.onState(() => { refresh(); });

  async function syncNow() {
    if (!meta) return;
    const out = await library.syncDoc(meta).catch(() => null);
    if (out?.local?.length) {
      document.dispatchEvent(new CustomEvent("niv:library-merged", { detail: { docId: meta.docId, stores: out.local } }));
    }
  }

  document.addEventListener("niv:document-ready", async () => {
    if (document.documentElement.dataset.nivDocumentState !== "ready") return;
    const next = currentMeta();
    if (!next || (meta && next.docId === meta.docId && next.fp === meta.fp)) return;
    stopWatching?.();
    stopWatching = null;
    meta = next;
    kept = false;
    keepButton.textContent = "Keep in my library";
    keepButton.disabled = false;
    if (await refresh() === "none") return;
    await syncNow();
    stopWatching = library.watch(meta);
  });

  // Hidden or closing: whatever is waiting goes out now.
  const flush = () => { library.flush().catch(() => {}); };
  addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });

  allowButton.addEventListener("click", async () => {
    const { state } = await library.allow().catch(() => ({ state: "needs-permission" }));
    if (state !== "ready") return;
    await refresh();
    await syncNow();
    if (meta && !stopWatching) stopWatching = library.watch(meta);
  });

  // A file:// file is read by Chrome as a Blob (kept on disk when large),
  // so it can be streamed into the folder.
  function localBlob(url) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("GET", url);
      request.responseType = "blob";
      request.onload = () => (request.response ? resolve(request.response) : reject(new Error("Could not read the file.")));
      request.onerror = () => reject(new Error("Could not read the file."));
      request.send();
    });
  }

  keepButton.addEventListener("click", async () => {
    const from = source();
    keepButton.disabled = true;
    keepButton.textContent = "Keeping…";
    try {
      if (library.state === "needs-permission" && (await library.allow()).state !== "ready") {
        throw Object.assign(new Error("Niv needs your OK to open the library folder."), { code: "permission" });
      }
      const job = { name: from.name || store.titleFromDocId(meta?.docId || "") || "Untitled", size: from.size ?? meta?.size ?? undefined };
      if (from.file) job.file = from.file;
      else if (/^https?:/i.test(from.url || "")) job.url = from.url;
      else if (/^file:/i.test(from.url || "")) job.file = await localBlob(from.url);
      else throw new Error("There is no file to keep.");
      const out = await library.keep(job);
      kept = true;
      keepButton.textContent = out.already ? "Already in your library" : "Kept in your library";
      keepButton.title = out.path;
      if (meta) {
        meta.path = out.path;
        await store.recordOpen({ id: meta.docId, lib: out.path }).catch(() => {});
      }
    } catch (error) {
      console.error("Niv could not keep this file:", error);
      keepButton.textContent = error?.code === "permission" ? "Allow the folder first" : "Could not keep it. Try again";
      keepButton.disabled = false;
      refresh();
    }
  });
})();
