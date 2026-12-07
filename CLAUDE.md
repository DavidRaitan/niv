# Niv

Niv is David's own Chrome MV3 text-to-speech extension. It reads text aloud sentence by sentence and highlights each one as it goes, on web pages, AI chat answers (Gemini, Claude, Google AI Mode, ChatGPT), Google Docs and PDFs, in Hebrew and English. It is loaded unpacked from this folder in the Chrome profiles **Main** (Profile 1) and **Work** (Profile 4). It is public on GitHub at https://github.com/DavidRaitan/niv (published 2026-12-03) and is not in the Chrome Web Store.

## Run / test
- Tests: `node --test tests/*.test.js` (437 passed on 2026-12-07, v1.15). Use the glob: `node --test tests/` fails.
- Real-Chrome check of the readers: `node tests/chrome/open.mjs <file> [--shot name.png] [--eval "js"] [--dark]` opens any PDF/DOCX/EPUB/MD/TXT in headless Google Chrome with Niv loaded, prints ready time and longest task, saves shots to tests/chrome/out/ (gitignored). Keep test tools in the repo, never in temp folders (the scratchpad copy was wiped on 2026-12-06).
- Real-Chrome check of highlights and memory: `node tests/chrome/highlights.mjs [--count 2000] [--shots]` (both readers, why-note, re-finding after reload, chapter card, .niv state, the Highlights page with made-up highlights, the panel card; light and dark shots; exit 0 = all pass).
- Real-Chrome check of the library folder: `node tests/chrome/library.mjs [--files 400] [--shots]` (an OPFS folder stands in for the picked one; lists, opens, note to .niv, merge on reopen, Keep, PDF; prints readyMs and longest task; exit 0 = all pass).
- Try a change in real Chrome: open `chrome://extensions` in the Main profile, click reload on the Niv card, then reload the page.
- Real-Chrome checks use claude-in-chrome on the Main profile (deviceId 867349e7-…), which has Niv installed.

## Top rules
- Users install from GitHub with "Load unpacked". Keep the README install steps correct.
- Bump manifest.json "version" on every push meant for users: that number is what update-check.js compares to show "update available". Add a one-sentence note for that version to whats-new.json.
- Test in David's real Chrome before saying a fix works ("test using my pc so its real").
- Never type into David's ChatGPT or Claude message boxes: they may hold unsent drafts. Test on his existing chats, read-only.
- Branch `main` is what Chrome loads. Agent work goes on `niv/*` branches in `../niv-worktrees/` and is merged into main.

## Docs
| file | read it when... |
|---|---|
| project-docs/architecture.md | changing how Niv finds, reads or highlights text, or adding a site or file type |
| project-docs/decisions.md | publishing, distribution, or repeating an earlier choice |
| project-docs/vision.md | designing any new feature or screen: cross-device experience, free vs paid, highlights/memory, AI study, Apple-native, sharing |
| project-docs/roadmap.md | restructuring code, build tooling, IDs/distribution, or starting sign-in, iOS or paid features |
| project-docs/data-model.md | changing stored records, highlights, anchors, the .niv state file, the fingerprint or the merge rules (the sync contract for every client) |
| project-docs/plan.md | starting work: current status, open bugs, agent branches, next steps |

Update project-docs when a lasting decision is made (project-docs skill).
