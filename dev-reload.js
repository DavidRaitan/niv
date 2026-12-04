// Auto-reload for copies installed with "Load unpacked" (how Niv is shared).
// Chrome keeps running the code it loaded until someone clicks reload in
// chrome://extensions. Every 30 seconds this checks Niv's own files on disk
// and reloads Niv when they changed (after a `git pull` or an edit), so
// updates take effect without that click. Open pages need a refresh to get
// the new page scripts. Web Store installs never run this.
(function () {
  const ALARM = "niv-dev-reload";
  const STORE_KEY = "nivDevFingerprint";

  function watchedFiles() {
    const manifest = chrome.runtime.getManifest();
    const files = new Set(["manifest.json", "background.js", "offscreen.js", "dev-reload.js"]);
    for (const script of manifest.content_scripts || []) {
      for (const file of script.js || []) files.add(file);
    }
    return [...files];
  }

  // A short text hash is enough to notice a change; it is never compared
  // across machines.
  function hash(text) {
    let value = 0;
    for (let index = 0; index < text.length; index++) {
      value = (value * 31 + text.charCodeAt(index)) | 0;
    }
    return `${text.length}:${value}`;
  }

  async function fingerprint() {
    const parts = await Promise.all(watchedFiles().map(async file => {
      try {
        const response = await fetch(chrome.runtime.getURL(file), { cache: "no-store" });
        return `${file}=${hash(await response.text())}`;
      } catch (error) {
        return `${file}=missing`;
      }
    }));
    return parts.join("|");
  }

  async function check() {
    // update.html is writing new files: wait until it finishes (it reloads Niv itself).
    const { nivUpdating } = await chrome.storage.local.get("nivUpdating");
    if (nivUpdating && Date.now() - nivUpdating < 2 * 60 * 1000) return;
    const current = await fingerprint();
    const stored = (await chrome.storage.local.get(STORE_KEY))[STORE_KEY];
    if (stored === current) return;
    await chrome.storage.local.set({ [STORE_KEY]: current });
    // The first check after install or reload only records the files.
    if (stored) chrome.runtime.reload();
  }

  async function start() {
    let self;
    try { self = await chrome.management.getSelf(); } catch (error) { return; }
    if (self.installType !== "development" || !chrome.alarms) return;
    chrome.alarms.onAlarm.addListener(alarm => {
      if (alarm.name === ALARM) check().catch(() => {});
    });
    chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
    check().catch(() => {});
  }

  start();
})();
