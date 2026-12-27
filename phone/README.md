# Niv for iPhone

A free web reader. Share a link to it and it opens the page as a clean
article, then reads it aloud with good voices. Live at
**https://niv-read.workpages.workers.dev**.

No app, no account, no tracking. It is one Cloudflare Worker (`niv-read`)
that serves the page and two small APIs.

## How people use it

- **Share menu:** install the Shortcut from the home page
  (`/Read-with-Niv.shortcut`), then in Safari or any app tap
  Share → Read with Niv.
- **By hand:** paste a link on the home page and tap Read, or open
  `https://niv-read.workpages.workers.dev/read?url=<link>`.
- **Home Screen:** Safari → Share → Add to Home Screen (manifest and
  apple-touch-icon are included).

The 4-step manual Shortcut recipe is on the home page too: Shortcuts app →
new shortcut → "Receive URLs from Share Sheet" → "Open URLs" with
`https://niv-read.workpages.workers.dev/read?url=[Shortcut Input, URL-encoded]`
→ name it "Read with Niv".

## How it works

| Path | What it does |
|---|---|
| `GET /`, `GET /read?url=` | The reader page (`public/`: index.html, style.css, app.js). |
| `GET /api/article?url=` | Fetches the page on the server and extracts the article (`src/extract.js`). |
| `POST /api/tts` `{text, voice, rate}` | Returns `audio/mpeg` from Microsoft's Edge read-aloud voices (`src/tts.js`). |
| `GET /Read-with-Niv.shortcut` | The signed Share-menu Shortcut. |

**Article** (`src/extract.js`): http/https only, no private or local
addresses (re-checked on every redirect, up to 5), 12 s and 4 MB limits,
an iPhone Safari user agent. Mozilla Readability + linkedom pick the
article; the HTML is cleaned (no scripts, iframes, forms or `on*`
attributes; absolute image links) and also turned into `blocks`
(`h`, `p`, `li`, `quote`, `img`, `caption`) that the page reads from.
Hebrew text gets `dir: "rtl"`. Pages without an article return
`422 {error: "no-article"}`. Results are cached at the edge for 15 minutes.

**Voices** (`src/tts.js`): the same protocol and Sec-MS-GEC token as Niv's
`edge-voice.js` (which it imports), over an outbound WebSocket from the
Worker. `voice` is `auto`, `female`, `male` or a full voice name; the
language comes from the text (Hebrew → he-IL Hila/Avri, Spanish → es-ES
Elvira/Alvaro, else en-US Ava/Andrew, as in Niv). Up to 1500 characters per
call. Audio is cached for a day. If Microsoft fails the answer is
`503 {error, fallback: "speechSynthesis"}` and the page switches to the
iPhone's own voices with a small note. Calls from other sites are refused
(Origin check).

**Player** (`public/app.js`): one `<audio>` element; the text is split
into sentences, a few sentences per MP3 (one per request for Hebrew), the
next 3 chunks (5 for Hebrew) are fetched ahead and played one after another
on `ended`, so it keeps going with the screen locked. Speed is the audio's
`playbackRate` (0.8–2×). Tap any sentence to start there; the current one
is tinted grey and kept in view. Lock-screen controls through the Media
Session API. The reading spot, speed and voice are remembered on the phone.

## Deploy and develop

```sh
cd phone
npm install
npx wrangler@latest deploy      # uses the wrangler login; no account_id in wrangler.toml
npx wrangler@latest dev         # local
node --test test/*.test.js      # tests
python3 shortcut/make-shortcut.py   # rebuild + sign the Shortcut (macOS, `shortcuts sign`)
```

`phone/` is not part of the extension zip (`scripts/package.mjs` skips it).

## Limits and known issues

- Microsoft's read-aloud service is free but unofficial; it can change or
  stop. Then the page uses the iPhone's voices ("if it crashes we'll solve it
  then").
- Microsoft's Hebrew voices are slow (6–18 s per sentence) and often drop the
  connection after ~3 s. The Worker retries fast failures and sends two
  Hebrew requests at once; the page waits up to 25 s for Hebrew before using
  the iPhone's voice. The first Hebrew sentence can take 10+ s.
- Some sites refuse server fetches (Hacker News, NPR, Google…): the page says
  so and links to the original.
- Portal pages can be mistaken for articles (e.g. www.wikipedia.org shows its
  donation banner). Footnote marks can sometimes appear as their own short
  paragraph.
- The article text is sent to Microsoft to be read aloud (said on the home page).
- Not tested on a real iPhone yet: lock-screen playback, the Share sheet and
  importing the Shortcut.
