chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "READ_NIV_CLIPBOARD" || message.target !== "offscreen") return;
  navigator.clipboard.readText()
    .then(text => sendResponse({ text: text || "" }))
    .catch(error => sendResponse({ text: "", error: String(error) }));
  return true;
});
