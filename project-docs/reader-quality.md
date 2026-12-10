---
name: reader-quality
description: Findings and rules for how the PDF and file readers handle real-world books (slow loads, OCR junk, boilerplate, headings, EPUB from the web). Read before changing pdf-viewer/pdf-book/pdf-text/file-book/file-formats or the loading screen.
updated: 2026-12-10
---

## Must know
- David (2026-12-10): fix readers by GENERAL rules, never per-file patches. Clearly gibberish text must not be shown or read; ALL-CAPS / title-like short lines are headings with section space; loading must show something calm (logo, progress), Apple-like, no blank page; EPUB links must open in Niv.
- Test books (public, never copy their text into the repo; tests use made-up samples): archive.org cu31924029170236 (6.66 MB scanned PDF with OCR + its hocr EPUB), almuslih.org Torrey "The Jewish Foundation of Islam" PDF (88 pages, OCR layer).

## Findings 2026-12-10 (study agent, archive PDF)
- Slow: the PDF is downloaded twice. background.js:590-617 only observes the response (Chrome's own load continues), then pdf-viewer.js:1179 -> file-formats.js:143-162 refetches the whole file with no progress, and pdf-viewer.js:1189 passes full bytes to pdf.js (`getDocument({data})`), so nothing shows until the whole file is in. Real network: ~7 s old page, then ~18 s blank "Opening PDF…" (12px grey, pdf-viewer.html:15-16, no loading CSS), ready at 26 s. Local: ready 0.9 s, no long tasks.
- Scanned pages draw white: vendor/pdfjs has no JPX/OpenJPEG wasm, so addFigures (pdf-viewer.js:488-490) skips the page-image fallback; poorOcr flags bad OCR (5.6% odd words > 2%) but the junk text is still shown and read.
- Cleaning today: pdf-text.js:13-15 (zero-width, NBSP), repairLigatures pdf-text.js:63-73; speech skips quotes and * _ # ~ | ^ § ¶ • (tts-player.js:1840-1841, background.js:176-184). Missing: £ ■ □ ♦ © ¥ ° \ { } < > spoken; "~" as a line-end hyphen not joined; no handling of U+FFFD, private use, soft hyphen, U+2028. ocrNoise (pdf-book.js:905) only measures. PUA markers U+E000/E001 (pdf-text.js:106) could clash with real PUA text.
- Headings: PDF uses font size only (blockKind pdf-book.js:826-832: 1.6x chapter, 1.18x heading -> h2/h3 at pdf-viewer.js:234-243), so OCR junk becomes bold headings and fills the rail. File reader: EPUB only from its own nav/h tags (hocr EPUBs have none); isCapsLine (file-book.js:45-53) + detectTextChapters (file-book.js:98-120) run for TXT only.
- Start point: beginningIndex (pdf-viewer.js:814-823) returns 0, so Play starts on library stamps.
- Jumps on load: title "Niv PDF Reader" -> book title, "Pages" -> "p. 1", Download disabled -> enabled, rail pops in; tools clickable before load; placeholder heights (pdf-viewer.css:203-204, 279) move the scrollbar; status text rewritten every 10 pages. Error card (pdf-viewer.js:1222-1237) always blames "scanned image", two buttons do the same, Download stays enabled.
- EPUB from the web: application/epub+zip is not in AUTO_OPEN_KINDS (file-formats.js:56), so Chrome downloads it and the tab stays blank.

## Proposed rules (prototype: scratchpad pdfstudy/tool/gib.mjs, not in repo yet)
- Token kinds: junk (any of ^ \ | ~ £ ¥ © ® ™ ■ □ ▪ ♦ • ° € · { } < > $ @ ¢ ¤ ¦ ¬; digits/punct inside letters; lower->UPPER inside a word except Mc/Mac/O'/D'/L'/De/Le/La/Van/Von; 3+ letters no vowel; impossible double-consonant start), number (numbers, verse refs, roman numerals), word, punctuation.
- Hide a block when junk chars >= 60%, or >= 2 junk tokens and junk ratio >= 0.5, or junk ratio >= 0.3 with >= 40% 1-2 letter words, or only punctuation / one letter / 1-2 junk tokens. junk ratio = junk / (words + junk + 0.5*numbers). Measured: archive PDF hides 7% of words, Torrey 0.3%; must-keep set (dated citations, Talmud refs, sura refs, German titles, i.e., transliteration with macrons, D'Herbelot, Hebrew/Arabic script, "XVI.", "CHAPTER II.") all kept. Good prose with one junk char: clean per token, don't hide.
- Drop boilerplate: archive.org EPUB notes ("This book was produced in EPUB format by the Internet Archive", "converted to EPUB format automatically", "The Internet Archive was founded in 1996", "Created with hocr-to-epub", "The text on this page is estimated to be only N% accurate"), library stamps ("original of this book is in the … Library", "no known copyright restrictions", archive.org/details/, "Digitized by", FRAGILE PAPER, DOES NOT CIRCULATE, THE GIFT OF, Date Due). Running heads: short mostly-caps line with page number near page top that fuzzy-matches (<= 2 letters off) heads on nearby pages.
- Headings: isCapsLine for EPUB and PDF blocks too, plus run-in caps starts (<= 8 caps words ending "." before a sentence); never if gibberish or a running head; size-based PDF headings must also pass the gibberish rule.

## Research 2026-12-10 (sources in the agent report; key numbers)
- Running heads/footers (Marker ignoretext.py): first/last block per page, strip digits, drop if on >= 20% of pages or 3 consecutive (>= 3 total), fuzzy similarity > 90.
- Unwrap (Calibre): only if >= 50% of lines end near the same length; join when line >= ~0.45 x median length and does not end in . ? ! " '; short punctuated lines stay (poetry); en/em dash line ends always join.
- Hyphens (Calibre): join foo- + bar only if "foobar" occurs elsewhere in the book, else keep foo-bar; soft hyphen at line end always removed.
- Footnotes: smaller than body, lower half, starts with raised digit/symbol; drop markers from speech.
- Headings (Calibre): chapter keywords (Chapter, Book, Part, Prologue, Epilogue, Preface, Introduction, Volume, plus roman numerals), "\d+[.:]" + <= 7 words, letter-spaced caps, ALL-CAPS lines last; 1-5 words or <= 65 chars; accept a pattern only if it matches between ceil(words/7000) and 150 times.
- Characters: NFKC on U+FB00-FB4F, strip U+00AD and U+E000-F8FF, drop U+FFFD; > 1-2% PUA/FFFD on a page = font without unicode map, treat as needs OCR.
- OCR token garbage (rmgarbage, Taghva): > 40 chars; alnum < 0.5 for 6+ chars; same char 4+ in a row; vowel/consonant < 0.1 or > 10; > 7 consonants no vowel; two different punctuation marks inside. Exempt ALL-CAPS tokens. Paragraph: Gopher (mean word length 3-10, >= 80% words contain a letter); dictionary-hit ratio < ~0.7 = hide or offer the original page.
- Boilerplate: Gutenberg START/END markers (keep only between); Google Books front matter ("This is a digital copy of a book that was preserved", "Usage guidelines", "About Google Book Search"); HathiTrust ("Generated on .* GMT", hdl.handle.net/2027/, hathitrust.org/access_use); "Digitized by the Internet Archive in YYYY".
- RTL: use pdf.js item dir; sort RTL runs by x descending within a line; dir="auto" per paragraph.
- Loading UX (NN/g, Chrome skeleton guide): < 1 s show nothing; 2-10 s skeleton of the real layout + short label; > 10 s determinate progress ("Page 40 of 312"), never static "Loading…". Open the final layout at once with title; cover + title fade in ~300 ms; first page text replaces skeleton with ~150 ms crossfade and Play enabled; rest parsed in background; never move visible text; shimmer only without reduced motion; aria-busy + one role=status; on failure or bad OCR offer "Show original pages".
