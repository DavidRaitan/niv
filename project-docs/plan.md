---
name: plan
description: Current status of Niv, open bugs from real-Chrome tests, agent branches in flight, and next steps. Read first when resuming work.
updated: 2026-12-04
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
- Round 5 (2026-12-03): AI Overview first paragraph gets its ▶ and click-to-read works with sentence + word highlight (source-chip fix confirmed). Google Docs confirmed: the player ▶ reads from the top with a moving word highlight on the canvas, and the hover ▶ beside a paragraph starts reading there and follows the page. A bare URL was read letter by letter: fixed (web addresses are spoken as the site name only, e.g. "youtube.com", and splitText no longer breaks a sentence at "?" or "." inside a URL or number). Not yet re-checked live.
- main pushed to GitHub (97dff61). The `../niv-worktrees/` worktrees and the `niv/*` branches are removed (all were merged).
- Round 6 (2026-12-03): built opt-in auto-read of new AI answers and a settings page (voice per language with preview, speed, auto-read switch). Tests 184/184.
- Round 7 (2026-12-04): live in Docs, a URL line is now spoken as the site name (reached "4:07" in 1.4 s instead of spelling the link). Sentence highlight no longer breaks at "?" inside a URL (4326405, unit-tested; not seen live because Niv was switched off in Chrome at the time). Not yet tried live: auto-read and the Options page (claude-in-chrome cannot click the toolbar icon). Next ideas: ON badge on the icon, assignable shortcuts (play/pause, previous/next sentence), resume position in long docs, delete popup.html/popup.js/content.js and bump to 1.1.
- Round 8 (2026-12-04, v1.1): right-click menus reworked (cc2a584) and the reader restyled (reader-theme.css). Checked the reader look in a local preview, light and dark: fixed light code blocks and a gray page edge in dark mode. Then built the 4 suggestions: "ON" badge on the toolbar icon while Niv is on; optional shortcuts play/pause, previous/next sentence (no default keys); resume position in Niv's PDF/file reader; deleted popup.html, popup.js, content.js; version 1.1. Tests 191/191. Not yet tried live: badge, shortcuts, resume (Niv was switched off in David's Chrome).
- Only thing left to check live: copy + Cmd+Shift+Y in the Ask Gemini panel (David tries it; if it fails, ask where focus was and suggest setting the shortcut to Global in chrome://extensions/shortcuts).
- claude-in-chrome cannot inspect chrome-extension:// pages (Niv's file viewer). Use a read-only computer-use screenshot instead.

## Bugs found in real Chrome (2026-12-03)
All confirmed fixed live: AI Mode bold-word paragraphs, Claude ▶ click, list-item ▶ over the bullet, missing ▶ beside hidden sidebars, stale AI Mode footer marks, AI Overview first paragraph. Ask Gemini panel: Niv can never inject there; the route is copy, then Cmd+Shift+Y.

## Next (not started)
- A GIF in the README, splitting tts-player.js, and a GitHub Release.
- The GitHub branches `experimentation` and `docs-issue-exploration` only have the old baseline commit and could be deleted.
