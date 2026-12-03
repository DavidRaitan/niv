// Reads the clipboard for the "Read copied text" shortcut (Cmd/Ctrl+Shift+Y).
// It runs with no page content script, so it also works for text copied from
// Chrome's own Gemini panel or while a chrome:// page is the active tab.

// An offscreen document can never be focused, and navigator.clipboard.readText()
// rejects in an unfocused document. Pasting into a textarea with
// document.execCommand("paste") does not need focus in an extension page that
// has the "clipboardRead" permission, so it is tried first.
function readClipboardWithPasteCommand() {
  const box = document.createElement("textarea");
  document.body.appendChild(box);
  box.focus();
  try {
    return document.execCommand("paste") ? box.value : "";
  } finally {
    box.remove();
  }
}

async function readClipboardText() {
  let pasteError = null;
  try {
    const text = readClipboardWithPasteCommand();
    if (text) return text;
  } catch (error) {
    pasteError = error;
  }
  try {
    return (await navigator.clipboard.readText()) || "";
  } catch (error) {
    // An empty or image-only clipboard also lands here: nothing to read.
    if (pasteError) throw pasteError;
    return "";
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "READ_NIV_CLIPBOARD" || message.target !== "offscreen") return;
  readClipboardText()
    .then(text => sendResponse({ text: text || "" }))
    .catch(error => sendResponse({ text: "", error: String(error) }));
  return true;
});
