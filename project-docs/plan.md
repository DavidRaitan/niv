---
name: plan
description: Current status of Niv, open bugs from real-Chrome tests, agent branches in flight, and next steps. Read first when resuming work.
updated: 2026-12-03
---

## Must know: status (2026-12-03, evening)
- All five agent branches are merged into main (675e9dc). Real-Chrome round 2 on the Main profile, after David reloaded Niv:
  - Works: the Claude ▶ click (reads and highlights); normal Google results hover ▶; AI Overview bullets ▶; the .txt file viewer (rfc1149.txt opened as "Text · 435 words ready").
  - Found and fixed in tts-player.js / sites/google-ai.js (tests 174/174), NOT yet confirmed live (needs another Niv reload):
    1. Claude and ChatGPT: ▶ missing on paragraphs whose gutter lines up with a hidden sidebar button (clipped in a zero-width overflow-hidden wrapper). Fix: `controlReachableIn` in overlapsPageControl, which hit-tests with elementsFromPoint, so only a control the pointer can reach blocks the gutter.
    2. AI Mode: no ▶ at all. prepare() ran while the answer streamed, when the wrapper held only the Copy bar, and marked the whole wrapper as footer; the mark stuck. Fix: footer and follow-up-chip marks use value `google-ai-layout` and are re-decided on every prepare().
    3. AI Overview: the first paragraph had no ▶, because its source chip (button > flex div) counted as a paragraph break in getAiReadableBlocks. Fix: block children inside a control or an ignored element are skipped.
- Round 3 (after David's 2nd reload): Claude ▶ on every paragraph confirmed; ChatGPT ▶ on every paragraph and click-to-read with sentence + word highlight confirmed. AI Mode still had no ▶, and its page showed no `google-ai-layout` marks, so Chrome was still running old code (the reload had not taken). Built `dev-reload.js` (1bafb70) so Niv reloads itself; David needs to reload by hand once more to load it.
- Round 4 (2026-12-03, David reloaded by hand; dev-reload.js now loaded): AI Mode paragraphs get their buttons (stale-footer fix confirmed). Two more gutter fixes in tts-player.js: an edge touch (<4px real overlap, MIN_CONTROL_OVERLAP 6 incl. 2px margin) is not a collision (f0bf717), and when a sidebar control still overlaps, safeButtonPosition shifts the ▶ right into the gap if it fits before the text (AI Mode sidebar ends at x=253, text starts at 290). Confirmed live: the ▶ shifts to x=254 beside the first AI Mode paragraph and click-to-read works; auto-reload (dev-reload.js) delivered that commit without a manual reload. claude-in-chrome sometimes flips back to Browser 2 (Torah Meirah profile): re-run select_browser for Main before each batch.
- Still to check live: the three fixes above, ChatGPT ▶ click and reading, a Google Doc, and copy + Cmd+Shift+Y in the Ask Gemini panel (David tries it; if it fails, ask where focus was and suggest setting the shortcut to Global in chrome://extensions/shortcuts). Then push main and remove `../niv-worktrees/` and the `niv/*` branches.
- claude-in-chrome cannot inspect chrome-extension:// pages (Niv's file viewer). Use a read-only computer-use screenshot instead.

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
