// Niv's update page, opened from the "Update" button in Niv's panel. The
// first time, the user picks their Niv folder (Chrome asks for permission to
// edit it); Niv remembers the folder, so later updates are one click.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const action = $("action"), message = $("message"), progress = $("progress"), bar = $("bar"), zip = $("zip");
  const local = chrome.runtime.getManifest().version;

  // The chosen folder is kept in IndexedDB (the only place a folder handle can be stored).
  const db = () => new Promise((resolve, reject) => {
    const request = indexedDB.open("niv-update", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("folder");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const saved = async (value) => {
    const base = await db();
    return new Promise((resolve, reject) => {
      const store = base.transaction("folder", value === undefined ? "readonly" : "readwrite").objectStore("folder");
      const request = value === undefined ? store.get("niv") : value === null ? store.delete("niv") : store.put(value, "niv");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  };

  const REASONS = {
    git: "This copy of Niv was installed with git. Run git pull in its folder instead; Niv reloads itself.",
    "not-niv": "That folder doesn't have Niv in it. Choose the folder you installed Niv from (usually niv‑main).",
    "other-copy": "That's a different copy of Niv. Choose the folder Niv runs from: chrome://extensions shows it on Niv's card.",
    busy: "GitHub is busy right now. Nothing was changed. Try again in a few minutes.",
    offline: "Couldn't reach GitHub. Nothing was changed. Check your connection and try again.",
    corrupt: "A download came through damaged, so nothing was changed. Try again.",
    denied: "Niv needs permission to edit its folder to update itself."
  };

  function say(text, { error = false } = {}) {
    message.textContent = text;
    message.classList.toggle("error", error);
  }
  function button(label, onClick) {
    action.textContent = label;
    action.hidden = !label;
    action.disabled = false;
    action.onclick = onClick;
  }

  async function showVersions() {
    const remote = (await chrome.storage.local.get(NivUpdate.STORE_KEY))[NivUpdate.STORE_KEY]?.version;
    $("versions").textContent = NivUpdate.isNewer(remote, local) ? `Niv ${remote} is ready. You have ${local}.` : `You have Niv ${local}.`;
  }

  async function run(folder) {
    action.disabled = true;
    zip.hidden = true;
    try {
      const running = await (await fetch(chrome.runtime.getURL("manifest.json"))).text();
      const check = await NivSelfUpdate.checkFolder(folder, running);
      if (!check.ok) {
        if (check.reason !== "git") await saved(null);
        throw new Error(check.reason);
      }
      await saved(folder);
      progress.hidden = false;
      say("Downloading…");
      // dev-reload.js waits while files are being written, so Niv doesn't restart halfway.
      await chrome.storage.local.set({ nivUpdating: Date.now() });
      const result = await NivSelfUpdate.update(folder, {
        onProgress: share => {
          bar.style.width = `${Math.round(share * 100)}%`;
          if (share >= 0.4) say("Installing…");
        }
      });
      if (!result.changed.length) {
        await chrome.storage.local.remove("nivUpdating");
        progress.hidden = true;
        say("Niv is already up to date.");
        button("", null);
        return;
      }
      const version = result.version || local;
      say(`Updated to Niv ${version}. Niv restarts now; refresh open pages to use it.`);
      button("", null);
      await chrome.storage.local.remove("nivUpdating");
      setTimeout(() => chrome.runtime.reload(), 1800);
    } catch (error) {
      await chrome.storage.local.remove("nivUpdating").catch(() => {});
      progress.hidden = true;
      bar.style.width = "0";
      say(REASONS[error?.message] || REASONS[error?.name === "NotAllowedError" ? "denied" : "offline"], { error: true });
      zip.hidden = false;
      await ready();
    }
  }

  async function chooseFolder() {
    try {
      const folder = await showDirectoryPicker({ id: "niv-folder", mode: "readwrite", startIn: "documents" });
      await run(folder);
    } catch (error) {
      if (error?.name !== "AbortError") say(REASONS.denied, { error: true });
    }
  }

  async function ready() {
    const folder = await saved().catch(() => null);
    if (!folder) {
      if (!message.textContent) say("Choose the folder you installed Niv from (usually niv‑main). Niv asks only this once.");
      button("Choose Niv Folder…", chooseFolder);
      return;
    }
    // Permission kept from last time ("Allow on every visit"): no second click.
    if ((await folder.queryPermission({ mode: "readwrite" }).catch(() => "prompt")) === "granted" && !message.textContent) {
      return run(folder);
    }
    button("Update Now", async () => {
      // Chrome may ask again to let Niv edit the folder; it needs this click.
      const permission = await folder.requestPermission({ mode: "readwrite" }).catch(() => "denied");
      if (permission !== "granted") return say(REASONS.denied, { error: true });
      await run(folder);
    });
  }

  if (typeof showDirectoryPicker !== "function") {
    say("This browser can't update Niv for you. Download the ZIP and put its files in your Niv folder.");
    zip.hidden = false;
  } else {
    ready();
  }
  showVersions();
})();
