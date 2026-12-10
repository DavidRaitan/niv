// Book structure for Niv's PDF reader: running headers and footers, printed
// page numbers (Roman numerals too), contents pages, footnotes, blank and
// title pages. Pure functions over pdf-text.js lines, tested in Node.
// A line is { text, x, y, height, xEnd? } in PDF units (y grows upward).
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivPdfBook = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MARKER = /([^]*)/g;
  const plain = text => String(text || "").replace(MARKER, "").replace(/\s+/g, " ").trim();

  /* ---------- Roman numerals ---------- */

  const ROMAN = [["m", 1000], ["cm", 900], ["d", 500], ["cd", 400], ["c", 100], ["xc", 90],
    ["l", 50], ["xl", 40], ["x", 10], ["ix", 9], ["v", 5], ["iv", 4], ["i", 1]];

  function toRoman(value) {
    let n = Math.floor(value), out = "";
    if (!(n > 0 && n < 4000)) return "";
    for (const [glyph, amount] of ROMAN) while (n >= amount) { out += glyph; n -= amount; }
    return out;
  }

  // "xiv" → 14; anything that is not a well-formed numeral → null.
  function fromRoman(text) {
    const value = String(text || "").trim().toLowerCase();
    if (!/^[mdclxvi]{1,12}$/.test(value)) return null;
    let total = 0;
    for (let i = 0; i < value.length; i++) {
      const current = ROMAN.find(([glyph]) => glyph === value[i])[1];
      const next = i + 1 < value.length ? ROMAN.find(([glyph]) => glyph === value[i + 1])[1] : 0;
      total += current < next ? -current : current;
    }
    return toRoman(total) === value ? total : null;
  }

  // A printed page number: { kind: "arabic"|"roman", value } or null.
  function parsePageNumber(text) {
    const value = String(text || "").trim().replace(/^[-–—|·•\s]+|[-–—|·•\s]+$/g, "");
    if (/^\d{1,4}$/.test(value)) return { kind: "arabic", value: Number(value) };
    const roman = fromRoman(value);
    return roman ? { kind: "roman", value: roman } : null;
  }

  /* ---------- Sizes ---------- */

  // The body text size: the size most characters are set in.
  function bodySize(lines) {
    const weight = new Map();
    for (const line of lines || []) {
      const size = Math.round((line.height || 0) * 2) / 2;
      if (size > 0) weight.set(size, (weight.get(size) || 0) + plain(line.text).length);
    }
    let best = 0, bestWeight = -1;
    for (const [size, chars] of weight) if (chars > bestWeight) { best = size; bestWeight = chars; }
    return best;
  }

  /* ---------- Running headers, footers, page numbers ---------- */

  const NUMBER_AT_EDGE = /^(\d{1,4}|[ivxlcdm]{1,8})(?:\s*[|·•–—-]\s*|\s+)(\S.{0,110})$|^(.{0,110}\S)(?:\s*[|·•–—-]\s*|\s+)(\d{1,4}|[ivxlcdm]{1,8})$/iu;
  const PAGE_WORDS = /^(?:(?:page|p\.|pág\.?|página|עמוד|עמ['׳]?)\s*)?[-–—|]?\s*(\d{1,4}|[ivxlcdm]{1,8})\s*[-–—|]?(?:\s*(?:of|\/|de|מתוך)\s*\d{1,4})?$/iu;
  // A head at the top of the page is matched on its letters alone: OCR
  // spaces and splits it differently from page to page ("YEAR BOOK, 1 9 7 3"
  // against "YEARBOOK, 1973"). Lines at the foot keep their shape, so notes
  // ("48 Hacker, op. cit.") never pass for a running foot; so do lines of
  // numbers alone, so table rows never pair up.
  const runningKey = (text, top = false) => {
    const key = plain(text).toLowerCase().replace(/\d+/g, "#").replace(/\b[ivxlcdm]{1,8}\b/g, "#");
    const letters = key.replace(/[^\p{L}]+/gu, "");
    return top && letters.length >= 4 ? `^${letters}` : key;
  };

  // A line's letters only, lower case, for fuzzy matching of OCR'd heads.
  const letterKey = text => plain(text).toLowerCase().replace(/\b[ivxlcdm]{1,8}\b/g, "").replace(/[^\p{L}]+/gu, "");
  // Bigram overlap of two strings, 0..1 (Dice coefficient).
  function dice(a, b) {
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    const grams = new Map();
    for (let i = 0; i < a.length - 1; i++) grams.set(a.slice(i, i + 2), (grams.get(a.slice(i, i + 2)) || 0) + 1);
    let shared = 0;
    for (let i = 0; i < b.length - 1; i++) {
      const gram = b.slice(i, i + 2), count = grams.get(gram);
      if (count) { shared++; grams.set(gram, count - 1); }
    }
    return (2 * shared) / (a.length + b.length - 2);
  }

  // The page number a furniture line prints, if any.
  function printedNumber(text) {
    const value = plain(text);
    let match = value.match(PAGE_WORDS);
    if (match) return parsePageNumber(match[1]);
    match = value.match(NUMBER_AT_EDGE);
    if (match) return parsePageNumber(match[1] || match[4]);
    return null;
  }

  // pages: [{ lines, width, height }]. Returns, per page, the indexes of
  // its header and footer lines and the page number they print.
  // `body` is the book's body text size.
  function findFurniture(pages, body) {
    const TOP = 0.13, BOTTOM = 0.11;
    const inBand = (line, page) => line.y > page.height * (1 - TOP) || line.y < page.height * BOTTOM;
    const candidates = pages.map(page => {
      const lines = page.lines || [];
      const indexes = [];
      // The first two and last two lines of the page in reading order, and a
      // bare page number at the very top or foot even when it is listed
      // before the text above it.
      const byHeight = lines.map((line, index) => index).sort((a, b) => (lines[b].y ?? 0) - (lines[a].y ?? 0));
      const bare = [...byHeight.slice(0, 2), ...byHeight.slice(-2)].filter(index => PAGE_WORDS.test(plain(lines[index]?.text)));
      const edges = [0, 1, lines.length - 2, lines.length - 1, ...bare];
      for (const index of new Set(edges.filter(index => index >= 0).sort((a, b) => a - b))) {
        const line = lines[index];
        if (line && inBand(line, page) && plain(line.text).length <= 120) indexes.push(index);
      }
      return indexes;
    });
    const atTop = (line, page) => (line.y ?? 0) > page.height / 2;
    const keyed = candidates.map((indexes, page) => new Set(indexes.map(index => {
      const line = pages[page].lines[index];
      return runningKey(line.text, atTop(line, pages[page]));
    })));
    const exact = candidates.map((indexes, page) => new Set(indexes.map(index => plain(pages[page].lines[index].text))));
    // OCR spells a running head a little differently on every page
    // ("JUDAISM AND ISLAM.", "JDDAISM AND ISLAM.", "4t JUDATSM AND ISLAM"),
    // so heads also match when their letters are nearly the same.
    const letterKeys = candidates.map((indexes, page) => indexes.map(index => letterKey(pages[page].lines[index].text)).filter(key => key.length >= 6));
    // The page number a top or foot line prints, as an offset from the PDF
    // page ("7" on page 21 is 14 behind). Neighbours that agree make it a
    // page number even when the words beside it change (a recto head naming
    // the section: "INTELLIGENCE OF THE JEWS. 7").
    // A scanned spread prints two pages on each PDF page, so its numbers
    // climb by two: offsets are kept for both steps.
    const offsets = candidates.map((indexes, page) => new Set(indexes.flatMap(index => {
      const number = printedNumber(pages[page].lines[index].text);
      return number ? [`${number.kind}1:${number.value - page}`, `${number.kind}2:${number.value - 2 * page}`] : [];
    })));
    return pages.map((page, pageIndex) => {
      const furniture = new Set();
      let printed = null;
      let bare = null, leads = false;
      for (const index of candidates[pageIndex]) {
        const line = page.lines[index];
        const text = plain(line.text);
        // A page number OCR read as raised ("⁸⁶ / YEAR BOOK") still counts.
        const number = printedNumber(String(line.text || "").replace(/\uE000([^\uE001]*)\uE001/gu, " $1 "));
        const small = !body || line.height <= body * 1.2;
        let repeats = 0;
        const key = runningKey(line.text, atTop(line, page));
        for (let other = Math.max(0, pageIndex - 4); other <= Math.min(pages.length - 1, pageIndex + 4); other++) {
          if (other !== pageIndex && keyed[other].has(key)) repeats++;
        }
        const letters = letterKey(line.text);
        if (!repeats && letters.length >= 6) {
          for (let other = Math.max(0, pageIndex - 4); other <= Math.min(pages.length - 1, pageIndex + 4); other++) {
            if (other !== pageIndex && letterKeys[other].some(key => dice(key, letters) >= 0.8)) repeats++;
          }
        }
        let inSequence = false;
        if (number && !PAGE_WORDS.test(text)) {
          for (let other = Math.max(0, pageIndex - 6); other <= Math.min(pages.length - 1, pageIndex + 6); other++) {
            if (other !== pageIndex && (offsets[other].has(`${number.kind}1:${number.value - pageIndex}`) || offsets[other].has(`${number.kind}2:${number.value - 2 * pageIndex}`))) inSequence = true;
          }
        }
        const numberOnly = PAGE_WORDS.test(text);
        // Set apart from the text by a wider gap than the lines have.
        const top = line.y > page.height / 2;
        const neighbour = page.lines[top ? index + 1 : index - 1];
        const gap = neighbour ? (top ? line.y - neighbour.y : neighbour.y - line.y) : Infinity;
        const apart = gap >= Math.max(line.height, neighbour?.height || 0) * 1.45;
        // A foot line with text set close below it is part of the notes
        // ("24 Ibid." on page after page), not a running foot.
        const below = top ? null : page.lines[index + 1];
        const inBlock = below && (line.y ?? 0) - (below.y ?? 0) < Math.max(line.height, below.height || 0) * 1.45 && !PAGE_WORDS.test(plain(below.text));
        const headSized = !body || line.height <= body * 1.6;
        if ((numberOnly && headSized) || (repeats >= 1 && small && apart && !inBlock && text.length <= 80) ||
            (inSequence && headSized && !inBlock && text.length <= 80 && (top || apart)) ||
            (top && repeats >= 2 && apart && letters.length >= 12 && headSized && text.length <= 80)) {
          furniture.add(index);
          // A running head that carries the same number page after page
          // ("Item 1", "Part I") names a section, not the page.
          let same = false;
          for (let other = Math.max(0, pageIndex - 2); other <= Math.min(pages.length - 1, pageIndex + 2); other++) {
            if (other !== pageIndex && exact[other].has(text)) same = true;
          }
          if (number && !same && !printed) {
            printed = number;
            leads = !numberOnly && /^\d/.test(text) && parseInt(text, 10) === number.value;
          }
          // A line that is only a number is the page number. A head that only
          // ends in one may be naming its section ("Item 2, 5" then "Item 6");
          // one that starts with it ("14 Introduction") is the page number.
          if (number && numberOnly && !bare) bare = number;
        }
      }
      return { furniture, printed: leads ? printed : bare || printed };
    });
  }

  // Book page labels, one per PDF page. Uses the PDF's own labels when they
  // say something, otherwise the printed numbers, filled in across pages
  // that print none (chapter openings) when the pages around them agree.
  function bookPageLabels(pdfLabels, printed) {
    const count = printed.length;
    if (Array.isArray(pdfLabels) && pdfLabels.length === count &&
        pdfLabels.some((label, index) => label && label !== String(index + 1))) {
      return pdfLabels.map((label, index) => label || String(index + 1));
    }
    const offsets = printed.map((number, index) => number ? { kind: number.kind, offset: number.value - index } : null);
    // A detected number counts only when a neighbour within 3 pages agrees.
    const agreed = offsets.map((entry, index) => {
      if (!entry) return null;
      for (let other = Math.max(0, index - 3); other <= Math.min(count - 1, index + 3); other++) {
        const near = offsets[other];
        if (other !== index && near && near.kind === entry.kind && near.offset === entry.offset) return entry;
      }
      return null;
    });
    const labels = new Array(count).fill(null);
    for (let index = 0; index < count; index++) {
      let before = null, after = null;
      for (let back = index; back >= 0 && index - back <= 12; back--) if (agreed[back]) { before = agreed[back]; break; }
      for (let ahead = index; ahead < count && ahead - index <= 12; ahead++) if (agreed[ahead]) { after = agreed[ahead]; break; }
      const entry = before && after
        ? (before.kind === after.kind && before.offset === after.offset ? before : null)
        : (before || after);
      if (!entry) continue;
      const value = index + entry.offset;
      if (value < 1) continue;
      labels[index] = entry.kind === "roman" ? toRoman(value) : String(value);
    }
    return labels;
  }

  // What the reader typed in "Go to page" → a PDF page index, or -1.
  function findBookPage(query, labels) {
    const wanted = String(query || "").trim().toLowerCase();
    if (!wanted) return -1;
    const exact = labels.findIndex(label => String(label || "").toLowerCase() === wanted);
    if (exact >= 0) return exact;
    const pdf = wanted.match(/^(?:pdf\s*)?#?(\d{1,5})$/);
    if (pdf && !labels.some(Boolean)) {
      const index = Number(pdf[1]) - 1;
      return index >= 0 && index < labels.length ? index : -1;
    }
    return -1;
  }

  /* ---------- Contents pages ---------- */

  const CONTENTS_WORDS = "table of contents|contents|תוכן(?: ה?עני?ינים)?|índice(?: general)?|contenido(?:s)?|sumario|sommaire|inhalt(?:sverzeichnis)?";
  const CONTENTS_TITLE = new RegExp(`^(?:${CONTENTS_WORDS})$`, "iu");
  const CONTENTS_PREFIX = new RegExp(`^(?:${CONTENTS_WORDS})\\s+(?=\\S)`, "iu");
  const TRAILING_NUMBER = /^(.*?\S)(?:\s*[.·…_]{2,}\s*|\s+)(\d{1,4}|[ivxlcdm]{1,8})$/iu;
  const LEADING_NUMBER = /^(\d{1,4}|[ivxlcdm]{1,8})(?:\s*[.·…_]{2,}\s*|\s+)(\S.*)$/iu;
  const isRtl = text => (text.match(/[֐-ࣿ]/g) || []).length > (text.match(/[A-Za-z]/g) || []).length;

  // "Chapter 3", "Psalm 23": a numbered title, not a title and its page.
  const NUMBERED_TITLE = /^(?:chapter|ch\.|part|book|section|psalm|lesson|unit|lecture|day|week|canto|surah?|article|act|scene|volume|vol\.|capítulo|parte|salmo|chapitre|partie|kapitel|teil|פרק|חלק|מזמור|שיעור)\s+(?:\d{1,3}|[ivxlc]{1,6})$/iu;

  // pageCount (optional): a contents page number never runs past the end of
  // the file, so "… September 30, 2025" is a title that wraps, not page 2025.
  function entryOf(text, pageCount) {
    const value = plain(text);
    // Hebrew contents often print the page number first in logical order.
    const trailing = value.match(TRAILING_NUMBER);
    const leading = value.match(LEADING_NUMBER);
    const pick = isRtl(value) && leading ? { title: leading[2], page: leading[1] }
      : trailing ? { title: trailing[1], page: trailing[2] }
        : leading && isRtl(value) ? { title: leading[2], page: leading[1] } : null;
    if (!pick) return null;
    const title = pick.title.replace(/[\s.·…_]+$/u, "").replace(/^[\s.·…_]+/u, "").trim();
    const number = parsePageNumber(pick.page);
    if (!/\p{L}/u.test(title) || !number) return null;
    if (pageCount && number.kind === "arabic" && number.value > pageCount) return null;
    return { title, page: pick.page };
  }

  // Does this page look like (part of) a table of contents?
  function isContentsPage(lines, previousWasContents = false, pageCount = 0) {
    const texts = (lines || []).map(line => plain(line.text)).filter(Boolean);
    if (!texts.length) return false;
    const titled = texts.slice(0, 4).some(text => CONTENTS_TITLE.test(text));
    const entries = texts.filter(text => entryOf(text, pageCount)).length;
    if (titled) return entries >= 2 || (texts.length >= 4 && contentsLines(texts.slice(1)) >= (texts.length - 1) * 0.8);
    if (entries >= 4 && entries >= texts.length * (previousWasContents ? 0.35 : 0.5)) return true;
    // An ebook's contents often print no page numbers: a second page of short
    // chapter lines right after a contents page still belongs to it.
    const average = texts.join("").length / texts.length;
    return previousWasContents && texts.length >= 3 && average <= 46 && contentsLines(texts) >= texts.length * 0.85;
  }

  // Lines that read like contents entries: numbered, a chapter word, or short.
  const CHAPTER_START = /^(?:(?:part|chapter|book|section|appendix|epilogue|prologue|introduction|preface|foreword|afterword|conclusion|notes|index|bibliography|acknowledg\p{L}*|glossary|capítulo|parte|apéndice|chapitre|kapitel)\b|פרק|חלק|מבוא|הקדמה|פתיחה|סיכום|נספח|מפתח|\d{1,3}[.:)]?\s|[ivxlc]{1,6}[.:)]\s)/iu;
  // A short line counts only if it starts like a title (a capital, a digit,
  // or a script with no case such as Hebrew) and does not run on (a comma or
  // hyphen at the end): short lines of prose start in lower case.
  const titleLike = text => text.length <= 48 && /^[\p{Lu}\p{N}\p{Lo}"“‘'(]/u.test(text) && !/[,;\-–]$/.test(text);
  // A row of a table of figures ("Total revenue 77,673 65,585", "Basic $ 3.73")
  // is short and starts with a capital, but it is no contents line.
  const TABLE_ROW = /[$€£¥₪]\s?\(?\d|\d,\d{3}|\(\d[\d,.]*\)%?$|\d\.\d+%?\s+\d+\.\d+%?$/u;
  const contentsLines = texts => texts.filter(text => !TABLE_ROW.test(text) && (entryOf(text) || CHAPTER_START.test(text) || titleLike(text))).length;

  // Entries of a contents page: [{ title, page, level }]. A title that wraps
  // onto two lines is joined with the line that carries its number.
  // A back-of-book index looks like a contents page (titles with page
  // numbers) but its numbers jump around and come in comma lists. Its
  // entries are links, never chapters.
  function isIndexList(entries) {
    const numbered = entries.filter(entry => !entry.group && entry.page);
    if (numbered.length < 6) return false;
    const lists = numbered.filter(entry => /(?<!\d)\d{1,3}\s*[,;]\s*(?:\d{1,3}\s*[,;]?\s*)?$/u.test(entry.title)).length;
    if (lists >= numbered.length * 0.3) return true;
    const pages = numbered.map(entry => parseInt(entry.page, 10)).filter(Number.isFinite);
    let down = 0;
    for (let i = 1; i < pages.length; i++) if (pages[i] < pages[i - 1]) down++;
    return pages.length >= 6 && down > (pages.length - 1) * 0.3;
  }

  function parseContents(lines, pageCount = 0) {
    const numbered = parseNumberedContents(lines, pageCount);
    return numbered.filter(entry => !entry.group).length >= 2 ? numbered : parseUnnumberedContents(lines);
  }

  // Contents with no page numbers (most ebooks): one entry per line, a line
  // that starts in lower case continues the title above. The viewer links
  // each one by its title (PDF outline, then chapter titles).
  function parseUnnumberedContents(lines) {
    const usable = (lines || []).filter(line => plain(line.text));
    const left = Math.min(...usable.map(line => line.x || 0));
    const entries = [];
    for (const line of usable) {
      const text = plain(line.text);
      if (CONTENTS_TITLE.test(text) || /^(?:page|עמוד|página)$/iu.test(text) || !/\p{L}/u.test(text) || text.length > 160) continue;
      const last = entries[entries.length - 1];
      if (last && /^\p{Ll}/u.test(text) && !/[.:!?]$/.test(last.title)) { last.title = `${last.title} ${text}`; continue; }
      // A "Part" line heads its chapters, however it is indented.
      const part = /^(?:part|book|parte|partie|teil)\b|^חלק/iu.test(text);
      const level = !part && (line.x || 0) - left > (line.height || 10) * 1.2 ? 1 : 0;
      entries.push({ title: text.replace(CONTENTS_PREFIX, ""), page: null, level, part });
    }
    return entries;
  }

  // Page numbers run up a contents list. Of the lines that end in a number,
  // keep the longest run that never goes down (front-matter roman numbers
  // aside). Another line is a title that ends in a number and joins the line
  // below when that one carries it on (starts in lower case); otherwise it is
  // an entry whose number was misprinted, found by its title instead. A list
  // that mostly does not run up (a back-of-book index, in order of its
  // words) is left as it is.
  function orderedEntries(found, texts) {
    const arabic = found.map((entry, index) => ({ entry, index }))
      .filter(item => item.entry && parsePageNumber(item.entry.page).kind === "arabic");
    const best = arabic.map(() => 1);
    const back = arabic.map(() => -1);
    arabic.forEach((item, i) => {
      for (let j = 0; j < i; j++) {
        if (parsePageNumber(arabic[j].entry.page).value <= parsePageNumber(item.entry.page).value && best[j] + 1 > best[i]) {
          best[i] = best[j] + 1;
          back[i] = j;
        }
      }
    });
    const longest = Math.max(0, ...best);
    if (longest < arabic.length * 0.75) return found;
    const keep = new Set();
    let at = best.indexOf(longest);
    while (at >= 0) { keep.add(arabic[at].index); at = back[at]; }
    return found.map((entry, index) => {
      if (!entry || parsePageNumber(entry.page).kind !== "arabic" || keep.has(index)) return entry;
      return /^\p{Ll}/u.test(texts[index + 1] || "") ? null : { ...entry, page: null };
    });
  }

  // A line that opens a contents entry of its own ("Item 2.", "a) …",
  // "Chapter 3", "PART II", "4. …"): never the tail of the line above.
  const ENTRY_START = /^(?:item\s+\d|[a-z]\)\s|\([a-z\d]{1,3}\)\s)/iu;
  const PART_LINE = /^(?:part|book|parte|partie|teil)\b|^חלק/iu;

  // Does line b carry on the title of line a (a title that wraps)? Not when
  // b opens an entry of its own, a is a part header, or a wider gap than the
  // list's tightest one (a wrap) sits between them.
  function continuesTitle(a, b, wrapGap) {
    const before = plain(a.text), after = plain(b.text);
    if (CHAPTER_START.test(after) || ENTRY_START.test(after) || PART_LINE.test(before)) return false;
    const gap = (a.y ?? 0) - (b.y ?? 0);
    if (wrapGap > 0 && gap > wrapGap * 1.6) return false;
    return true;
  }

  function parseNumberedContents(lines, pageCount = 0) {
    const entries = [];
    let pending = [];
    const usable = (lines || []).filter(line => plain(line.text));
    const left = Math.min(...usable.map(line => line.x));
    const texts = usable.map(line => plain(line.text));
    // The tightest gap between lines: a title that wraps.
    const gaps = [];
    for (let index = 1; index < usable.length; index++) {
      const gap = (usable[index - 1].y ?? 0) - (usable[index].y ?? 0);
      if (gap > (usable[index].height || 10) * 0.5) gaps.push(gap);
    }
    const wrapGap = gaps.length >= 3 ? Math.min(...gaps) : 0;
    let found = texts.map(text => CONTENTS_TITLE.test(text) ? null : entryOf(text, pageCount));
    // "Chapter 3" over "The Title …… 45" heads that entry. When every numbered
    // line is like "Chapter 3", the list has no page numbers at all.
    const numberedTitle = found.map((entry, index) => Boolean(entry) && NUMBERED_TITLE.test(texts[index]));
    const allNumberedTitles = found.every((entry, index) => !entry || numberedTitle[index]);
    found = found.map((entry, index) => {
      if (!entry || !numberedTitle[index]) return entry;
      const next = found.slice(index + 1).findIndex(Boolean);
      return allNumberedTitles || (next >= 0 && !numberedTitle[index + 1 + next]) ? null : entry;
    });
    found = orderedEntries(found, texts);
    // A heading line with no page ("PART II. OTHER INFORMATION") lined up with
    // the entries, in their size, is a group label; a centred or larger page
    // title above the list is not.
    const starts = usable.filter((line, position) => found[position]);
    const aligned = line => starts.some(entry => (line.height || 0) <= (entry.height || 0) * 1.15 && (isRtl(plain(line.text))
      ? Math.abs((entry.xEnd ?? 0) - (line.xEnd ?? 0)) <= 3
      : Math.abs((entry.x ?? 0) - (line.x ?? 0)) <= 3));
    // Indent tiers: the list's own steps of indentation. A third step
    // ("a) Balance Sheets" under "Item 1" under "PART I") is level 2, so it
    // stays inside its chapter.
    const tiers = [];
    for (const line of starts.filter(line => !isRtl(plain(line.text))).map(line => Math.max(0, (line.x ?? 0) - left)).sort((a, b) => a - b)) {
      if (!tiers.length || line - tiers[tiers.length - 1] > 12) tiers.push(line);
    }
    const levelOf = line => {
      const indent = Math.max(0, (line.x ?? 0) - left);
      if (!(indent > (line.height || 10) * 1.2)) return 0;
      const tier = tiers.filter(step => step <= indent + 6).length - 1;
      return tier >= 2 && tiers[1] > (line.height || 10) * 1.2 ? 2 : 1;
    };
    for (const [position, line] of usable.entries()) {
      const text = texts[position];
      if (CONTENTS_TITLE.test(text)) { pending = []; continue; }
      const entry = found[position];
      if (entry) {
        // Only the lines that wrap into this one join its title; the ones
        // before them stand alone.
        let from = pending.length;
        while (from > 0 && continuesTitle(pending[from - 1], pending[from] || line, wrapGap)) from--;
        for (const alone of pending.slice(0, from)) {
          // A part header ("Part Two", "חלק ב") is a label even when it is
          // set larger or further out than the entries.
          const part = PART_LINE.test(plain(alone.text));
          if (!part && !aligned(alone)) continue;
          const title = plain(alone.text).replace(CONTENTS_PREFIX, "").replace(/[\s.·…_]{3,}$/u, "");
          entries.push({ title, page: null, level: part ? 0 : levelOf(alone), group: true, nextPage: entry.page });
        }
        pending = pending.slice(from);
        const title = [...pending.map(part => plain(part.text)), entry.title].join(" ")
          .replace(/-\s(?=\p{Ll})/gu, "").replace(CONTENTS_PREFIX, "");
        const start = pending[0] || line;
        const level = levelOf({ x: start.x, height: line.height });
        // "Part One ....... Chapter 1" on one line: a part heading, then its first chapter.
        const parts = title.split(/\s*(?:\.{4,}|…{2,})\s*/u).filter(Boolean);
        if (parts.length === 2) {
          entries.push({ title: parts[0], page: entry.page, level: 0 });
          entries.push({ title: parts[1], page: entry.page, level: 1 });
        } else entries.push({ title, page: entry.page, level });
        pending = [];
      } else if (text.length <= 160 && !/^(?:page|עמוד|página)$/iu.test(text)) {
        pending.push(line);
        if (pending.length > 4) pending.shift();
      }
    }
    // The last entry's number runs past the end of the file: keep the entry,
    // found by its title.
    const last = pending[pending.length - 1];
    if (last && entryOf(last.text)) {
      entries.push({ title: pending.map(part => entryOf(part.text)?.title || plain(part.text)).join(" ").replace(CONTENTS_PREFIX, ""), page: null, level: Math.max(0, pending[0].x - left) > (last.height || 10) * 1.2 ? 1 : 0 });
    }
    return entries;
  }

  /* ---------- Front matter ---------- */

  // The copyright page and its kin: set small, never read aloud.
  const FINE_PRINT = [
    /©|\(c\)\s*\d{4}|\bcopyright\b|derechos de autor|זכויות היוצרים/iu,
    /all rights reserved|todos los derechos reservados|tous droits réservés|כל הזכויות שמורות/iu,
    /\bISBN\b|\bISSN\b|מסת["״]?ב|דאנאקוד/iu,
    /library of congress|cataloging.in.publication|cataloguing.in.publication|british library|\bCIP\b|catalog record/iu,
    /printed (?:and bound )?in|impreso en|imprimé en|נדפס ב|הודפס ב/iu,
    /\bfirst (?:edition|published|printing)|\b(?:second|revised) edition|primera edición|מהדורה (?:ראשונה|שניה|שנייה)|\b10 9 8 7 6 5 4 3 2 1\b|\b1 3 5 7 9 10 8 6 4 2\b|\b2 4 6 8 9 7 5 3 1\b/iu,
    /\bpublished (?:by|in)\b|\bpublishers?\b|הוצאה לאור|הוצאת|editorial|www\.|https?:\/\//iu,
    /no part of this (?:book|publication)|without (?:the )?(?:prior )?(?:written )?permission|אין להעתיק|לשכפל|cover (?:design|image|art|photo)|עיצוב עטיפה/iu
  ];
  function finePrintScore(texts) {
    const joined = (texts || []).map(plain).join(" ");
    return FINE_PRINT.filter(pattern => pattern.test(joined)).length;
  }
  function isFinePrint(texts) {
    const joined = (texts || []).map(plain).join(" ");
    if (joined.length < 40) return false;
    const score = finePrintScore(texts);
    return score >= 3 || (score >= 2 && /©|copyright|all rights reserved|כל הזכויות/iu.test(joined));
  }

  // A half-title repeats the title page that follows: the earlier one's
  // words are all at the start of, or inside, the later one.
  const wordsKey = text => plain(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  function repeatsTitle(earlier, later) {
    const a = wordsKey(earlier), b = wordsKey(later);
    return a.length >= 4 && a.length <= 160 && b.length >= a.length && b.includes(a);
  }

  /* ---------- Footnotes ---------- */

  // Note labels: a number, or a symbol (* † ‡ § ¶, sometimes doubled).
  const SYMBOL_LABEL = /^[*†‡§¶]{1,3}$/u;
  // Marker brackets (private-use characters) opened up into plain text.
  const unwrap = text => String(text || "").replace(/\uE000([^\uE001]*)\uE001/gu, " $1 ").replace(/\s+/g, " ").trim();
  const NOTE_LINE = /^\uE000|^(?:\d{1,3}[.)]?\s+|[*†‡§¶]{1,3}[.)]?\s*)\S/u;

  // The notes at the foot of a page: smaller lines at the bottom, the first
  // starting with a marker. Returns the index of the first note line, or -1.
  function footnoteStart(lines, body, pageHeight) {
    if (!body || !lines?.length) return -1;
    let start = -1;
    for (let index = lines.length - 1; index >= 1; index--) {
      const line = lines[index];
      if (line.height >= body * 0.93 || line.y > pageHeight * 0.6) break;
      if (NOTE_LINE.test(line.text)) start = index;
    }
    // Body text has to sit above the notes.
    if (start > 0 && !lines.slice(0, start).some(line => line.height >= body * 0.93)) return -1;
    // Small lines right above the first labelled note, the topmost starting
    // where that note starts: a note whose label OCR lost ("™Barocas").
    if (start > 0) {
      let top = start;
      for (let index = start - 1; index >= 1 && start - index <= 6; index--) {
        if (lines[index].height >= body * 0.93 || lines[index].y > pageHeight * 0.6) break;
        top = index;
      }
      if (top < start && Math.abs((lines[top].x ?? 0) - (lines[start].x ?? 0)) <= 3) start = top;
    }
    return start;
  }

  // A key of symbol notes ("* deceased; † Nobel Laureate"): a small line in
  // the lower half of the page that starts with a symbol, with nothing set
  // larger below it. PDFs often list it first, so its place in the text
  // order says nothing. → indexes of the key lines.
  function symbolKeyLines(lines, body, pageHeight) {
    if (!body || !lines?.length) return [];
    const keys = [];
    lines.forEach((line, index) => {
      const text = unwrap(line.text);
      if (text.length > 160 || line.height >= body * 0.93 || (pageHeight && line.y > pageHeight * 0.5)) return;
      if (!/^[*†‡§¶]{1,3}\s*\p{L}/u.test(text)) return;
      if (lines.some(other => other.y < line.y - 1 && other.height > line.height * 1.05)) return;
      keys.push(index);
    });
    return keys;
  }

  // Note lines → [{ label, text }]. A line that holds several symbol notes
  // ("* deceased; † Nobel Laureate") gives one note each. A note whose label
  // was lost (scans read by OCR) starts after a wider line gap or with an
  // indented first line.
  // A note label OCR misread ("2s", "S4"): read as digits when every letter
  // is one that looks like a digit; "" when it cannot be read.
  const DIGIT_LOOK = { S: "5", s: "5", O: "0", o: "0", I: "1", l: "1", B: "8" };
  function readLabel(token) {
    if (/^\d+$/.test(token)) return token;
    if (!/\d/.test(token)) return "";
    const digits = [...token].map(char => /\d/.test(char) ? char : DIGIT_LOOK[char] || "?").join("");
    return /^\d+$/.test(digits) ? digits : "";
  }

  function splitNotes(lines) {
    const notes = [];
    let usable = (lines || []).filter(line => String(line.text || "").trim());
    const ownLabel = new Map();
    // A label set apart on its own small raised line ("2s" over "Minutes of
    // …") belongs to the line it sits on.
    usable = usable.flatMap((line, index) => {
      const next = usable[index + 1];
      const token = unwrap(line.text);
      if (!next || !/^\S{1,3}$/u.test(token) || !(line.height <= (next.height || 0) * 0.8)) return [line];
      const rise = (line.y ?? 0) - (next.y ?? 0);
      if (!(rise > 0 && rise < (next.height || 10) * 1.2 && (line.x ?? 0) <= (next.x ?? 0) + 1 && (line.xEnd ?? line.x ?? 0) <= (next.x ?? 0) + 3)) return [line];
      ownLabel.set(next, readLabel(token));
      return [];
    });
    const gaps = [];
    for (let index = 1; index < usable.length; index++) {
      const gap = (usable[index - 1].y ?? 0) - (usable[index].y ?? 0);
      if (gap > 0) gaps.push(gap);
    }
    gaps.sort((a, b) => a - b);
    const usual = gaps.length >= 2 ? gaps[Math.floor((gaps.length - 1) / 2)] : 0;
    // A note's first line is indented; the lines that carry it on are not.
    // Right-to-left notes indent from the right edge, and their short last
    // line ends short on the left, which is not an indent.
    const left = Math.min(...usable.map(line => line.x ?? 0));
    const right = Math.max(...usable.map(line => line.xEnd ?? -Infinity));
    const rightToLeft = line => {
      const text = String(line.text || "");
      return Number.isFinite(right) && line.xEnd != null &&
        (text.match(/[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/gu) || []).length > (text.match(/[A-Za-z]/g) || []).length;
    };
    usable.forEach((line, index) => {
      const text = String(line.text || "").trim();
      const symbolKey = unwrap(text);
      if (/^[*†‡§¶]{1,3}\s*\p{L}/u.test(symbolKey)) {
        for (const part of symbolKey.split(/[;,]\s*(?=[*†‡§¶]{1,3}\s*\p{L})|\s{2,}(?=[*†‡§¶])/u)) {
          const match = part.match(/^([*†‡§¶]{1,3})\s*(\S.*)$/u);
          if (match) notes.push({ label: match[1], text: plain(match[2]).replace(/[;,]$/, "") });
        }
        return;
      }
      const raised = text.match(/^\uE000([^\uE001]*)\uE001\s*(.*)$/u);
      let match = raised || text.match(/^(\d{1,3}|[*†‡§¶]{1,3})[.)]?\s+(\S.*)$/u);
      const gap = index > 0 ? (usable[index - 1].y ?? 0) - (line.y ?? 0) : 0;
      const indent = rightToLeft(line) ? right - line.xEnd : (line.x ?? left) - left;
      const indented = indent >= Math.max(4, (line.height || 10) * 0.6);
      const newNote = usable.length >= 3 && /^[\p{Lu}\p{N}"“‘'(]/u.test(plain(text)) &&
        ((usual > 0 && gap > usual * 1.25) || indented);
      // "188) and 25, 1921" or "310. For later …": a number that starts a
      // line carried on (not indented, out of the run of labels) is text.
      const last = [...notes].reverse().find(note => /^\d+$/.test(note.label));
      if (match && !raised && last && !indented && !(usual > 0 && gap > usual * 1.25) && /^\d+$/.test(match[1])) {
        const number = Number(match[1]);
        if (number <= Number(last.label) || number > Number(last.label) + 20) match = null;
      }
      if (ownLabel.has(line)) notes.push({ label: ownLabel.get(line), text: plain(text) });
      else if (match) notes.push({ label: match[1], text: plain(match[2]) });
      else if (notes.length && !newNote) notes[notes.length - 1].text = joinLine(notes[notes.length - 1].text, plain(text));
      else notes.push({ label: "", text: plain(text) });
    });
    // A label with no words after it is not a note.
    return notes.filter(note => note.text);
  }

  // Which note on the page each marker points to: by label first; then a
  // marker whose label no note carries takes the one unclaimed note between
  // its neighbours' notes (OCR misreads a "6" as "8", or loses it). → note
  // index per marker, -1 when there is none.
  function matchNotes(markerLabels, notes) {
    const labels = markerLabels || [];
    const claimed = new Set();
    const match = labels.map(label => {
      // A symbol note ("* deceased") serves every marker with its symbol.
      const symbol = SYMBOL_LABEL.test(String(label));
      const index = (notes || []).findIndex((note, position) => (symbol || !claimed.has(position)) && note.label === String(label));
      if (index >= 0 && !symbol) claimed.add(index);
      return index;
    });
    // Only a number or a symbol takes a note by its place: a lone raised
    // letter in a page of numbered notes is a speck the scan picked up.
    const byPlace = label => /\d/.test(label) || SYMBOL_LABEL.test(label);
    let position = 0;
    while (position < labels.length) {
      if (match[position] >= 0 || !byPlace(String(labels[position]))) { position++; continue; }
      let end = position;
      const run = [];
      while (end < labels.length && match[end] < 0) {
        if (byPlace(String(labels[end]))) run.push(end);
        end++;
      }
      let low = -1;
      for (let back = position - 1; back >= 0; back--) if (match[back] >= 0) { low = match[back]; break; }
      const high = end < labels.length ? match[end] : (notes || []).length;
      const free = [];
      for (let index = low + 1; index < high; index++) if (!claimed.has(index)) free.push(index);
      if (free.length === run.length) free.forEach((index, offset) => { match[run[offset]] = index; claimed.add(index); });
      position = end;
    }
    return match;
  }

  // On a page with symbol notes, a symbol printed right after a word
  // ("Hayek* †") is a marker even when it is not raised.
  function markSymbolRefs(text, labels) {
    const wanted = new Set(labels || []);
    if (!wanted.size) return text;
    // "Name*†" is two markers when the key has "*" and "†" but not "*†".
    const longest = [...wanted].sort((a, b) => b.length - a.length);
    const split = run => {
      const parts = [];
      for (let at = 0; at < run.length;) {
        const label = longest.find(item => run.startsWith(item, at));
        if (!label) return null;
        parts.push(label);
        at += label.length;
      }
      return parts;
    };
    text = String(text).replace(/([\p{L}\p{N}.,;:)\]”’"\uE001])(\s?)([*†‡§¶]{1,3})(?=$|[\s,.;:)\]])/gu, (all, before, space, symbol) => {
      const parts = split(symbol);
      if (!parts || (space && before !== "\uE001")) return all;
      return `${before}${space}${parts.map(part => `\uE000${part}\uE001`).join("")}`;
    });
    // "Hayek* †": a second symbol after a marker and a space.
    let previous;
    do {
      previous = text;
      text = text.replace(/(\uE001)(\s?)([*†‡§¶]{1,3})(?=$|[\s,.;:)\]])/u, (all, close, space, symbol) =>
        wanted.has(symbol) ? `${close}${space}\uE000${symbol}\uE001` : all);
    } while (text !== previous);
    return text;
  }

  function joinLine(before, after) {
    if (/\p{L}-$/u.test(before) && /^\p{Ll}/u.test(after)) return before.slice(0, -1) + after;
    return `${before} ${after}`.trim();
  }

  /* ---------- Endnotes ---------- */

  // The back-of-book notes section, as blocks of text in reading order
  // ([{ text }]), → [{ heading, notes: [{ label, text, block }] }]. Numbering
  // usually restarts at 1 under each chapter's heading ("Introduction",
  // "Chapter 1"); a heading may share its block with the first note.
  const NOTE_START = /(\d{1,3})\.\s+(?=\S)/g;
  const ENDS_SENTENCE = /[.)\]”"’]\s*$/u;
  const HEADING_TAIL = /[.)\]”"’]\s+(\p{Lu}[^.]{0,58}?|\d{1,2}\.?\s+\p{Lu}[^.]{0,50}?)\s*$/u;
  const looksLikeHeading = text => text.length > 0 && text.length <= 60 && !/[.,;:]$/.test(text) && /^[\p{Lu}\p{N}\p{Lo}]/u.test(text);

  function parseEndnotes(blocks) {
    const groups = [];
    let note = null, pendingHeading = "";
    const add = text => { if (note && text.trim()) note.text = joinLine(note.text, text.trim()); };
    const list = blocks || [];
    list.forEach((block, blockIndex) => {
      const text = plain(block.text);
      if (!text) return;
      // A chapter heading in the notes ("1. The First Chapter"): set as a
      // heading, or a short title line with the next block starting at "1.".
      const next = plain(list[blockIndex + 1]?.text);
      if ((block.heading && text.length <= 120) ||
          (/^\d{1,3}[.:]?\s+\p{Lu}/u.test(text) && looksLikeHeading(text) && /^1\.\s/.test(next))) {
        if (pendingHeading) add(pendingHeading);
        pendingHeading = text;
        return;
      }
      let last = 0;
      for (const match of text.matchAll(NOTE_START)) {
        const at = match.index;
        if (at > 0 && !/\s/.test(text[at - 1])) continue;
        const number = Number(match[1]);
        const prefix = text.slice(last, at);
        const trimmed = prefix.trim();
        const atStart = last === 0 && !trimmed;
        let heading = null;
        if (number === 1) {
          if (atStart) heading = pendingHeading;
          else if (last === 0 && looksLikeHeading(trimmed) && !/[.!?”]\s/u.test(trimmed)) heading = trimmed;
          else {
            const tail = prefix.match(HEADING_TAIL);
            if (tail) heading = tail[1].trim();
          }
        }
        // The next number after a sentence end, or after a citation that
        // ends in a page number ("p. 489 11. Havel, ...").
        const continues = note && number === Number(note.label) + 1 &&
          (atStart || ENDS_SENTENCE.test(prefix) || (/\d\s+$/.test(prefix) && /^\p{Lu}/u.test(text.slice(at + match[0].length))));
        if (heading === null && !continues && !(number === 1 && !note && atStart)) continue;
        if (heading !== null) {
          add(trimmed && trimmed !== heading ? prefix.slice(0, prefix.lastIndexOf(heading)) : "");
          groups.push({ heading: heading || "", notes: [] });
        } else {
          if (pendingHeading) add(pendingHeading);
          add(prefix);
          if (!groups.length) groups.push({ heading: "", notes: [] });
        }
        pendingHeading = "";
        note = { label: String(number), text: "", block: blockIndex };
        groups[groups.length - 1].notes.push(note);
        last = at + match[0].length;
      }
      const rest = text.slice(last);
      if (last === 0 && looksLikeHeading(rest.trim())) {
        if (pendingHeading) add(pendingHeading);
        pendingHeading = rest.trim();
      } else {
        if (last === 0 && pendingHeading) { add(pendingHeading); pendingHeading = ""; }
        add(rest);
      }
    });
    return groups.filter(group => group.notes.length);
  }

  // Does a notes heading ("Chapter 1", "Introduction") name this section
  // ("1. Greenberg, Hartman, Sacks", "Introduction")?
  function sameSection(heading, title) {
    const clean = value => plain(value).toLowerCase().replace(/[“”"'’]/g, "");
    const h = clean(heading), t = clean(title);
    if (!h || !t) return false;
    const number = value => /^\d+$/.test(value) ? Number(value) : fromRoman(value);
    const hn = h.match(/^(?:chapter|ch\.?|part|פרק|capítulo|cap\.?)\s*(\d{1,3}|[ivxlc]{1,7})\b/u) || h.match(/^(\d{1,3})\.?$/);
    const tn = t.match(/^(?:(?:chapter|ch\.?|part|פרק|capítulo|cap\.?)\s*)?(\d{1,3}|[ivxlc]{1,7})(?:[.:]|\s|$)/u);
    if (hn) return !!tn && number(hn[1]) !== null && number(hn[1]) === number(tn[1]);
    // "1. The First Chapter" names "1: The First Chapter" or "Chapter 1",
    // but not "1. Another Title".
    const hw = h.match(/^(\d{1,3})[.:]\s+(\p{L}.*)$/u);
    if (hw) {
      if (!tn || Number(hw[1]) !== number(tn[1])) return false;
      const key = value => value.replace(/[^\p{L}\p{N}]+/gu, "");
      const words = key(t.slice(tn[0].length)).replace(/^(?:chapter|ch|part)\d+/u, "");
      const want = key(hw[2]);
      if (!words) return true;
      const length = Math.min(words.length, want.length, 12);
      return words.slice(0, length) === want.slice(0, length);
    }
    return t === h || t.startsWith(`${h} `) || t.startsWith(`${h}:`) || h.startsWith(`${t} `) || h.startsWith(`${t}:`);
  }

  // Which run of note numbers each marker belongs to: a new run starts when
  // the numbering goes back (each chapter starts again at 1).
  function markerRuns(labels) {
    let run = -1, previous = Infinity;
    return (labels || []).map(label => {
      const number = Number(label);
      if (!Number.isFinite(number)) return Math.max(run, 0);
      if (number <= previous) run++;
      previous = number;
      return run;
    });
  }

  // The endnote a marker points to: by the section it sits in (named in the
  // notes), else by its run of numbers. → { group, note } or null.
  // section may be a list, most specific first ("1: A Chapter", then the
  // "Part One" it sits in): the first one the notes name decides.
  function resolveEndnote(label, section, run, groups) {
    const find = group => group?.notes.find(note => note.label === String(label));
    for (const title of [].concat(section || [])) {
      if (!title) continue;
      const named = groups.find(group => sameSection(group.heading, title));
      if (named) {
        const note = find(named);
        return note ? { group: named, note } : null;
      }
    }
    const byRun = groups[run];
    const note = find(byRun);
    return note ? { group: byRun, note } : null;
  }

  /* ---------- Page kinds ---------- */

  // "blank": nothing to read; "title": a few short lines, set large or
  // centred (half-title, title page, part opening); "body" otherwise.
  function pageKind(lines, page, body) {
    const texts = (lines || []).map(line => plain(line.text)).filter(Boolean);
    const chars = texts.join("").replace(/\s/g, "").length;
    if (!texts.length || chars < 3) return "blank";
    if (texts.length > 9 || chars > 420) return "body";
    const large = body && lines.some(line => line.height >= body * 1.45);
    const centred = page?.width && lines.every(line => {
      if (line.xEnd == null) return false;
      const middle = (line.x + line.xEnd) / 2;
      return Math.abs(middle - page.width / 2) < page.width * 0.08;
    }) && lines.some(line => line.xEnd - line.x < page.width * 0.5);
    return large || centred ? "title" : "body";
  }

  // How a block is shown: "chapter" (much larger than body), "heading", or "text".
  // Reads like a title: most words capitalised (small joining words aside)
  // and mostly letters. Scripts without case (Hebrew, Arabic) only need the
  // letters.
  const JOINERS = new Set(["a", "an", "and", "the", "of", "in", "on", "to", "for", "by", "with", "at", "from", "or", "de", "la", "le", "et", "du", "des", "und", "der", "die", "das", "von", "y", "del"]);
  function readsAsTitle(value) {
    const text = plain(value);
    const letters = (text.match(/\p{L}/gu) || []).length;
    if (letters < 3 || letters < text.replace(/\s/g, "").length * 0.5) return false;
    const words = text.split(/\s+/).map(word => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter(word => /\p{L}/u.test(word));
    const cased = words.filter(word => /[\p{Lu}\p{Ll}]/u.test(word) && !JOINERS.has(word.toLowerCase()));
    if (!cased.length) return true;
    return cased.filter(word => /^\p{Lu}/u.test(word)).length / cased.length >= 0.75;
  }

  function blockKind(block, body) {
    const text = plain(block.text);
    if (body && !readsAsTitle(text)) return "text";
    // A heading never starts mid-sentence or runs on like prose: a note or
    // quotation set in a larger face is still text.
    if (!body || text.length > 160 || /[,;]$/.test(text) || /^[\p{Ll}]/u.test(text) || text.split(/\s+/).length > 20) return "text";
    if (block.size >= body * 1.6) return "chapter";
    if (block.size >= body * 1.18 && !/[.]$/.test(text)) return "heading";
    return "text";
  }

  // A picture's caption: the line just below it (or a labelled line just
  // above it). Labelled ("Figure 3", "Table 2", "איור 4") or, unlabelled,
  // short and set smaller than the body text. gap is in PDF points.
  const CAPTION_LABEL = /^(?:fig(?:ure)?s?\.?|tab(?:le)?\.?|map|plate|chart|diagram|graph|illustration|photo(?:graph)?|image|exhibit|source|איור|תמונה|מפה|טבלה|תרשים|גרף|figura|tabla|mapa|gráfico|grafico|ilustración|lámina|abb(?:ildung)?\.?|karte|tableau|carte)\s*[\dIVXLא-ת][\dIVXL.:\-–—)]*(?=\s|$|[.:\-–—])/iu;
  function isCaption(text, { gap = 0, size = 0, body = 0 } = {}) {
    const value = plain(text);
    if (!value || value.length > 400 || gap < -6 || gap > Math.max(40, size * 3)) return false;
    if (CAPTION_LABEL.test(value)) return true;
    return value.length <= 160 && gap <= Math.max(18, size * 1.6) && body > 0 && size > 0 && size <= body * 0.92;
  }

  // A caption line that is only its label: "2.", "Fig. 3", "Table IV:".
  function isCaptionLabel(text) {
    const value = plain(text);
    return value.length <= 16 && (/^[\dIVXLא-ת]{1,4}[.:)]?$/u.test(value) || CAPTION_LABEL.test(value) && !/\s\S+\s+\S/u.test(value));
  }

  // How wide to show a picture, in CSS: its printed width (points to CSS
  // pixels), never less than a readable minimum, never past the column.
  // A picture fills the text column, as in a printed book, but a tall one
  // is no taller than 80% of the window (its width follows from its shape)
  // and a small ornament (under 60 px as printed) keeps its own size.
  const FIGURE_SMALL = 60;
  const FIGURE_TALL = 0.8;
  function figureWidth(widthPoints, heightPoints) {
    const natural = Math.round(Math.max(0, widthPoints) * 96 / 72);
    if (natural < FIGURE_SMALL) return `${natural}px`;
    if (!(heightPoints > 0)) return "100%";
    const tallest = Math.round(FIGURE_TALL * 100 * (widthPoints / heightPoints) * 100) / 100;
    return `min(100%, ${tallest}vh)`;
  }

  // The width in CSS pixels that figureWidth comes to in this column and window.
  function figurePixels(widthPoints, heightPoints, column, windowHeight) {
    const natural = Math.round(Math.max(0, widthPoints) * 96 / 72);
    if (natural < FIGURE_SMALL) return natural;
    if (!(heightPoints > 0)) return column;
    return Math.min(column, FIGURE_TALL * windowHeight * (widthPoints / heightPoints));
  }

  /* ---------- Scanned pages: is the OCR text worth showing? ---------- */

  // How much of a page's text looks like OCR slips rather than words. Real
  // words, in any language, keep to one script and one case pattern; OCR of a
  // poor scan leaves marks real text never has:
  //   - a digit or a letter of another script inside a word ("גנ3", "c0me")
  //   - a symbol between two letters ("בי?ת") or junk glued on ("ספר•", "^ילד")
  //   - a Hebrew final letter inside a word, or a plain letter where the final
  //     one belongs ("ךלב", "ילדימ")
  //   - a Latin word whose case flips in the middle ("tHe")
  //   - a word broken into lone letters ("א מ ר")
  // Web and mail addresses and codes (a_b, x@y) are not counted at all.
  // Returns { words, odd, share } with share = odd / words (0 with no words);
  // `seen`, if given, collects the odd words.
  const HEB = "\\u05D0-\\u05EA";
  const LEADING = /^[\s"'“”„‘’«»‹›(\[{<¿¡*]+/u;
  // Closing marks, and a note number glued after them ("end.12", "word,3").
  const TRAILING = /([\s"'“”„‘’«»‹›)\]}>.,;:!?…*]+\d{0,3})+$/u;
  const JUNK = /[\^~|\\¦¬¤•■□▪●◆♦]/u;
  const INNER_ODD = /\p{L}\p{M}*[^\p{L}\p{M}\s'’׳״"\-–—־.\/&·()[\]]\p{L}/u;
  const HEB_FINAL_INSIDE = new RegExp(`[ךםןףץ][${HEB}]`, "u");
  const HEB_PLAIN_AT_END = new RegExp(`[${HEB}][כמנפצ]$`, "u");
  const HEB_LETTER = new RegExp(`[${HEB}]`, "u");
  const LATIN_LETTER = /[A-Za-z\u00C0-\u024F]/u;
  // Latin with digits that real text has: 2nd, 1730s, 10am, 5km, 12a, 236n2, A4, COVID-19.
  const LATIN_DIGIT_OK = /^(\d+(st|nd|rd|th|s|am|pm|km|kg|cm|mm|m|g|ml|lb|ft|in|bc|ad|ce|bce|[a-z]\d*)|[A-Z]+\d+[A-Z]?|\d+[A-Z])$/;
  const CASE_FLIP = /\p{Ll}\p{Lu}/u;
  // HarperCollins, PhD, McGraw, iPhone, eBay.
  const CASE_FLIP_OK = /^((\p{Lu}\p{Ll}*)+|\p{Ll}{1,2}\p{Lu}\p{Ll}['’\p{Ll}]+)$/u;
  const ONE_LETTER_WORD = /^[aAIOoyeuàáèéò]$/u;
  const NOT_A_WORD = /[@_]|:\/\/|^www\.|\.(com|org|net|edu|gov)\b/i;
  function ocrNoise(text, seen = null) {
    let words = 0, odd = 0;
    for (const token of plain(text).split(/\s+/)) {
      if (!/\p{L}/u.test(token) || NOT_A_WORD.test(token)) continue;
      words++;
      const core = token.replace(LEADING, "").replace(TRAILING, "");
      const hebrew = HEB_LETTER.test(core), latin = LATIN_LETTER.test(core), digit = /\d/.test(core);
      const abbreviation = /['’׳״"]/.test(core);
      const letters = [...core].filter(ch => /\p{L}/u.test(ch)).length;
      const label = /^[^\p{L}]*\p{L}[.)]/u.test(token);
      const bad = JUNK.test(token) ||
        (hebrew && (latin || digit)) ||
        INNER_ODD.test(core) ||
        (latin && digit && !core.split(/[-–]/).every(part => !/\d/.test(part) || LATIN_DIGIT_OK.test(part))) ||
        (hebrew && HEB_FINAL_INSIDE.test(core)) ||
        (hebrew && !abbreviation && HEB_PLAIN_AT_END.test(core)) ||
        (latin && CASE_FLIP.test(core) && !CASE_FLIP_OK.test(core)) ||
        // A lone letter: a broken word, unless it is a label or initial
        // ("א.", "b)", "J."), a numeral ("ה׳") or a one-letter word (a, I, y).
        (letters === 1 && !abbreviation && !digit && !label && !ONE_LETTER_WORD.test(core));
      if (bad) { odd++; seen?.push(token); }
    }
    return { words, odd, share: words ? odd / words : 0 };
  }

  // A scanned page: a picture covering most of the page is painted after
  // every visible piece of text, so the text the page has (its OCR layer) is
  // invisible or hidden under the picture. `boxes` are the page's pictures
  // with their place in the drawing order (`op`); `area` is the page's area.
  // A scan's text also lies on its picture: most of the page's text (by
  // letters, line centres; `lines` in the boxes' units) must fall inside it.
  // A book page with text above and below a big figure is not a scan.
  const SCAN_COVER = 0.55, SCAN_TEXT_INSIDE = 0.85;
  function textInside(box, lines) {
    let inside = 0, all = 0;
    for (const line of lines) {
      const size = String(line.text || "").trim().length;
      if (!size) continue;
      const x = line.xEnd != null ? (line.x + line.xEnd) / 2 : line.x;
      const y = line.y + (line.height || 0) / 2;
      all += size;
      if (x >= box.x1 - 2 && x <= box.x2 + 2 && y >= box.y1 - 2 && y <= box.y2 + 2) inside += size;
    }
    return all ? inside / all : 0;
  }
  // A scan of an open book: two printed pages side by side on one wide PDF
  // page, its text in both halves. Shown as two pictures, each as wide as
  // the reading column, instead of one picture with half-size text.
  function isSpread(width, height, lines = []) {
    if (!(width >= height * 1.2) || lines.length < 6) return false;
    const right = lines.filter(line => line.x >= width / 2).length;
    return right >= lines.length * 0.25 && lines.length - right >= lines.length * 0.25;
  }

  // Where the book proper starts when nothing labels it: the first body
  // page after the contents with a page's worth of prose, so a short note,
  // a stamp or an epigraph is passed over. pages: [{ kind, words }].
  function firstReadingPage(pages, after = -1, enough = 80) {
    const from = Math.max(0, after + 1);
    const full = pages.findIndex((page, index) => index >= from && page?.kind === "body" && page.words >= enough);
    if (full >= 0) return full;
    const any = pages.findIndex((page, index) => index >= from && page?.kind === "body");
    return any >= 0 ? any : 0;
  }

  function isScanPage(boxes, area, lastVisibleText, textOps, lines = null) {
    if (!(textOps > 0) || !(area > 0)) return false;
    return (boxes || []).some(box => (box.x2 - box.x1) * (box.y2 - box.y1) >= area * SCAN_COVER && box.op > lastVisibleText
      && (!lines || textInside(box, lines) >= SCAN_TEXT_INSIDE));
  }

  // Whether a scanned page shows its picture (poor OCR) or its text (good
  // OCR). The book's scans come from one OCR run, so the book's share of odd
  // words decides; a page that is far worse than that on its own (a table,
  // a smudged page) also shows its picture. `page` and `book` are ocrNoise
  // counts; a book sample under OCR_MIN_WORDS falls back to the page.
  const OCR_POOR_BOOK = 0.02;
  const OCR_POOR_PAGE = 0.06;
  const OCR_MIN_WORDS = 40;
  function poorOcr(page, book = null) {
    if (page?.words >= OCR_MIN_WORDS && page.odd / page.words >= OCR_POOR_PAGE) return true;
    const sample = book?.words >= OCR_MIN_WORDS ? book : page;
    return Boolean(sample?.words) && sample.odd / sample.words >= OCR_POOR_BOOK;
  }

  return {
    ocrNoise, isScanPage, isSpread, firstReadingPage, poorOcr,
    isCaption, isCaptionLabel, figureWidth, figurePixels,
    toRoman, fromRoman, parsePageNumber, printedNumber, bodySize, findFurniture, bookPageLabels, findBookPage,
    isContentsPage, parseContents, isIndexList, footnoteStart, splitNotes, symbolKeyLines, matchNotes, markSymbolRefs, SYMBOL_LABEL, parseEndnotes, sameSection, markerRuns, resolveEndnote,
    pageKind, blockKind, readsAsTitle, plain, isFinePrint, finePrintScore, repeatsTitle, parseUnnumberedContents
  };
});
