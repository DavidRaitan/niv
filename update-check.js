// "Update available" for copies installed from GitHub with "Load unpacked".
// Chrome never updates those, so once a day Niv reads the version number in
// the manifest on GitHub. When it is newer, the toolbar icon shows a small
// NEW badge and Niv's panel offers the download. Nothing is downloaded or
// changed on its own. Web Store copies update themselves and skip this.
(function (root) {
  "use strict";
  const ALARM = "niv-update-check";
  const STORE_KEY = "nivUpdate";
  const MANIFEST_URL = "https://raw.githubusercontent.com/DavidRaitan/niv/main/manifest.json";

  // "1.10" is newer than "1.9"; missing parts count as 0.
  function isNewer(remote, local) {
    const a = String(remote || "").split(".").map(Number), b = String(local || "").split(".").map(Number);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const x = a[i] || 0, y = b[i] || 0;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
      if (x !== y) return x > y;
    }
    return false;
  }

  async function showBadge(on) {
    if (!chrome.action?.setBadgeText) return;
    await chrome.action.setBadgeText({ text: on ? "NEW" : "" }).catch(() => {});
    if (on) await chrome.action.setBadgeBackgroundColor?.({ color: await badgeColor() })?.catch?.(() => {});
  }

  // Settings → Color (accent.js, Plum by default) colors the NEW badge; Graphite keeps the old blue.
  async function badgeColor() {
    const { nivAccent } = await chrome.storage.local.get("nivAccent").catch(() => ({}));
    const accent = globalThis.NivAccent?.find(nivAccent);
    return accent && accent.id !== globalThis.NivAccent.CLASSIC_ID ? accent.light : "#0a84ff";
  }

  async function check() {
    const local = chrome.runtime.getManifest().version;
    let remote = null;
    try {
      const response = await fetch(MANIFEST_URL, { cache: "no-store" });
      if (response.ok) remote = (await response.json()).version;
    } catch (error) { /* offline: try again tomorrow */ }
    const stored = (await chrome.storage.local.get(STORE_KEY))[STORE_KEY] || {};
    const version = remote || stored.version;
    const update = { version, checkedAt: remote ? Date.now() : stored.checkedAt || 0 };
    await chrome.storage.local.set({ [STORE_KEY]: update });
    await showBadge(isNewer(version, local));
  }

  async function start() {
    let self;
    try { self = await chrome.management.getSelf(); } catch (error) { return; }
    if (self.installType !== "development" || !chrome.alarms) return;
    chrome.alarms.onAlarm.addListener(alarm => {
      if (alarm.name === ALARM) check().catch(() => {});
    });
    chrome.alarms.create(ALARM, { periodInMinutes: 24 * 60 });
    // After a reload (an update just landed) clear the badge right away, and
    // check now if the last check is more than a day old.
    const stored = (await chrome.storage.local.get(STORE_KEY))[STORE_KEY] || {};
    await showBadge(isNewer(stored.version, chrome.runtime.getManifest().version));
    if (Date.now() - (stored.checkedAt || 0) > 24 * 60 * 60 * 1000) check().catch(() => {});
  }

  root.NivUpdate = { isNewer, STORE_KEY, check };
  if (typeof chrome !== "undefined" && chrome.runtime?.getManifest && typeof document === "undefined") start();
})(globalThis);
