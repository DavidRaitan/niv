---
name: decisions
description: Distribution and workflow decisions for Niv, with dates and reasons. Read before publishing or changing how Niv is shared.
updated: 2026-12-04
---

## Must know
- Notes UI (David, 2026-12-04, round 3): no "Saved" / status text anywhere, saving is silent. Dictation shows the words still being heard as soft grey text inside the note at the caret, not in a status line. Dictation languages = Niv's three: English, Hebrew, Spanish (EN → עב → ES). Format tools slide out sideways from "Aa" (same row), not down. One style button cycles Body → Title → Heading → Subheading. Quote: select text, tap quote, it becomes a quote; tap again to undo. Sidebar width is free: drag its left edge (double-click toggles wide); the ↔ button is gone. Writing area is borderless and fills the pane; mic, language, word count and Export float over it at the bottom.
- Reader search and teaser icons (David, 2026-12-04): a magnifying glass in the reader toolbar (Apple Preview puts search top right) opens find-in-document (⌘F too). When the sidebar is closed, a small floating glass column at the bottom right teases Search, Notes, Ask, Audiobook; each opens it.
- Ask for other people (David, 2026-12-04): he wants his few users to use Ask without their own key, using an access code and his Cloudflare. Plan: a small Cloudflare Worker (worker/niv-ask) with the AI binding + access codes as a secret; the token never ships in the extension. Workers AI free tier is 10,000 Neurons per day per ACCOUNT (shared by all his projects on that account), so a separate free Cloudflare account for Niv is recommended. David deploys it himself (wrangler login). David picked the access code (2026-12-04); it lives only in the Worker secret NIV_CODES, never in the public repo.
- Ask web search (David, 2026-12-04): no checkbox; Niv decides when to search, the user should not have to.
- 2026-12-04 (David): Settings open as a normal tab (`options_ui.open_in_tab: true`), styled like the toolbar panel (grouped Apple-style cards). He disliked the small box inside chrome://extensions.
- Toolbar icon (David, 2026-12-04): LEFT-click opens Niv's panel (popup.html: on/off switch, "Read this PDF/file in Niv" when relevant, Open a file, auto-read switch, settings). This replaced the one-click on/off toggle; he chose it knowing on/off is now two clicks. Chrome's right-click menu is native and cannot be styled.
- Icon badge (David, 2026-12-04): no "ON" badge (built, then removed at his request). The only badge is "READ", shown on a tab that holds a PDF or a file Niv can open in its reader, so he knows to click. No other badges.
- Audiobook voices (David, 2026-12-04): chose "Edge voices anyway" over Azure with his own key, knowing it is unofficial (Niv sends an Edge User-Agent to speech.platform.bing.com via a DNR rule plus a reverse-engineered Sec-MS-GEC v2 token), may break any time and the text goes to Microsoft. The Audiobook tab says this in its note. Fallback if blocked: Azure Speech or Google Cloud TTS with his own key.
- Reader sidebar (David, 2026-12-04): opening it slides the page left and keeps its width (page shrinks only on small windows).
- Ask context (David, 2026-12-04): whole document when it fits (~22k chars); otherwise priority = where the reader is now, then earlier pages (nearest first, weighted 2:1 over later), then later, plus the opening. A selection goes first but never alone.
- 2026-12-03: Niv is shared for free from GitHub (public repo DavidRaitan/niv) and installed with "Load unpacked". David passed on the Chrome Web Store because it charges a one-time $5 developer fee.
- 2026-12-03: The repo is public because David asked for it ("make it public").
- 2026-12-03: The big fixes are done by parallel agents, one git worktree and branch each, and merged into main after real-Chrome testing. David asked for "a bunch of agents to fix fast and good".

- 2026-12-03: An unpacked Niv reloads itself when its files change (`dev-reload.js`: checks every 30 s with chrome.alarms, only when chrome.management.getSelf says installType "development"). Why: David wants Claude to keep improving and testing Niv in his real Chrome without asking him to click reload each time, and Claude cannot click on chrome://extensions (claude-in-chrome blocks chrome:// pages; computer-use gives Chrome read-only access).
- 2026-12-03: David's standing OK: Claude may test in his Main Chrome and keep iterating ("keep perpetual improvement until we get everything we wanted").
- 2026-12-03: David's standing rule: build whatever is clearly valuable without asking each time ("If you think it's valuable, build it"), then tell him when it's finished. Keep the UX simple: never make the floating player bulkier or the toolbar icon's click more confusing; optional features are off by default and live in the icon's right-click menu or the Options page.

## Good to know
- If the Web Store is wanted later, first add a privacy policy (Niv reads page text and the clipboard), explain the broad permissions (`<all_urls>`, webRequest, clipboardRead), add a 1280×800 screenshot, and remove mime_types_handler.
