---
name: architecture
description: How Niv's files fit together, site detection, the paragraph play buttons, and real-site DOM facts. Read before changing reading, highlighting or site support.
updated: 2026-12-03
---

## Must know
- `tts-player.js` (~2700 lines) is the main content script, running on all URLs and all frames. It holds the site flags (~line 111: isGemini, isClaude, isGoogleAiMode), the site reading roots (~1086-1260, plus the `siteAdapter` object), highlighting (CSS Highlights `niv-chunk` and `niv-word`), the floating player and the ▶ buttons.
- Load order (pinned by tests/manifest.test.js): language-utils, reading-geometry, follow-controller, docs-reader, sites/google-ai.js, sites/chat-sites.js, tts-player. docs-canvas.js runs in the MAIN world on docs.google.com/document/*.
- `background.js` holds speech (chrome.tts plus settings ttsSpeed, ttsVoice, ttsVoiceMode in storage.local), the right-click menus ("Read selected text with Niv", "Stop Niv reading"), Cmd+Shift+Y (read copied text, through offscreen.js clipboard access), and turning on/off from the toolbar icon (`ttsEnabled`). It opens PDFs by listening with webRequest for application/pdf and redirecting to pdf-viewer.html (vendor/pdfjs).
- `mime_types_handler` was removed from manifest.json: Chrome allows it only for allowlisted extensions.
- There are two kinds of ▶ button:
  - Generic pages: one floating `#niv-tts-hover-button` that moves to the hovered paragraph (`getHoverTarget`).
  - AI pages (`isAiSurface` = Gemini, AI Mode, Claude or ChatGPT): one `.niv-ai-paragraph-button` per block, chosen by `getAiReadableBlocks`.
- `popup.html`, `popup.js` and `content.js` are unused leftovers from the starter template.

## Good to know (DOM checked live in real Chrome on 2026-12-03)
- **ChatGPT** no longer uses `data-message-author-role` or `.markdown`. An answer root is `[data-chatgpt-assistant-response]` (also `[data-response-body=<msgId>]` and `[data-dil-response]`). Paragraphs are `p[data-d-component=text]`. A turn's state is `[data-talvt-turn-state=complete]`, which can be used to detect a reply still being written. Handled by `sites/chat-sites.js` (global `NivChatSites`, also Claude): reads only answers, skips code, "Thought for…" labels, tool messages and citation chips, follows answers still being written, and reads the answer in view.
- **Google AI Mode**: roots are `[data-container-id]` containing `button[aria-label='Copy text']` (English only, so fragile). Bug: `getAiReadableBlocks` treats inline bold words as their own blocks, so a paragraph that contains bold words gets no ▶ (the buttons go to the bold words).
- **AI Overview** on normal search results is not detected as an AI surface. The generic hover ▶ still appears next to its text.
- **Claude** (claude.ai/chat): Claude grabs pointer events and redraws paragraphs, so the ▶ uses window-capture pointer handlers plus `resolveLiveAiParagraph` / `aiControlAtPoint` to re-find the paragraph by text.
- The gutter ▶ is skipped only when a page control the pointer can actually reach is there (`controlReachableIn`, elementsFromPoint): Claude and ChatGPT keep clipped, invisible sidebar buttons right beside the chat column.
- On list items the ▶ is moved left by `listMarkerInset` so it does not cover the bullet dot.
- The Gemini side-panel code (`isGeminiSidePanelDocument`) only covers Gemini inside a nested frame. Chrome's own "Ask Gemini" panel (glic, the toolbar button) runs as privileged WebContents (kGlicNoWebview is on by default). Chromium never delivers extension content scripts there (user_script_loader.cc, script_injection_tracker.cc), so Niv can never inject into it. The supported route is copying the answer, then pressing Cmd+Shift+Y (paste-based clipboard read in offscreen.js, plus `cleanCopiedText` in background.js to strip Markdown; pressing it again stops).
- File viewer: `file-viewer.html/js/css` + `file-formats.js` render txt/md/csv/tsv/log/srt/vtt (auto-open on GET 200 non-download) and json/code/docx/epub (on request via toolbar icon or link menu "Read linked file with Niv"); text goes into `#niv-pdf-document` so tts-player reads it like a PDF. docx/epub use Chrome DecompressionStream + own zip reader (no vendored lib). Right-click Niv icon → "Open a file with Niv…" for local picker. Toolbar icon on a readable file opens the viewer instead of toggling Niv.
- Google AI: `sites/google-ai.js` (global `NivGoogleAi`) finds AI Mode answers / AI Overview by structure (UI-language independent), marks junk with data-niv-ignore (footer/chip marks use value `google-ai-layout` and are re-decided on every prepare(), because a streaming answer can briefly look like footer only), speaks inline LaTeX, expands "Show more". getAiReadableBlocks only treats bold as a block when it is the whole line. `usesGenericHover` keeps the floating ▶ on normal results and AI Overview.
- Speech cleanup (`buildSpeechProjection` in tts-player.js) maps spoken text back to the raw text for highlighting; web addresses are spoken as their site name only (`speakableUrlAt`), highlight on the host part of the link.
- Test DOM helpers: `tests/helpers/mini-dom.js` (Google) and `tests/helpers/chat-dom.js` (chat sites) have different APIs; both stay.
