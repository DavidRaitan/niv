// Moving from the GitHub copy of Niv to the Chrome Web Store copy.
// People who installed Niv from the GitHub folder keep that copy (it updates
// itself from GitHub). When they also install Niv from the Store:
//   1. The GitHub copy finds it (it asks the Store copy's fixed ID at start,
//      every few minutes, and when its panel opens), turns its own player and
//      menus off once, so the page doesn't get two players, and tells the Store
//      copy how many notes it has.
//   2. The Store copy opens its "Bring your notes" page once. Nothing moves
//      until the user clicks "Bring them over" there.
//   3. The Store copy asks the GitHub copy for its notes backup and its
//      settings (never AI keys or access codes), merges them (newer wins, never
//      deletes), checks the counts, and tells the GitHub copy it is done.
//   4. The GitHub copy's panel then offers "Remove this old copy".
// Every message is checked: the GitHub copy answers only the Store ID; the
// Store copy only imports from the copy that offered, after the user's click,
// and drops deletions and unknown settings.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivHandoff = api;
})(globalThis, function () {
  "use strict";

  // The Chrome Web Store item ID (David's developer dashboard, 2026-12-08).
  const STORE_ID = "jkcnakenhhdmdmkjmpgccdooflpdkmdo";
  const STATE_KEY = "nivHandoff";
  const MSG = {
    HELLO: "niv-handoff-hello",    // GitHub -> Store: are you there?
    OFFER: "niv-handoff-offer",    // GitHub -> Store: I have notes for you
    EXPORT: "niv-handoff-export",  // Store -> GitHub: send them (after the click)
    DONE: "niv-handoff-done"       // Store -> GitHub: brought over, with counts
  };
  const STORES = ["docs", "notes", "chats", "positions", "highlights"];
  // Settings that move with the notes. AI keys, access codes, update state,
  // the device id and old pre-1.13 data never move.
  const SETTINGS = [
    "ttsEnabled", "ttsAutoRead", "ttsSpeed", "ttsVoice", "ttsVoiceMode", "ttsPreferredVoices", "ttsPos",
    "nivAccent", "nivHoverStrength", "nivToolbarIcon", "nivDictationLang", "nivPdfAutoOpen",
    "nivReaderTextSize", "nivReaderSpread", "nivNotesWidth", "nivNotesWide", "nivNotesBar",
    "nivIgnore", "nivReviewPerDay", "nivChapterPrompt", "nivAskProvider", "nivOpenRouterModel"
  ];
  const CHECK_MINUTES = 5;
  const ALARM = "niv-handoff";

  function role(runtimeId, installType, storeId = STORE_ID) {
    if (!storeId) return "none";
    if (runtimeId === storeId) return "store";
    return installType === "development" ? "github" : "none";
  }

  function pickSettings(all) {
    const out = {};
    for (const key of SETTINGS) if (all && Object.prototype.hasOwnProperty.call(all, key) && all[key] !== undefined) out[key] = all[key];
    return out;
  }

  const live = record => record && typeof record === "object" && typeof record.id === "string" && record.id && !record.deleted;

  function countBackup(backup) {
    const counts = {};
    for (const store of STORES) counts[store] = (Array.isArray(backup?.stores?.[store]) ? backup.stores[store] : []).filter(live).length;
    return counts;
  }

  // What the Store copy accepts from the GitHub copy: a Niv backup without
  // deletions, and only the known settings. Throws on anything else.
  function cleanImport(payload) {
    const backup = payload?.backup;
    if (!backup || backup.app !== "niv" || backup.kind !== "backup" || typeof backup.stores !== "object" || !backup.stores) {
      throw new Error("The old Niv did not send a Niv backup.");
    }
    const stores = {};
    for (const store of STORES) stores[store] = (Array.isArray(backup.stores[store]) ? backup.stores[store] : []).filter(live);
    return {
      backup: { app: "niv", kind: "backup", format: backup.format, exportedAt: backup.exportedAt, stores },
      settings: pickSettings(payload.settings),
      counts: countBackup({ stores })
    };
  }

  // Wires the background (service worker). deps: { store: NivStore, menus: { off() } }
  function install(chrome, deps = {}, storeId = STORE_ID) {
    const self = () => chrome.management?.getSelf?.().catch(() => null) ?? Promise.resolve(null);
    const getState = async () => (await chrome.storage.local.get(STATE_KEY))[STATE_KEY] || {};
    const setState = async patch => {
      const next = { ...(await getState()), ...patch };
      await chrome.storage.local.set({ [STATE_KEY]: next });
      return next;
    };
    const ask = (id, message) => chrome.runtime.sendMessage(id, message).catch(() => null);
    let myRole = null;
    const whoAmI = async () => myRole || (myRole = role(chrome.runtime.id, (await self())?.installType, storeId));

    // ---- The GitHub copy ----
    // ask: the user pressed "Bring my notes over" (the Store copy shows its page again).
    async function offerNotes(ask = false) {
      const backup = await deps.store.backup();
      return chrome.runtime.sendMessage(storeId, { type: MSG.OFFER, counts: countBackup(backup), ...(ask && { ask: true }) }).catch(() => null);
    }

    // One check at a time: start, the alarm and the panel can ask together,
    // and two checks must not both step aside.
    let checking = null;
    const checkStoreCopy = () => checking || (checking = findStoreCopy().finally(() => { checking = null; }));
    async function findStoreCopy() {
      if (await whoAmI() !== "github") return null;
      const answer = await ask(storeId, { type: MSG.HELLO });
      const found = !!(answer && answer.app === "niv" && answer.store);
      let state = await getState();
      if (found && !state.pausedAt) {
        // Once: step aside so pages get one player. The user can turn this
        // copy back on from its panel (developers keep both).
        await chrome.storage.local.set({ ttsEnabled: false, ttsAutoRead: false });
        await deps.menus?.off?.();
        state = await setState({ storeFound: true, storeVersion: answer.version || "", pausedAt: Date.now() });
        await offerNotes();
      } else if (found !== !!state.storeFound) {
        state = await setState({ storeFound: found, storeVersion: answer?.version || "" });
      }
      return state;
    }

    // ---- The Store copy ----
    async function bringNotes() {
      const state = await getState();
      if (!state.oldId) throw new Error("No old Niv offered its notes.");
      const payload = await ask(state.oldId, { type: MSG.EXPORT });
      if (!payload) throw new Error("The old Niv did not answer. Is it still turned on in chrome://extensions?");
      const { backup, settings, counts } = cleanImport(payload);
      await deps.store.restore(backup);
      const mine = await deps.store.backup();
      const have = countBackup(mine);
      const short = STORES.filter(store => have[store] < counts[store]);
      if (short.length) throw new Error(`Some ${short.join(", ")} did not come over. Nothing was removed from the old Niv.`);
      if (Object.keys(settings).length) await chrome.storage.local.set(settings);
      await ask(state.oldId, { type: MSG.DONE, counts });
      await setState({ broughtAt: Date.now(), counts });
      return counts;
    }

    chrome.runtime.onMessageExternal?.addListener((message, sender, reply) => {
      if (!message || typeof message.type !== "string" || !message.type.startsWith("niv-handoff-")) return false;
      (async () => {
        const me = await whoAmI();
        if (me === "store" && message.type === MSG.HELLO) {
          return { app: "niv", store: true, version: chrome.runtime.getManifest().version };
        }
        if (me === "store" && message.type === MSG.OFFER) {
          const state = await getState();
          await setState({ oldId: sender.id, offeredCounts: message.counts || {}, offeredAt: Date.now() });
          if (!state.broughtAt && (message.ask || !state.pageShownAt)) {
            await setState({ pageShownAt: Date.now() });
            chrome.tabs?.create({ url: chrome.runtime.getURL("handoff.html") });
          }
          return { ok: true };
        }
        if (me === "github" && sender.id === storeId && message.type === MSG.EXPORT) {
          return { backup: await deps.store.backup(), settings: pickSettings(await chrome.storage.local.get(null)) };
        }
        if (me === "github" && sender.id === storeId && message.type === MSG.DONE) {
          await setState({ broughtAt: Date.now(), counts: message.counts || {} });
          return { ok: true };
        }
        return null;
      })().then(reply, () => reply(null));
      return true;
    });

    // Messages from this copy's own pages (the panel and handoff.html).
    chrome.runtime.onMessage.addListener((message, sender, reply) => {
      if (sender.id !== chrome.runtime.id || !message || typeof message.type !== "string") return false;
      const run = {
        NIV_HANDOFF_STATUS: async () => ({ role: await whoAmI(), ...(await whoAmI() === "github" ? await checkStoreCopy() : await getState()) }),
        NIV_HANDOFF_OFFER: async () => { await offerNotes(true); return getState(); },
        NIV_HANDOFF_BRING: async () => ({ counts: await bringNotes() }),
        NIV_HANDOFF_REMOVE_OLD: async () => { await chrome.management.uninstallSelf({ showConfirmDialog: true }); return { ok: true }; }
      }[message.type];
      if (!run) return false;
      run().then(reply, error => reply({ error: String(error?.message || error) }));
      return true;
    });

    chrome.alarms?.onAlarm.addListener(alarm => { if (alarm.name === ALARM) checkStoreCopy().catch(() => {}); });
    (async () => {
      if (await whoAmI() !== "github") return;
      chrome.alarms?.create(ALARM, { periodInMinutes: CHECK_MINUTES });
      await checkStoreCopy();
    })().catch(() => {});

    return { checkStoreCopy, bringNotes, whoAmI, getState };
  }

  return { STORE_ID, STATE_KEY, MSG, STORES, SETTINGS, ALARM, role, pickSettings, countBackup, cleanImport, install };
});
