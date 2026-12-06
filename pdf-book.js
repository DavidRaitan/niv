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
  const runningKey = text => plain(text).toLowerCase().replace(/\d+/g, "#").replace(/\b[ivxlcdm]{1,8}\b/g, "#");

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
      // The first two and last two lines of the page.
      for (const index of new Set([0, 1, lines.length - 2, lines.length - 1])) {
        const line = lines[index];
        if (line && inBand(line, page) && plain(line.text).length <= 120) indexes.push(index);
      }
      return indexes;
    });
    const keyed = candidates.map((indexes, page) => new Set(indexes.map(index => runningKey(pages[page].lines[index].text))));
    return pages.map((page, pageIndex) => {
      const furniture = new Set();
      let printed = null;
      for (const index of candidates[pageIndex]) {
        const line = page.lines[index];
        const text = plain(line.text);
        const number = printedNumber(text);
        const small = !body || line.height <= body * 1.2;
        let repeats = 0;
        const key = runningKey(text);
        for (let other = Math.max(0, pageIndex - 4); other <= Math.min(pages.length - 1, pageIndex + 4); other++) {
          if (other !== pageIndex && keyed[other].has(key)) repeats++;
        }
        const numberOnly = PAGE_WORDS.test(text);
        // Set apart from the text by a wider gap than the lines have.
        const top = line.y > page.height / 2;
        const neighbour = page.lines[top ? index + 1 : index - 1];
        const gap = neighbour ? (top ? line.y - neighbour.y : neighbour.y - line.y) : Infinity;
        const apart = gap >= Math.max(line.height, neighbour?.height || 0) * 1.45;
        if ((numberOnly && (!body || line.height <= body * 1.6)) || (repeats >= 1 && small && apart && text.length <= 80)) {
          furniture.add(index);
          if (number && !printed) printed = number;
        }
      }
      return { furniture, printed };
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

  function entryOf(text) {
    const value = plain(text);
    // Hebrew contents often print the page number first in logical order.
    const trailing = value.match(TRAILING_NUMBER);
    const leading = value.match(LEADING_NUMBER);
    const pick = isRtl(value) && leading ? { title: leading[2], page: leading[1] }
      : trailing ? { title: trailing[1], page: trailing[2] }
        : leading && isRtl(value) ? { title: leading[2], page: leading[1] } : null;
    if (!pick) return null;
    const title = pick.title.replace(/[\s.·…_]+$/u, "").replace(/^[\s.·…_]+/u, "").trim();
    if (!/\p{L}/u.test(title) || !parsePageNumber(pick.page)) return null;
    return { title, page: pick.page };
  }

  // Does this page look like (part of) a table of contents?
  function isContentsPage(lines, previousWasContents = false) {
    const texts = (lines || []).map(line => plain(line.text)).filter(Boolean);
    if (!texts.length) return false;
    const titled = texts.slice(0, 4).some(text => CONTENTS_TITLE.test(text));
    const entries = texts.filter(text => entryOf(text)).length;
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
  const contentsLines = texts => texts.filter(text => entryOf(text) || CHAPTER_START.test(text) || titleLike(text)).length;

  // Entries of a contents page: [{ title, page, level }]. A title that wraps
  // onto two lines is joined with the line that carries its number.
  function parseContents(lines) {
    const numbered = parseNumberedContents(lines);
    return numbered.length >= 2 ? numbered : parseUnnumberedContents(lines);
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

  function parseNumberedContents(lines) {
    const entries = [];
    let pending = [];
    const usable = (lines || []).filter(line => plain(line.text));
    const left = Math.min(...usable.map(line => line.x));
    for (const line of usable) {
      const text = plain(line.text);
      if (CONTENTS_TITLE.test(text)) { pending = []; continue; }
      const entry = entryOf(text);
      if (entry) {
        const title = [...pending.map(part => plain(part.text)), entry.title].join(" ")
          .replace(/-\s(?=\p{Ll})/gu, "").replace(CONTENTS_PREFIX, "");
        const start = pending[0] || line;
        const indent = Math.max(0, start.x - left);
        const level = indent > (line.height || 10) * 1.2 ? 1 : 0;
        // "Part One ....... Chapter 1" on one line: a part heading, then its first chapter.
        const parts = title.split(/\s*(?:\.{4,}|…{2,})\s*/u).filter(Boolean);
        if (parts.length === 2) {
          entries.push({ title: parts[0], page: entry.page, level: 0 });
          entries.push({ title: parts[1], page: entry.page, level: 1 });
        } else entries.push({ title, page: entry.page, level });
        pending = [];
      } else if (text.length <= 160 && !/^(?:page|עמוד|página)$/iu.test(text)) {
        pending.push(line);
        if (pending.length > 3) pending.shift();
      }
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

  // The notes at the foot of a page: smaller lines at the bottom, the first
  // starting with a marker. Returns the index of the first note line, or -1.
  function footnoteStart(lines, body, pageHeight) {
    if (!body || !lines?.length) return -1;
    let start = -1;
    for (let index = lines.length - 1; index >= 1; index--) {
      const line = lines[index];
      if (line.height >= body * 0.93 || line.y > pageHeight * 0.6) break;
      if (/^|^(?:\d{1,3}|[*†‡])[.)]?\s+\S/u.test(line.text)) start = index;
    }
    // Body text has to sit above the notes.
    if (start > 0 && !lines.slice(0, start).some(line => line.height >= body * 0.93)) return -1;
    return start;
  }

  // Note lines → [{ label, text }].
  function splitNotes(lines) {
    const notes = [];
    for (const line of lines || []) {
      const text = String(line.text || "").trim();
      const match = text.match(/^([^]*)\s*(.*)$/u) || text.match(/^(\d{1,3}|[*†‡]+)[.)]?\s+(\S.*)$/u);
      if (match) notes.push({ label: match[1], text: plain(match[2]) });
      else if (notes.length) notes[notes.length - 1].text = joinLine(notes[notes.length - 1].text, plain(text));
      else notes.push({ label: "", text: plain(text) });
    }
    return notes;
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
    (blocks || []).forEach((block, blockIndex) => {
      const text = plain(block.text);
      if (!text) return;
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
        const continues = note && number === Number(note.label) + 1 &&
          (atStart || ENDS_SENTENCE.test(prefix));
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
  function resolveEndnote(label, section, run, groups) {
    const find = group => group?.notes.find(note => note.label === String(label));
    if (section) {
      const named = groups.find(group => sameSection(group.heading, section));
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
  function blockKind(block, body) {
    const text = plain(block.text);
    if (!body || text.length > 160 || /[,;]$/.test(text)) return "text";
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
  function figureWidth(widthPoints) {
    const natural = Math.round(Math.max(0, widthPoints) * 96 / 72);
    return `clamp(min(100%, 300px), ${natural}px, 100%)`;
  }

  return {
    isCaption, isCaptionLabel, figureWidth,
    toRoman, fromRoman, parsePageNumber, printedNumber, bodySize, findFurniture, bookPageLabels, findBookPage,
    isContentsPage, parseContents, footnoteStart, splitNotes, parseEndnotes, sameSection, markerRuns, resolveEndnote,
    pageKind, blockKind, plain, isFinePrint, finePrintScore, repeatsTitle, parseUnnumberedContents
  };
});
