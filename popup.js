// Niv's toolbar panel (left-click on the icon). Every control writes the same
// storage keys the player, background and settings page already follow.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  // Backup for the toolbar icon's light/dark switch (offscreen.js does it too).
  chrome.runtime.sendMessage({ type: "NIV_THEME", dark: matchMedia("(prefers-color-scheme: dark)").matches })?.catch?.(() => {});
  const enabled = $("enabled"), autoRead = $("auto-read"), state = $("state"), openReader = $("open-reader");

  const showState = on => { state.textContent = on ? "On: the player shows on pages" : "Off"; };
  chrome.storage.local.get(["ttsEnabled", "ttsAutoRead"]).then(values => {
    enabled.checked = !!values.ttsEnabled;
    autoRead.checked = !!values.ttsAutoRead;
    showState(enabled.checked);
  });
  enabled.onchange = () => { chrome.storage.local.set({ ttsEnabled: enabled.checked }); showState(enabled.checked); };
  autoRead.onchange = () => chrome.storage.local.set({ ttsAutoRead: autoRead.checked });

  $("open-file").onclick = () => chrome.runtime.sendMessage({ type: "NIV_POPUP_OPEN_FILE" }).finally(() => window.close());
  $("open-library").onclick = () => { chrome.tabs.create({ url: chrome.runtime.getURL("library.html") }); window.close(); };
  $("open-highlights").onclick = () => { chrome.tabs.create({ url: chrome.runtime.getURL("highlights.html") }); window.close(); };
  $("settings").onclick = () => { chrome.runtime.openOptionsPage(); window.close(); };

  // On a PDF or a readable file, offer Niv's reader first.
  chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
    if (!tab?.id || !tab.url) return;
    const reply = await chrome.runtime.sendMessage({ type: "NIV_POPUP_READER_KIND", url: tab.url }).catch(() => null);
    if (!reply?.kind) return;
    openReader.textContent = reply.kind === "pdf" ? "Read this PDF in Niv" : "Read this file in Niv";
    openReader.hidden = false;
    openReader.onclick = () => chrome.runtime.sendMessage({ type: "NIV_POPUP_OPEN_READER", tabId: tab.id, url: tab.url })
      .finally(() => window.close());
  });

  // What's new: after an update, one short note for the new version (whats-new.json),
  // shown until dismissed. A fresh install shows nothing.
  (async () => {
    const version = chrome.runtime.getManifest().version;
    const { nivSeenVersion } = await chrome.storage.local.get("nivSeenVersion");
    if (nivSeenVersion === version) return;
    if (!nivSeenVersion) return chrome.storage.local.set({ nivSeenVersion: version });
    const notes = await fetch(chrome.runtime.getURL("whats-new.json")).then(response => response.json()).catch(() => ({}));
    if (!notes[version]) return chrome.storage.local.set({ nivSeenVersion: version });
    $("news-title").textContent = `New in Niv ${version}`;
    $("news-body").textContent = notes[version];
    $("news").hidden = false;
    $("news-close").onclick = () => { $("news").hidden = true; chrome.storage.local.set({ nivSeenVersion: version }); };
  })();

  // A newer Niv on GitHub (found by update-check.js once a day). Opening the
  // panel also checks when the last check is over an hour old, so a new
  // version shows the first time the user opens Niv instead of up to a day later.
  // The Chrome Web Store build has no update-check.js: the Store updates it.
  if (globalThis.NivUpdate) (async () => {
    let stored = (await chrome.storage.local.get(NivUpdate.STORE_KEY))[NivUpdate.STORE_KEY];
    const self = await chrome.management?.getSelf?.().catch(() => null);
    if (self?.installType === "development" && Date.now() - (stored?.checkedAt || 0) > 60 * 60 * 1000) {
      await NivUpdate.check().catch(() => {});
      stored = (await chrome.storage.local.get(NivUpdate.STORE_KEY))[NivUpdate.STORE_KEY];
    }
    return stored;
  })().then(stored => {
    const version = stored?.version;
    if (!NivUpdate.isNewer(version, chrome.runtime.getManifest().version)) return;
    $("update-title").textContent = `Niv ${version} is ready`;
    $("update").hidden = false;
    $("update-download").onclick = () => {
      chrome.tabs.create({ url: chrome.runtime.getURL("update.html") });
      window.close();
    };
  });

  // The GitHub copy, once Niv from the Chrome Web Store is installed next to
  // it: bring the notes over, then remove this copy (niv-handoff.js).
  chrome.runtime.sendMessage({ type: "NIV_HANDOFF_STATUS" }).then(state => {
    if (state?.role !== "github" || !state.storeFound) return;
    const moved = !!state.broughtAt;
    $("handoff-text").textContent = moved ? "Your notes are in the new Niv. This copy can go." : "This copy is paused so pages get one player.";
    $("handoff-action").textContent = moved ? "Remove this copy" : "Bring my notes over";
    $("handoff").hidden = false;
    $("handoff-action").onclick = () => {
      chrome.runtime.sendMessage({ type: moved ? "NIV_HANDOFF_REMOVE_OLD" : "NIV_HANDOFF_OFFER" }).catch(() => {});
      if (!moved) window.close();
    };
  }).catch(() => {});

  chrome.commands?.getAll?.(commands => {
    const copied = commands.find(command => command.name === "read-copied-text")?.shortcut;
    if (copied) $("shortcut-hint").textContent = `Copy any text and press ${copied} to hear it.`;
  });
})();
