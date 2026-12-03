---
name: plan
description: Current status of Niv, open bugs from real-Chrome tests, agent branches in flight, and next steps. Read first when resuming work.
updated: 2026-12-03
---

## Must know: status (2026-12-03, evening)
- All five agent branches (docs-reading, gemini-panel, file-types, google-ai, chat-sites) are merged through `niv/integration` into main at 675e9dc. 172/172 tests pass. Not pushed to GitHub yet.
- Next: David reloads Niv in chrome://extensions (Main profile). Then real-Chrome checks on the Main profile: AI Mode with bold paragraphs, AI Overview and normal results, ChatGPT, the Claude ▶ click, a .txt/.md/.csv file, a Google Doc, and copy + Cmd+Shift+Y in the Ask Gemini panel. Then push main and remove `../niv-worktrees/` and the `niv/*` branches.
- If Cmd+Shift+Y does nothing in the Gemini panel: check whether focus was in the panel; try setting the shortcut to Global in chrome://extensions/shortcuts.

## Open bugs found in real Chrome (2026-12-03)
All four have a fix in main (675e9dc), not yet confirmed in real Chrome:
1. AI Mode: no ▶ on a paragraph that contains bold words. Fixed in getAiReadableBlocks.
2. Claude: clicking ▶ did not start playback. Claude grabbed the click or redrew the paragraph; Niv now catches the click at window capture and re-finds the paragraph by text.
3. Chrome's Ask Gemini panel: Niv can never inject there. Route: copy the answer, then press Cmd+Shift+Y (press again to stop).
4. On list items the ▶ covered the bullet dot. Fixed with `listMarkerInset`.

## Next (not started)
- Quick cleanup: delete popup.html, popup.js and content.js; bump the version to 1.1. (mime_types_handler is already removed.)
- A settings popup (speed and voice), an ON badge on the icon, a GIF in the README, splitting tts-player.js, and a GitHub Release.
- The GitHub branches `experimentation` and `docs-issue-exploration` only have the old baseline commit and could be deleted.
