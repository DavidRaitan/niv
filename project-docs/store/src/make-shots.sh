#!/bin/sh
# Chrome Web Store screenshots (1280x800), all real Niv in headless Chrome with
# made-up text, then framed with a headline (frame.html). Run from anywhere:
#   sh project-docs/store/src/make-shots.sh
set -e
root="$(cd "$(dirname "$0")/../../.." && pwd)"
src="$root/project-docs/store/src"; out="$root/project-docs/store"
raw="$(mktemp -d)"; trap 'rm -rf "$raw"' EXIT
cd "$root/tests/chrome"
on='{"ttsEnabled":true}'
node shot.mjs site:light --width 900 --height 563 --storage "$on" --shot "$raw/reading.png" \
  --hover "main p:nth-of-type(3)" --click "#niv-tts-hover-button" --after 5000 >/dev/null
node shot.mjs site:light --width 900 --height 563 --storage "$on" --shot "$raw/hover.png" \
  --hover "main p:nth-of-type(4) | #niv-tts-hover-button" --cursor >/dev/null
node open.mjs "$src/The Lantern Keeper.md" --width 1040 --height 650 --wait 1200 --shot "$raw/reader.png" >/dev/null
node shot.mjs site:dark --dark --width 900 --height 563 --storage "$on" --shot "$raw/dark.png" \
  --hover "main p:nth-of-type(2)" --click "#niv-tts-hover-button" --after 6000 >/dev/null
frame() { # name, raw shot, title, subtitle, [dark]
  url="file://$src/frame.html?img=$(node -e 'console.log(encodeURIComponent(process.argv[1]))' "$raw/$2")&title=$(node -e 'console.log(encodeURIComponent(process.argv[1]))' "$3")&sub=$(node -e 'console.log(encodeURIComponent(process.argv[1]))' "$4")${5:+&dark}"
  node shot.mjs "$url" --width 1280 --height 800 --wait 600 --shot "$raw/framed-$1" >/dev/null
  sips -z 800 1280 "$raw/framed-$1" --out "$out/$1" >/dev/null
}
rm -f "$out"/*.png
frame 1-listen.png reading.png "Listen to any page" "Niv reads aloud and highlights the sentence it's on."
frame 2-start-anywhere.png hover.png "Start from any line" "Point at a line and press ▶. Your page stays as it is."
frame 3-reader.png reader.png "A calm reader for your books" "PDF, EPUB, Word and more, with contents, footnotes and notes."
frame 4-dark.png dark.png "Light or dark, it fits in" "A small player at the side. Nothing covers what you read." dark
ls "$out"/*.png
