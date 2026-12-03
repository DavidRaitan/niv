---
name: plan
description: Current status of Niv, open bugs from real-Chrome tests, agent branches in flight, and next steps. Read first when resuming work.
updated: 2026-12-03
---

## Must know: in flight (2026-12-03)
Four agents are working in `../niv-worktrees/<name>` on branch `niv/<name>`, all started from main eb3a60b:
- `chat-sites`: ChatGPT support (new site file plus a ▶ per paragraph) and Claude fixes. Must not edit getAiReadableBlocks.
- `google-ai`: AI Overview support and AI Mode fixes. It owns the bold-word ▶ bug in getAiReadableBlocks.
- `file-types`: .txt, .md, .csv, .json, .log, code and .srt/.vtt reading (.docx and .epub if clean), the file:// access note in the README, and removing mime_types_handler.
- `docs-reading`: Google Docs reading quality.
- `gemini-panel`: Chrome's own Gemini side panel. It checks whether Niv can run there; if not, it makes the Cmd+Shift+Y copied-text fallback smooth and documents it in the README.
Status 2026-12-03 (later):
- Done and committed: `docs-reading` (197b23e), `gemini-panel` (5e797c7), `file-types` (cd02d7b), `google-ai` (8b54eb4).
- `google-ai` follow-up in progress: keep the generic hover ▶ on Google results pages that have no AI Overview (the first version turned it off on all search pages).
- `chat-sites` is still running. It has the real ChatGPT DOM facts and the Claude "▶ click doesn't play" bug.
- Integration branch `niv/integration` (worktree `../niv-worktrees/integration`) has docs-reading, gemini-panel and file-types merged (README conflict fixed by hand) and 136/136 tests pass. Still to merge: google-ai and chat-sites. Expect conflicts in tts-player.js, manifest.json content_scripts order, and tests/manifest.test.js.
- Then fast-forward main to integration, so Chrome loads it from my-extension. David reloads Niv in chrome://extensions. Real-Chrome checks on the Main profile: AI Mode with bold paragraphs, AI Overview, ChatGPT, Claude ▶ click, a .txt/.md/.csv file, a Google Doc, and copy + Cmd+Shift+Y in the Ask Gemini panel. Then push and remove the worktrees.

Original plan: when they finish, merge each branch into main, run all tests, run real-Chrome checks (AI Mode, AI Overview, ChatGPT, Claude, a .txt file, a Google Doc), push, and remove the worktrees.

## Open bugs found in real Chrome (2026-12-03)
1. AI Mode: no ▶ on a paragraph that contains bold words (cause found; sent to the google-ai agent).
2. Claude: clicking ▶ does not start playback (the click reaches the button; cause not found).
3. Chrome's Gemini side panel (toolbar button): Niv does not run there at all. Content scripts probably cannot inject into Chrome's own panel. Next: check whether Cmd+Shift+Y (read copied text) works there as a fallback, or find another way.
4. On list items the ▶ covers the bullet dot (ChatGPT, Claude).

## Next (not started)
- Quick cleanup: delete popup.html, popup.js and content.js; remove mime_types_handler; bump the version to 1.1.
- A settings popup (speed and voice), an ON badge on the icon, a GIF in the README, splitting tts-player.js, and a GitHub Release.
- The GitHub branches `experimentation` and `docs-issue-exploration` only have the old baseline commit and could be deleted.
