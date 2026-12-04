---
name: decisions
description: Distribution and workflow decisions for Niv, with dates and reasons. Read before publishing or changing how Niv is shared.
updated: 2026-12-03
---

## Must know
- 2026-12-04 (David): Settings open as a normal tab (`options_ui.open_in_tab: true`), styled like the toolbar panel (grouped Apple-style cards). He disliked the small box inside chrome://extensions.
- Toolbar icon (David, 2026-12-04): LEFT-click opens Niv's panel (popup.html: on/off switch, "Read this PDF/file in Niv" when relevant, Open a file, auto-read switch, settings). This replaced the one-click on/off toggle; he chose it knowing on/off is now two clicks. Chrome's right-click menu is native and cannot be styled.
- No badge on the toolbar icon (David, 2026-12-04): the "ON" badge was built and removed at his request. Don't add icon badges.
- 2026-12-03: Niv is shared for free from GitHub (public repo DavidRaitan/niv) and installed with "Load unpacked". David passed on the Chrome Web Store because it charges a one-time $5 developer fee.
- 2026-12-03: The repo is public because David asked for it ("make it public").
- 2026-12-03: The big fixes are done by parallel agents, one git worktree and branch each, and merged into main after real-Chrome testing. David asked for "a bunch of agents to fix fast and good".

- 2026-12-03: An unpacked Niv reloads itself when its files change (`dev-reload.js`: checks every 30 s with chrome.alarms, only when chrome.management.getSelf says installType "development"). Why: David wants Claude to keep improving and testing Niv in his real Chrome without asking him to click reload each time, and Claude cannot click on chrome://extensions (claude-in-chrome blocks chrome:// pages; computer-use gives Chrome read-only access).
- 2026-12-03: David's standing OK: Claude may test in his Main Chrome and keep iterating ("keep perpetual improvement until we get everything we wanted").
- 2026-12-03: David's standing rule: build whatever is clearly valuable without asking each time ("If you think it's valuable, build it"), then tell him when it's finished. Keep the UX simple: never make the floating player bulkier or the toolbar icon's click more confusing; optional features are off by default and live in the icon's right-click menu or the Options page.

## Good to know
- If the Web Store is wanted later, first add a privacy policy (Niv reads page text and the clipboard), explain the broad permissions (`<all_urls>`, webRequest, clipboardRead), add a 1280×800 screenshot, and remove mime_types_handler.
