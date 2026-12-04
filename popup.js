// Niv's toolbar panel (left-click on the icon). Every control writes the same
// storage keys the player, background and settings page already follow.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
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

  // A newer Niv on GitHub (found by update-check.js once a day).
  chrome.storage.local.get(NivUpdate.STORE_KEY).then(values => {
    const version = values[NivUpdate.STORE_KEY]?.version;
    if (!NivUpdate.isNewer(version, chrome.runtime.getManifest().version)) return;
    $("update-title").textContent = `Niv ${version} is ready`;
    $("update").hidden = false;
    $("update-download").onclick = () => {
      chrome.tabs.create({ url: "https://github.com/DavidRaitan/niv/archive/refs/heads/main.zip" });
      window.close();
    };
  });

  chrome.commands?.getAll?.(commands => {
    const copied = commands.find(command => command.name === "read-copied-text")?.shortcut;
    if (copied) $("shortcut-hint").textContent = `Copy any text and press ${copied} to hear it.`;
  });
})();
