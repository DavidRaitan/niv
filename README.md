# Niv

A Chrome extension that reads text aloud with smooth, sentence-by-sentence playback and highlighting. Works on web pages, Google Docs, PDFs and files opened in a tab (text, Markdown, CSV/TSV, JSON, logs, code, .srt/.vtt subtitles, Word .docx and .epub), and supports Hebrew and English.

## Install (free, no Web Store)

1. Click the green **Code** button above, then **Download ZIP**.
2. Unzip it. You get a folder called `niv-main`. Move it somewhere it will stay, such as Documents (not Downloads). **This folder is Niv from now on:** Chrome runs Niv straight from it, so don't delete or move it.
3. In Chrome, open `chrome://extensions`.
4. Turn on **Developer mode** (top right).
5. Click **Load unpacked** and choose the `niv-main` folder.
6. Niv's icon appears in the toolbar. Pin it (the puzzle-piece icon) so it's always visible.

Comfortable with Terminal? Run `git clone https://github.com/DavidRaitan/niv` instead of steps 1–2, and load that folder.

## Update

1. Once a day, Niv checks GitHub for a newer version. When there is one, a blue **NEW** badge appears on its icon.
2. Click the icon, then **Update** on the card at the top.
3. **The first time only:** Niv asks for your Niv folder. Choose the `niv-main` folder you installed from and allow Niv to edit it (choose **Allow on every visit** if Chrome offers it).
4. Niv downloads only the files that changed, puts them in that folder, and restarts. Refresh open tabs to use the new version. Your notes, Ask chats and settings stay.

Installed with `git clone`? Run `git pull` in that folder instead; Niv reloads itself within 30 seconds.

**Doing it by hand** (or if the update page says it can't): download the ZIP from this page, unzip it, and copy everything inside into your existing `niv-main` folder, choosing **Replace**. Niv reloads itself within 30 seconds. Always use the same folder: Chrome treats a copy in a different folder as a new extension, so your notes and settings would not come along.

**Installed before version 1.2?** Your copy has no update check, so you won't see a badge. Update by hand once as above; after that, Niv tells you about every update.

## Use

- Click the Niv icon to open Niv's panel: switch the player on or off, read the PDF or file in the current tab, open a file, turn on auto-read, or open settings.

- Select text on a page and choose **Read “…” aloud**, or
- Copy text and press **Cmd+Shift+Y** (Mac) / **Ctrl+Shift+Y** (Windows) to hear it read. Press it again to stop. This works on any tab, including `chrome://` pages and the Chrome Web Store, where Niv's buttons cannot appear.
- Optional: right-click the Niv icon and tick **Read new AI answers aloud** to hear each new ChatGPT, Claude, Gemini or Google AI Mode answer as it arrives (off by default; it never interrupts what is already playing).
- Settings: right-click the Niv icon → **Voice and speed settings…** to pick the voice for each language (with a ▶ to hear it) and the speed.
- Optional keys for **Play or pause**, **Previous sentence** and **Next sentence**: set them in `chrome://extensions/shortcuts` (none are set by default).
- Long PDFs and files opened in Niv's reader continue where you stopped when you press Play again.
- Niv's PDF reader repairs text that PDFs break: letter-spaced headings ("R E V" becomes "REV"), words split at ligatures ("effec tive"), and glued initials. Larger lines become headings, and headers, footers and page numbers that repeat on every page are muted and skipped when reading aloud. The toolbar shows the file type and length ("PDF · 13 pages").
- **Notes** in Niv’s reader: the sidebar icon at the right of the toolbar opens a notes sidebar (the same icon closes it). Notes save as you type and stay with that file. Tap **Aa** for formatting: Title, Heading, Subheading (when the sidebar is wide) and Body are all in view; hold Heading or tap its small arrow for Heading 1 to 6; plus bold, italic, underline, lists and quote. **Export** saves PDF, Word or plain text. Drag the sidebar's left edge to make it any width. The mic types what you say (English, Hebrew or Spanish); the words appear in grey as you speak.
- **Search**: the magnifying glass in the reader toolbar (or ⌘F) finds words in the document.
- **Ask** (optional: an access code, or your own free Cloudflare key): questions about the whole document, focused on where you are or on your selection. It searches the web by itself when that helps. Answers can be read aloud. Each file keeps its own chat, so it is there when you reopen the file (Clear chat removes it).
- **Audiobook**: save the document as one MP3 (Hebrew, English, Spanish). Uses Microsoft’s online voices (unofficial, the text goes to Microsoft), so it sounds different from live reading. Press play to hear a sample first; the speed chips change it while it plays.
- A **READ** label on the Niv icon means the tab holds a PDF or file Niv can read.
- Files on your computer (`file://`): in `chrome://extensions`, open Niv's **Details** and turn on **Allow access to file URLs**, otherwise Chrome won't let Niv open them (you can still right-click the Niv icon and choose **Open a file to read aloud…**).

## Gemini side panel

Chrome does not let extensions run inside its own Gemini panel (the **Ask Gemini** / Gemini button in the toolbar), so Niv's ▶ buttons cannot appear there. To hear an answer:

1. Click the **copy** icon under Gemini's answer.
2. Press **Cmd+Shift+Y** (Mac) / **Ctrl+Shift+Y** (Windows). Niv reads it aloud. There is no highlighting, just audio.
3. Press the shortcut again to stop. Copying another answer and pressing it reads the new one.

If nothing happens, open `chrome://extensions/shortcuts` and check that **Read copied text with Niv** has a shortcut. If it only fails while you are typing in the Gemini panel, set the shortcut there to **Global**. Gemini on gemini.google.com in a normal tab gets Niv's ▶ buttons as usual.

## Develop

Niv has no build step: Chrome loads this folder as it is. The tools below are for development only and are never loaded by Chrome.

- `npm ci` once (Node 22), then `npm run check` runs the linter, the typecheck and the unit tests.
- `npm run test:chrome` opens Niv in a headless Google Chrome with made-up books and checks the readers, the library folder and highlights (set `CHROME=/path/to/chrome` if Chrome is somewhere else).

## Licence

Niv is open source under the [Apache License 2.0](LICENSE). The name "Niv" and the Niv icon are trademarks of David Raitan and are not covered by that licence (see [NOTICE](NOTICE)). PDF.js in `vendor/pdfjs/` keeps its own licence.
