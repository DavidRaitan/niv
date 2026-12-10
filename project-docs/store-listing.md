---
name: store-listing
description: Paste-ready Chrome Web Store fields for Niv (listing, privacy tab, permission reasons, distribution). Read before filling or changing the Store listing.
updated: 2026-12-10
---

## Must know
- "Proceed with caution: not trusted by Enhanced Safe Browsing" (seen 2026-12-10 after 1.16.1 was published): Google shows it only to Enhanced Safe Browsing users for new developers; it clears by itself after a few months in good standing. No code or listing change removes it; keep the account clean (no policy strikes, honest permissions).
- Chrome blocks every extension, Claude in Chrome included, on chrome.google.com/webstore, so David pastes these himself. Keep this file the single source of the listing text.
- Package: `npm run package` → dist/niv-<version>.zip. Screenshots: project-docs/store/ (1280×800), remade by `sh project-docs/store/src/make-shots.sh`: real Niv in headless Chrome (shot.mjs --hover/--click/--cursor, open.mjs), framed with a headline by store/src/frame.html; made-up text only, default Graphite color.
- Privacy policy URL: https://github.com/DavidRaitan/niv/blob/main/PRIVACY.md
- Account (David, 2026-12-08): non-trader, publisher name "Niv", visibility Public.

## Store listing tab
- **Description:**

  Niv reads any page aloud, sentence by sentence, and highlights each sentence as it speaks.

  • Listen to articles, Google Docs, PDFs, EPUB and Word files, and AI answers (ChatGPT, Claude, Gemini), even while they are still being written.
  • A small player stays at the side of every page: play, pause, speed, and click any word to jump there.
  • Natural voices, or your device's own voices.
  • A calm book reader for PDFs and files, with contents, footnotes, text size, and light and dark modes.
  • Highlights and notes on what you read, with a "why does this matter to you?" note, a Highlights page by book, month or language, and gentle reminders that bring your best highlights back.
  • Your library: pick a folder on your computer (or inside Google Drive, iCloud Drive or Dropbox) and your notes sync through it.

  No account, no ads, no tracking. Your notes stay on your computer. Niv is open source: https://github.com/DavidRaitan/niv
- **Category:** Accessibility (if not offered: Productivity → Tools).
- **Language:** English.
- **Store icon:** icons/icon128.png.
- **Screenshots, in this order (David, 2026-12-10):** 1-listen.png (reading, sentence highlighted, player shows pause), 2-start-anywhere.png (cursor at the ▶ beside a line, small player at the side, page untouched), 3-reader.png (book reader), 4-dark.png (dark page while reading). Goal: show Niv never takes over the page. Grey (Graphite), not Plum.
- **Homepage / support URL:** https://github.com/DavidRaitan/niv (support: https://github.com/DavidRaitan/niv/issues).

## Privacy practices tab
- **Single purpose:** Niv reads text aloud: web pages, documents, files and AI answers, with the spoken sentence highlighted, plus notes and highlights on what you read.
- **Permission reasons:**
  - clipboardRead: Reads the text the user copied when they press Niv's "Read copied text" shortcut.
  - clipboardWrite: Google Docs draws text on a canvas; to read the user's selection in Docs, Niv copies it and then restores the clipboard.
  - contextMenus: Adds "Read aloud" when the user right-clicks selected text or a link to a file.
  - offscreen: Reads the clipboard for the shortcut, and follows Chrome's light or dark mode for the toolbar icon.
  - storage: Saves settings, notes and highlights on the user's computer.
  - unlimitedStorage: Notes, highlights and the books the user chooses to keep can grow past the default quota.
  - tts: Speaks with the device's own voices.
  - webRequest: Notices when a page is a PDF or document so Niv can offer to open it in its reader.
  - declarativeNetRequestWithHostAccess: Connects to Microsoft's natural voices, which accept requests only with a Microsoft Edge user agent.
  - Host permission (all sites): Niv's player reads any page the user chooses to hear and highlights the sentence being spoken; it also opens PDFs and files from any site in its reader.
- **Remote code:** No, I am not using remote code.
- **Data usage:** check "Website content" only (the text being read is sent to Microsoft's speech service for natural voices, and to the AI service the user picks when they use Ask). Tick all three certifications (not sold, not used for unrelated purposes, not for credit).
- **Privacy policy URL:** as above.

## Distribution tab
- Payments: Free of charge. Visibility: Public. Regions: all.
