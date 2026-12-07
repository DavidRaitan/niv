// Settings: the library folder (niv-library.js): choose, change, allow, stop.
(() => {
  const library = globalThis.NivLibrary;
  const $ = id => document.getElementById(id);
  if (!library || !$("library-choose")) return;
  async function show() {
    const { state, name } = await library.status();
    $("library-name").textContent = state === "none" ? "No folder chosen" : name;
    $("library-hint").textContent = state === "none"
      ? "Choose a folder for your books. Niv lists them, opens them, and keeps your notes, Ask chats and reading places next to them in a hidden .niv folder."
      : state === "ready" ? "Your books and their notes are here." : "Niv needs your OK to open this folder again.";
    $("library-choose").textContent = state === "none" ? "Choose folder" : "Change folder";
    $("library-choose").disabled = !globalThis.showDirectoryPicker;
    $("library-allow-row").hidden = state !== "needs-permission";
    $("library-open-row").hidden = state === "none";
    $("library-forget-row").hidden = state === "none";
  }
  $("library-choose").addEventListener("click", async () => {
    try { await library.chooseFolder(); } catch (error) { if (error?.name !== "AbortError") $("library-hint").textContent = error?.message || "Could not open that folder."; }
    show();
  });
  $("library-allow").addEventListener("click", async () => { await library.allow().catch(() => {}); show(); });
  $("library-open").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("library.html") }));
  $("library-forget").addEventListener("click", async () => { await library.forgetFolder(); show(); });
  show();
})();
