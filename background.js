// Clicking the toolbar icon flips the shared on/off state. Content scripts in
// every tab watch chrome.storage and show/hide themselves, so the state stays
// consistent across tabs and persists across page loads and refreshes.
chrome.action.onClicked.addListener(async () => {
  const { ttsEnabled = false } = await chrome.storage.local.get("ttsEnabled");
  await chrome.storage.local.set({ ttsEnabled: !ttsEnabled });
});
