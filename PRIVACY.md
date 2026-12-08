# Niv privacy policy

Last updated: December 8, 2026

Niv reads text aloud and keeps your notes. It has no accounts, no ads and no analytics, and nobody at Niv can see what you read or write.

## What stays on your computer

- Your notes, highlights, reading spots, Ask chats, your library list and your settings are stored only in your browser on your computer (Chrome's extension storage and IndexedDB).
- Files you open in Niv's reader are read on your computer. Files you choose to keep are kept in your browser, or in a folder you pick yourself.
- If you pick a library folder, Niv writes your notes into that folder. If the folder is inside Google Drive, iCloud Drive or Dropbox, that service syncs it under your own account and its own privacy policy. Niv has no server that receives it.

## What leaves your computer, only when you use the feature

- **Natural voices.** When you choose one of Microsoft's natural voices, the text being read is sent to Microsoft's speech service (speech.platform.bing.com) to turn it into audio. Microsoft's privacy statement applies. With your device's own voices, the text never leaves your computer.
- **Ask (questions about what you read).** When you ask a question, your question and the passages it needs are sent to the AI service you chose in Settings: your own Cloudflare or OpenRouter account with your own key, or Niv's shared Ask service on Cloudflare (with an access code). Niv's shared service passes the request to Cloudflare Workers AI through Cloudflare's AI Gateway and does not store it; Cloudflare may keep request logs under its own privacy policy. When Ask searches the web for an answer, the search words are sent to DuckDuckGo.
- **Google Docs.** To read a Google Doc aloud, Niv asks Google for that document's text using your own signed-in session. The text stays on your computer.

Your own AI keys are stored only in your browser and are sent only to the service they belong to.

## What Niv never does

- Niv does not sell or share your data, and does not use it for ads or for anything other than the features above.
- Niv does not track the pages you visit. It looks at a page only to read it aloud, to show its player, and to offer to open PDFs and other files in its reader.

## Permissions

- **Read and change data on all websites:** to read any page aloud and highlight the sentence being spoken.
- **Text-to-speech:** to speak with your device's voices.
- **Storage and unlimited storage:** to keep your notes and the files you keep, with no limit.
- **Context menus:** "Read aloud" when you right-click selected text or a link to a file.
- **Clipboard:** to read text you copied when you press the Read-copied-text shortcut, and to read a selection in Google Docs.
- **Web requests:** to notice when a page is a PDF or document Niv can open in its reader.
- **Declarative net request:** to connect to Microsoft's natural voices.
- **Offscreen document:** to read the clipboard and follow Chrome's light or dark mode.

## Contact

Questions: open an issue at https://github.com/DavidRaitan/niv/issues.
