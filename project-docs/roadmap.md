---
name: roadmap
description: Target architecture (core / platform / apps), engineering practice, and the staged path from today's flat extension to a Chrome + Safari/iOS product with Niv Plus. Read before restructuring code, adding build tooling, changing IDs/distribution, or starting sign-in, iOS or paid features.
updated: 2026-12-08
---

## Must know
- Source: an architecture review of main at 91d2755 on 2026-12-07, done because David asked for a "scalable, modern, basically a company" architecture.
- **Before Sign in with Google and the iOS app**, these must land:
  - sync forward compatibility (step 1);
  - fixed extension IDs and the data migration (step 3);
  - the privacy policy;
    - the platform adapter seam (step 5).
- **Updates today:** every push to main ships to everyone at once (update-check.js reads raw main/manifest.json; self-update.js writes GitHub's ZIP into the folder). That means a GitHub account takeover = code in every user's browser. It is retired after the Web Store pipeline exists.
- **Paid features never put books or notes on a server.** The only server data is an account-to-entitlement row.

## Target architecture
- Shells: web app / PWA (the hub), Chrome extension, Apple apps. All use core/. The readers (pdf-viewer, file-viewer, library, highlights) are already plain pages: with the platform adapter seam (step 5) they run at the web domain too. Proposed order change (awaiting David): web app before the Store listing; Google sign-in on the web app first.
- **One repo, three layers.**
  - `core/`: ESM, `@ts-check`, no `chrome.*`. Holds parsing, the Book JSON model, speech-plan (text to utterances with offsets, taken out of tts-player.js), the store, the sync engine with protocol fixtures, scheduling, and the AI client.
  - `platform/{chrome,safari}`: adapters for speech, storage, clipboard, identity and files. Firefox and Edge reuse chrome with a launchWebAuthFlow identity adapter.
  - `apps/`: the chrome extension, the safari extension, ios.
  - esbuild bundles core into IIFE content scripts plus a module service worker.
- **Apple.**
  - The Safari Web Extension reuses the readers.
  - The app shows the reader in a WKWebView running the same core.
  - Native code handles:
    - AVSpeechSynthesizer, driven by the JS speech plan, with range callbacks for highlighting;
    - Now Playing, Live Activity and CarPlay;
    - StoreKit 2;
    - CloudKit, as a target with the same list/read/write/remove interface;
    - Sign in with Apple;
    - PencilKit;
    - App Intents and Spotlight;
    - Foundation Models, for free on-device AI.
  - The canonical store on Apple is SQLite in the App Group, so widgets, Siri and Watch can read it. JS reaches it through the NivStore backend interface.
- **Data and sync.**
  - Every file has an envelope `{app, kind, format}`.
  - Unknown fields and stores are preserved on rewrite.
  - A newer major version is read-only and never overwritten.
  - Equal `updatedAt` is broken by deviceId.
  - Tombstones are kept forever.
  - IndexedDB gets a migration ladder; settings go in one versioned registry; the backup format 2 includes settings, never secrets.
  - Rules live in project-docs/data-model.md; fixtures in tests/fixtures/protocol/.
- **Extension IDs.** Two fixed IDs:
  - "Niv": the Chrome Web Store item.
  - "Niv Dev": the repo build David loads.
  - Each has its own key and OAuth client, and both can be installed side by side.
  - Migration from today's path ID: the last path-ID release writes a format-2 backup (to `.niv/backup/` if a folder is set, plus a download) and sends its records over `chrome.runtime.sendMessage(NEW_ID)`. The new build accepts them only after the user clicks "Bring notes from old Niv", and checks the counts. The old data is removed only after the counts match.
- **Niv Plus.**
  - The existing Worker (worker/niv-ask) verifies the StoreKit 2 JWS or a Paddle subscription (Paddle is merchant of record, so it handles VAT), issues a 24-hour HMAC entitlement, proxies AI behind the budget cap, and keeps daily counters.
  - Free AI runs on-device (Chrome Prompt API, Apple Foundation Models), at $0 per free user.
  - Premium voices are licensed cloud TTS, Plus only.
  - Estimated cost per month (not measured): about $13 fixed, about $15 at 10k users and about $20 at 100k with on-device free AI. If free AI used the cloud, about $105 at 10k and $915 at 100k. Plus AI costs about $1–6 per paying user.

## Engineering practice
- JSDoc with `tsc --checkJs` (no TS rewrite), plus types/records.d.ts.
- package.json scripts: test, test:chrome, lint (ESLint flat config), typecheck, check (all in 1.15.1); build:chrome, build:safari, package still to come (step 3). Dev dependencies only.
- CI (built in 1.15.1, .github/workflows/ci.yml): GitHub Actions runs lint, the typecheck and the unit tests (blocking), and the tests/chrome checks on Chrome for Testing with made-up samples. The Chrome checks stay non-blocking until they are stable.
- Releases:
  - main is the trunk that Niv Dev follows; dev-reload is dev only.
  - A tag `v1.x.y` leads CI to build the zip and upload it through the Web Store API with a staged rollout.
- Errors: an opt-in `/errors` route on the Worker sends only version, platform, module and stack hash, never URLs or text. Plus a local "Copy diagnostics" button.
- Before the Store or OAuth:
  - LICENSE (done in 1.15.1);
  - privacy policy (GitHub Pages);
  - a justification for each permission;
  - 1280×800 screenshots;
  - an accessibility pass;
  - `_locales/` for English, Hebrew and Spanish.

## Known problems (from the review, worst first)
1. Sync dropped stores it did not know. Fixed in 1.15 (unknown stores, records, items and fields kept; newer major read-only).
2. Distribution and updates (see Must know). The folder-path ID blocks OAuth.
3. About 239 KB of content scripts goes into every frame, ad iframes included. Fix: a small bootstrap that loads the player on first use.
4. tts-player.js is one 3,490-line closure. Speech-plan, which iOS needs, is locked inside DOM code.
5. background.js does about 9 jobs; about 25 untyped messages share one if-chain; sender checks are missing on OPEN_NATIVE_PDF, OPEN_PDF_READER and STOP_BACKGROUND_TTS.
6. 72 silent `catch(() => {})` sites and no diagnostics.
7. No IndexedDB migration ladder; about 33 unversioned chrome.storage keys (tts*/niv*).
8. Permissions:
   - activeTab dropped in 1.15.1 (redundant with `<all_urls>`). clipboardWrite is NOT unused: Google Docs selection reading copies inside Docs and restores the clipboard (kept, see architecture.md Tooling);
   - make clipboardRead optional;
   - the declarativeNetRequest Edge User-Agent rule is a Microsoft terms and Store review risk. David's decision (2026-12-07): keep it in every build, with a clean fallback to device voices; justify the permission in the listing.
9. Users' own AI keys sit in chrome.storage.local, which content scripts can read: move them to IndexedDB on the extension origin. reader-notes.js:142 puts synced HTML into innerHTML: sanitize it before Drive or shared notes.
10. Done in 1.15.1: LICENSE (Apache-2.0) and NOTICE (name and icon stay David's trademarks); `_metadata/` untracked and gitignored. David's decision (2026-12-07): open source, money from hosted services.

## Staged plan (each step lands whole on main)
1. Sync forward compatibility, data-model.md and protocol fixtures. Size S. Done in 1.15.
2. Tooling baseline: package.json, @ts-check on core, ESLint, CI, LICENSE, ignore `_metadata`, drop activeTab (clipboardWrite is used, kept). Size S. Done in 1.15.1 (architecture.md, Tooling).
3. Fixed IDs and migration: Store item (private first), prod and dev keys, `npm run package` (Store build without the dev/update scripts), backup format 2, the old-to-new handoff, privacy policy, listing. Size M.
4. Release pipeline: tag → CI → Web Store upload with staged rollout; retire self-update. Size S–M.
5. Core extraction, in small PRs:
   - speech-plan out of tts-player.js;
   - ESM plus esbuild;
   - background.js split into modules;
   - typed message registry;
   - lazy player;
   - AI keys to IndexedDB;
   - sanitize note HTML.
   Size M–L.
6. Google sign-in and the Drive target: identity as an optional permission; drive.appdata plus drive.file only; OAuth verification. Size M.
7. Apple: Safari extension, native shell, App Group store, CloudKit, AVSpeech bridge. Size L.
8. Niv Plus: entitlement Worker, StoreKit/Paddle, AI proxy, on-device free tier, opt-in error reports. Size M.
