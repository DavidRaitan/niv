---
name: vision
description: Niv's product vision (David, 2026-12-07): the cross-device experience, free vs paid, Apple-native pieces, highlights and memory features, AI study features, sharing. Read before designing any new feature or screen.
updated: 2026-12-07
---

## Must know
- **One reading life on every device.** Read on the Mac to page 44, pick up the iPhone/iPad at the same sentence with the same notes, highlights and Ask chats. That works by listening, by reading, or by both together.
- **Free forever for almost everyone:**
  - reading and listening with the device's own voices;
  - notes, highlights and widgets;
  - sync through the user's own iCloud or Google (state in a hidden app area, kept books in a visible "Niv" folder);
  - the local library folder.
  - David pays nothing per user; no Niv server stores books or notes.
- **Paid ("Niv Plus") only for what costs money per use:** AI (Ask, recaps, summaries, questions, critical-thinking prompts) and premium natural voices. Free users get a small daily AI allowance. Fixed cost: Apple Developer $99/yr.
- **Apple design on every new feature and screen:** fluid interruptible motion, materials, Dynamic Type, Reduce Motion, light and dark.
- **A real reader, not a "TTS player":** the phone shows the book as a page with the spoken sentence lit (read-while-listening). Audiobook mode plays by chapter from the contents.

- **Platforms (David, 2026-12-07): Niv is a product competing with Speechify, not only a Chrome extension.** "It's going to be more than a Chrome extension, but also a Chrome extension." Proposed shape (one shared core, see roadmap.md):
  - **Web app (the hub, installable PWA)** at Niv's own domain, working in any browser on Mac, Windows, Chromebook and Android. It holds the library, the book reader (PDF, EPUB, DOCX…), listening, highlights, review cards and settings. Sign in with Google/Apple happens here, using a normal web OAuth client, so no fixed extension ID is needed for it. Data stays local-first in the browser and syncs through the user's own Drive or iCloud.
  - **Chrome extension ("Niv on every page"):** reads any website, Google Docs and AI answers aloud; opens PDFs and files from the web in the Niv reader (it can fetch files a web page can't, because of CORS); saves highlights from any page into the same library. Distributed through the Chrome Web Store, the only way normal users can install an extension. Later also Edge, Firefox and Safari.
  - **Native Apple apps (iPhone, iPad, Mac, Watch):** the same reader in a native shell, plus widgets, Live Activity, CarPlay, Siri, Pencil and Handoff.
  - **Extension first on computers (David, 2026-12-07):** most people won't download an app; the extension is the main Niv on a computer and must be complete on its own (player on every page, AI answers read aloud, reader, library, highlights). The web app/native apps are optional extras: the extension gently suggests them only where they add something (phone/iPad, widgets, sharing, book clubs), never nags, and never locks extension features behind them.
  - Limit to remember: a plain web page cannot use the free Edge natural voices (they need headers only an extension or native app can send). The web app uses device voices, or the Edge voices when the extension is installed; Plus voices come from the paid TTS API.

## Highlights and memory (core, free)
- **Highlighting looks and feels good:** a few colours and a smooth mark. Each highlight is saved in the book and in a global Highlights page.
- **Global Highlights page,** organised however the user likes:
  - by book, folder/collection (types of books, documents), language, month or year, or tag;
  - with search across everything.
- **"Why does this matter to you?"** When a highlight is saved, one input box invites a short note: "If you want to remember this, write why you found it interesting. It's worth the minute." It is optional and never blocks.
  - With AI (Plus), Niv can ask a sharper question that knows the passage ("What here did you like: the claim, the example, the wording?").
- **End-of-chapter prompt:** "In a sentence or two, what was this chapter about?" This is retrieval practice, which is the strongest memory aid. The answers become the user's own chapter summaries.
- **Resurfacing on a schedule (spaced repetition):** highlights with notes, the user's chapter summaries and each book's main ideas come back at growing gaps (about 1 day, 1 week, 1 month, then longer). They come as a question ("What was Hayek's point about prices?") or as a statement, and the schedule adapts to what the user remembered.
  - Surfaces: daily quote widget, panel/home card, notification (opt-in).
  - Tap opens the book at that spot; the user can listen to 30 s around it or add a comment.

## AI study features (Plus)
- **Summaries:**
  - "What happened in chapter 2?", "What did I write about chapter 2?", "Summarise my notes on this book".
  - Across books: "How does author X see Y and Z across his books?"
  - Answers cite pages and notes and link back.
- **Questions while reading** (optional, gentle, rate-limited):
  - Links between books: "Is this like what you read yesterday in <book>?"
  - Critical thinking, never political bias: "This is a strong claim; is it common knowledge to you?", "Since this book came out, newer data says …", "The author later changed his mind about this."
  - Claims about newer data must cite sources; never invent.
- **Links between books:** "This echoes your highlight in <book>". Worked out on the device where possible.

## Sharing and social (later; check cost)
- Share a highlight as a clean quote card image (free).
- Share notes or a document with someone, by export or a share link in the user's own Drive/iCloud (free).
- Book clubs or joint reading: the group shares notes; people reply to each other's notes and see where each one is.
  - Live joint sessions need a small relay server, so this may be the one part that is paid or limited.

## Apple-native (iPhone/iPad/Mac/Watch app)
- **Widgets:** quote of the day (from your own highlights, with your note) and continue-reading with a progress ring, on the Lock Screen and in StandBy.
- **While listening:** Live Activity and Dynamic Island, Lock Screen/Control Center Now Playing, CarPlay by chapter.
- **System integration:**
  - Siri and Shortcuts (App Intents): "Continue my book", "Read me today's highlight", "Save that".
  - Handoff Mac to iPhone at the same sentence.
  - Spotlight search of highlights and notes.
  - Share sheet "Read in Niv".
- **Apple Watch:** play/pause, next chapter, save a highlight by voice, today's quote.
- **Apple Pencil:** handwritten margin notes (PencilKit), with Scribble to text so they can be searched.
- **Voice notes:** "Niv, note" while walking, written out and pinned to the sentence being heard.
- **Sleep:**
  - the sleep timer ends at a paragraph end;
  - next time, a 20 s "previously" recap;
  - dozing off is detected from Apple Watch / Health sleep start (with permission); without a Watch, from the sleep timer and no touches for a while, followed by "Were you still listening?" Rewind to the last part probably heard.
- **Export:** notes and highlights to Google Docs, Notion and Markdown, each linked back to its page.

## Good to know
- Build order:
  - 1.14 library folder (done);
  - highlights + "why" note + Highlights page + end-of-chapter prompt + resurfacing (local, free, no blockers);
  - Sign in with Google (Drive target; needs a fixed extension ID and David's Google OAuth client);
  - iPhone/iPad app (Safari Web Extension + native shell) with widgets and the read-while-listening screen;
  - AI study features;
  - sharing.
