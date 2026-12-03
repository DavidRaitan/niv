---
name: decisions
description: Distribution and workflow decisions for Niv, with dates and reasons. Read before publishing or changing how Niv is shared.
updated: 2026-12-03
---

## Must know
- 2026-12-03: Niv is shared for free from GitHub (public repo DavidRaitan/niv) and installed with "Load unpacked". David passed on the Chrome Web Store because it charges a one-time $5 developer fee.
- 2026-12-03: The repo is public because David asked for it ("make it public").
- 2026-12-03: The big fixes are done by parallel agents, one git worktree and branch each, and merged into main after real-Chrome testing. David asked for "a bunch of agents to fix fast and good".

## Good to know
- If the Web Store is wanted later, first add a privacy policy (Niv reads page text and the clipboard), explain the broad permissions (`<all_urls>`, webRequest, clipboardRead), add a 1280×800 screenshot, and remove mime_types_handler.
