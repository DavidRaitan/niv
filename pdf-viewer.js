import * as pdfjs from "./vendor/pdfjs/pdf.min.mjs";

const extensionApi = globalThis.chrome;
pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;

const documentRoot = document.getElementById("niv-pdf-document");
const titleElement = document.getElementById("pdf-title");
const statusElement = document.getElementById("pdf-status");
const errorElement = document.getElementById("pdf-error");
const errorDetailElement = document.getElementById("pdf-error-detail");
const nativeViewerButton = document.getElementById("native-viewer");
const downloadButton = document.getElementById("download-pdf");

let pdfBytes = null;
let originalUrl = "";
let downloadUrl = "";

// Text repair lives in pdf-text.js, book structure in pdf-book.js (both
// classic scripts loaded first, and tested in Node).
const { normalizeFragment, textItemsToLines, linesToBlocks, joinAcrossPages, dropMarkerEchoes } = globalThis.NivPdfText;
const Book = globalThis.NivPdfBook;
const MARKERS = /([^]*)/g;

// Pages are read in order, a few ahead of what is shown: running headers are
// recognised by comparing a page with its neighbours.
const LOOKAHEAD = 4;
const PREFETCH = 4;

const book = {
  pdf: null,
  pages: [],          // { lines, width, height } per PDF page
  capsLines: [],      // { key, page } for each short ALL-CAPS line seen
  printed: [],        // page number printed on each page, if any
  sections: [],       // section.pdf-page per PDF page
  anchors: [],        // where each page starts in the text (a mark)
  titleStarts: new Map(), // contents page index → its title on the page before (found on click)
  pdfLabels: null,
  labels: [],
  body: 0,
  bodySample: [],
  rendered: 0,
  textVersion: 0,
  outline: [],
  contents: [],
  contentsIndex: -1,
  chapters: [],
  headings: [],       // section headings inside chapters, for the rail
  tops: [],           // short lines that open a page: where an unnumbered contents title is found
  wasContents: false,
  lastParagraph: null,
  pendingJump: -1,
  ocr: { words: 0, odd: 0 }, // odd-looking words in the book's text so far (Book.ocrNoise)
  done: false
};

// The rail, pill, menu, progress line, note popover and contents lists are
// shared with the file reader (reader-book.js).
const UI = globalThis.NivReaderBook;
const { create, ignored, isMostlyRtl } = UI;

function textChanged() {
  documentRoot.dataset.nivTextVersion = String(++book.textVersion);
}

/* ---------- Opening ---------- */

// The opening card (reader-theme.css): download progress while the PDF
// arrives, then the first pages being read; it fades out when one shows.
const opening = (() => {
  const root = document.getElementById("reader-loading");
  const fill = document.getElementById("reader-loading-fill");
  const note = document.getElementById("reader-loading-note");
  const heading = document.getElementById("reader-loading-title");
  const megabytes = bytes => (bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0);
  const show = (ratio, text) => {
    if (!root || root.hidden || root.classList.contains("is-done")) return;
    if (ratio == null) delete root.dataset.known;
    else {
      root.dataset.known = "";
      fill.style.setProperty("--progress", Math.max(0, Math.min(1, ratio)).toFixed(3));
    }
    if (text != null) note.textContent = text;
  };
  return {
    title(text) { if (heading) heading.textContent = text; },
    download(received, total) {
      show(total ? received / total : null, total && received <= total ? `Downloading · ${megabytes(received)} of ${megabytes(total)} MB` : `Downloading · ${megabytes(received)} MB`);
    },
    pages(ratio) { show(ratio, "Preparing the first pages…"); },
    done() {
      if (!root || root.hidden || root.classList.contains("is-done")) return;
      root.classList.add("is-done");
      setTimeout(() => { root.hidden = true; }, 320);
    }
  };
})();

function setDocumentState(state) {
  document.documentElement.dataset.nivDocumentState = state;
  if (state !== "loading") document.dispatchEvent(new CustomEvent("niv:document-ready"));
}

/* ---------- Text with note markers ---------- */

function appendText(element, text, pageIndex) {
  text = dropMarkerEchoes(text).replace(/\uFFFD/g, "");
  let last = 0;
  for (const match of text.matchAll(MARKERS)) {
    if (match.index > last) element.append(text.slice(last, match.index));
    const marker = UI.noteMarker(match[1], { page: String(pageIndex) });
    // A raised letter on a page whose notes carry no such label is a speck
    // the scan picked up, not a link.
    const notes = book.sections[pageIndex]?.nivNotes;
    if (notes?.length && /^\p{L}{1,3}$/u.test(match[1]) && !notes.some(note => note.label === match[1])) demoteMarker(marker);
    element.append(marker);
    last = match.index + match[0].length;
  }
  if (last < text.length) element.append(text.slice(last));
}

/* ---------- Page labels ---------- */

function labelFor(index) {
  return book.labels[index] || "";
}

// Pages with no printed number read stay blank once the book has printed
// numbers, so a PDF count never sits beside them as if printed. When every
// printed number read is the PDF page number itself (a book read only in its
// opening pages), the PDF count is the book's own and fills the rest.
let labelsSeen = null, labelsOwnCount = false;
function pageMarkText(index) {
  const label = labelFor(index);
  if (label) return label;
  if (labelsSeen !== book.labels) {
    labelsSeen = book.labels;
    const read = book.labels.map((value, at) => [value, at]).filter(([value]) => value);
    labelsOwnCount = !read.length || read.every(([value, at]) => value === String(at + 1));
  }
  return labelsOwnCount ? String(index + 1) : "";
}

function refreshLabels(final = false) {
  const printed = book.printed.slice();
  if (!final) for (let i = printed.length; i < book.pdf.numPages; i++) printed[i] = null;
  book.labels = Book.bookPageLabels(book.pdfLabels, printed);
  book.sections.forEach((section, index) => {
    if (!section) return;
    const text = pageMarkText(index);
    section.dataset.bookPage = labelFor(index);
    for (const mark of [section.querySelector(":scope > .pdf-page-number"), book.anchors[index]]) {
      if (mark && mark.textContent !== text) mark.textContent = text;
    }
  });
}

/* ---------- Rendering pages ---------- */

function renderNext() {
  const index = book.rendered;
  const from = Math.max(0, index - LOOKAHEAD);
  const to = Math.min(book.pages.length, index + LOOKAHEAD + 1);
  const furniture = Book.findFurniture(book.pages.slice(from, to), book.body)[index - from];
  book.printed[index] = furniture.printed;
  if (!book.pdfLabelsUsed) {
    // Known so far: enough to carry the numbering on from the pages before.
    book.labels = Book.bookPageLabels(null, book.printed.concat(new Array(LOOKAHEAD).fill(null)));
  }
  renderPage(index, furniture.furniture);
  book.rendered++;
  if (book.pendingJump === index) goToPage(index);
}

// A caps line that turns up on two or more other pages is a running head
// the furniture pass missed (or a repeated label), never a heading.
function capsKey(text) {
  return Book.plain(text).toLowerCase().replace(/[^\p{L}]+/gu, "");
}
function noteCapsLines(lines, pageIndex) {
  for (const line of lines) {
    const text = Book.plain(line.text);
    // Mostly capitals, up to a glued spread of two heads.
    const letters = text.replace(/[^\p{L}]/gu, "");
    if (text.length > 110 || letters.length < 6 || letters.replace(/[^\p{Lu}]/gu, "").length < letters.length * 0.85) continue;
    const key = capsKey(text);
    if (key.length >= 6) book.capsLines.push({ key, page: pageIndex });
  }
}
function repeatedCapsLine(text, pageIndex) {
  const key = capsKey(text);
  if (key.length < 6) return false;
  const pages = new Set();
  let earlier = false;
  for (const seen of book.capsLines) {
    // A spread glues two heads into one line: match either end of it too.
    const near = (a, b) => globalThis.NivTextQuality.dice(a, b) >= 0.8;
    if (seen.page !== pageIndex && (near(seen.key, key) || (seen.key.length > key.length + 4 &&
        (near(seen.key.slice(0, key.length), key) || near(seen.key.slice(-key.length), key))))) {
      pages.add(seen.page);
      if (seen.page < pageIndex) earlier = true;
    }
  }
  return pages.size >= 2 ? (earlier ? "earlier" : "later") : false;
}

function renderPage(index, furniture) {
  const page = book.pages[index];
  // Furniture, and lines of OCR noise, on every kind of page
  // (text-quality.js). Stamps run over several lines, so they are taken out
  // a block at a time (cleanBlocks, renderBody).
  const Q = globalThis.NivTextQuality;
  const kept = page.lines.filter((line, lineIndex) => !furniture.has(lineIndex) && !(Q && Q.isGibberish(Book.plain(line.text))));
  const section = create("section", "pdf-page");
  section.dataset.pageNumber = String(index + 1);
  section.dataset.bookPage = labelFor(index);
  section.append(ignored(create("span", "pdf-page-number", pageMarkText(index))));
  book.sections[index] = section;

  const kind = Book.pageKind(kept, page, book.body);
  if (kind !== "blank") {
    // Kept to judge a scan's OCR (addFigures): show its text or its picture.
    section.nivOcr = Book.ocrNoise(kept.map(line => line.text).join("\n"));
    book.ocr.words += section.nivOcr.words;
    book.ocr.odd += section.nivOcr.odd;
  }
  const total = book.pdf?.numPages || book.pages.length;
  const contents = kind !== "blank" && Book.isContentsPage(kept, book.wasContents, total);
  // Copyright pages and the like: front matter (or an ebook's last pages).
  const finePrint = !contents && kind !== "blank" && (index < 30 || index >= total - 6) &&
    Book.isFinePrint(kept.map(line => line.text));
  book.wasContents = contents;
  if (contents) renderContents(section, kept, index);
  else if (kind === "blank") section.classList.add("pdf-blank", "pdf-pending");
  else if (finePrint) renderFinePrint(section, kept);
  else if (kind === "title") renderTitlePage(section, kept, index);
  else renderBody(section, kept, page, index);
  if (kind !== "body" || contents || finePrint) book.lastParagraph = null;
  section.nivKind = contents ? "contents" : finePrint ? "fine-print" : kind;

  documentRoot.append(section);
  figureObserver?.observe(section);
  textChanged();
}

// Blocks with scanner stamps and OCR noise taken out; empty ones dropped.
function cleanBlocks(blocks) {
  const Q = globalThis.NivTextQuality;
  if (!Q) return blocks;
  return blocks.map(block => ({ ...block, text: Q.cleanParagraph(block.text) })).filter(block => block.text);
}

// Small, muted and never read aloud (data-niv-ignore).
function renderFinePrint(section, lines) {
  section.classList.add("pdf-fine-print");
  for (const block of cleanBlocks(linesToBlocks(lines))) {
    const line = ignored(create("p"));
    appendText(line, block.text, -1);
    if (isMostlyRtl(block.text)) line.dir = "rtl";
    section.append(line);
  }
}

function renderTitlePage(section, lines, index) {
  section.classList.add("pdf-title-page");
  // A half-title just before the full title page says the same thing again:
  // keep the fuller page only.
  const text = lines.map(line => line.text).join(" ");
  section.nivTitleText = text;
  for (let back = index - 1; back >= Math.max(0, index - 3); back--) {
    const earlier = book.sections[back];
    if (earlier?.nivKind === "title" && !earlier.classList.contains("pdf-repeat") && Book.repeatsTitle(earlier.nivTitleText, text)) {
      earlier.classList.add("pdf-repeat");
      earlier.dataset.nivIgnore = "";
      break;
    }
  }
  for (const block of cleanBlocks(linesToBlocks(lines))) {
    const ratio = book.body ? block.size / book.body : 1;
    const line = create("p", "pdf-title-line");
    line.style.fontSize = `${Math.max(0.85, Math.min(2.6, ratio)).toFixed(2)}em`;
    if (ratio >= 1.45) line.classList.add("pdf-title-main");
    appendText(line, block.text, -1);
    if (isMostlyRtl(block.text)) line.dir = "rtl";
    section.append(line);
  }
}

function renderBody(section, lines, page, index) {
  // A key of symbol notes may sit anywhere in the text order.
  const keys = new Set(Book.symbolKeyLines(lines, book.body, page.height));
  const keyLines = lines.filter((line, position) => keys.has(position));
  if (keys.size) lines = lines.filter((line, position) => !keys.has(position));
  const noteStart = Book.footnoteStart(lines, book.body, page.height);
  const bodyLines = noteStart >= 0 ? lines.slice(0, noteStart) : lines;
  const notes = [...(noteStart >= 0 ? Book.splitNotes(lines.slice(noteStart)) : []), ...Book.splitNotes(keyLines)];
  section.nivNotes = notes;
  const symbols = notes.map(note => note.label).filter(label => Book.SYMBOL_LABEL.test(label));

  // Text quality (text-quality.js): broken OCR and scanner stamps are not
  // shown or read; a caps title run into its paragraph becomes a heading.
  const Q = globalThis.NivTextQuality;
  const blocks = linesToBlocks(bodyLines).flatMap(block => {
    if (!Q) return [block];
    const text = Q.cleanParagraph(block.text);
    if (!text) return [];
    const split = Q.splitRunInHeading(text);
    return split ? [{ ...block, text: split[0], nivHeading: true }, { ...block, text: split[1] }] : [{ ...block, text }];
  });
  blocks.forEach((block, blockIndex) => {
    if (symbols.length) block.text = Book.markSymbolRefs(block.text, symbols);
    let kind = Book.blockKind(block, book.body);
    // Wording finds the headings font size misses (scans set them barely
    // larger): chapter words and short ALL-CAPS lines.
    // A caps line already seen on earlier pages, at the top or foot of this
    // one, is a running head: not shown, not read. Elsewhere it is text.
    const repeated = Q && Q.isCapsLine(Book.plain(block.text)) && repeatedCapsLine(block.text, index);
    const inBand = page?.height > 0 && (block.top > page.height * 0.85 || block.bottom < page.height * 0.12);
    if (repeated === "earlier" && inBand) return;
    // The first time a title shows it is the chapter's title; repeated
    // later as a running head, it is not.
    if (repeated === "earlier" && kind !== "text") kind = "text";
    if (Q && kind === "text" && repeated !== "earlier" && (block.nivHeading || Q.headingLevel(block.text))) {
      kind = /^(chapter|book|part)\b/i.test(Book.plain(block.text)) ? "chapter" : "heading";
    }
    if (blockIndex === 0 && kind === "text" && book.lastParagraph?.isConnected) {
      const joined = joinAcrossPages(book.lastParagraph.nivText, block.text);
      if (joined) {
        continueParagraph(book.lastParagraph, block.text, joined.hyphen, index);
        // The page number already sits where the page breaks, in the paragraph.
        section.classList.add("pdf-continued");
        return;
      }
    }
    const tag = kind === "chapter" ? "h2" : kind === "heading" ? "h3" : "p";
    const element = create(tag, kind === "chapter" ? "pdf-chapter" : kind === "heading" ? "pdf-heading" : "");
    // A heading set in capitals is typeset smaller and spaced out (reader-theme.css).
    if (kind !== "text" && Q?.isCapsLine(Book.plain(block.text))) element.classList.add("is-caps");
    appendText(element, block.text, index);
    element.nivText = block.text;
    element.nivTop = block.top;
    element.nivX = block.x;
    element.nivSize = block.size;
    if (isMostlyRtl(block.text)) element.dir = "rtl";
    section.append(element);
    if (kind === "chapter") addChapter(element, index);
    else if (kind === "heading") book.headings.push({ title: Book.plain(block.text), index, element });
    book.lastParagraph = kind === "text" ? element : null;
    // A contents page without page numbers is matched against the short
    // lines that open each page (chapter titles are often set barely larger
    // than the text).
    if (blockIndex < 3 && block.text.length <= 120) book.tops.push({ key: bareKey(block.text), index });
  });
  if (unnumberedLinks.length) updateSections();

  if (notes.length) {
    const aside = ignored(create("aside", "pdf-notes"));
    aside.setAttribute("aria-label", "Notes");
    const list = create("ol");
    for (const note of notes) {
      const item = create("li");
      item.id = noteId(index, note.label);
      if (note.label) item.append(create("span", "pdf-note-label", note.label));
      item.append(note.text);
      if (isMostlyRtl(note.text)) item.dir = "rtl";
      list.append(item);
    }
    aside.append(list);
    section.append(aside);
  }
}

// A sentence that runs on over the page break stays one paragraph; the new
// page's number sits in the margin where the page begins.
function continueParagraph(paragraph, text, hyphen, index) {
  if (hyphen) {
    const tail = [...paragraph.childNodes].reverse().find(node => node.nodeType === Node.TEXT_NODE);
    if (tail && /-\s*$/.test(tail.nodeValue)) tail.nodeValue = tail.nodeValue.replace(/-\s*$/, "");
  } else {
    paragraph.append(" ");
  }
  const mark = ignored(create("span", "pdf-page-break", pageMarkText(index)));
  mark.dataset.pageNumber = String(index + 1);
  paragraph.append(mark);
  book.anchors[index] = mark;
  appendText(paragraph, text, index);
  paragraph.nivText = `${paragraph.nivText}${hyphen ? "" : " "}${text}`;
}

function renderContents(section, lines, index) {
  section.classList.add("pdf-contents-page");
  const titleLine = lines.slice(0, 4).find(line => /^(?:table of )?contents$|^תוכן|^índice|^contenido|^sumario|^sommaire|^inhalt/iu.test(Book.plain(line.text)));
  if (titleLine) {
    const heading = create("h2", "pdf-chapter", Book.plain(titleLine.text));
    if (isMostlyRtl(heading.textContent)) heading.dir = "rtl";
    section.append(heading);
  }
  const entries = Book.parseContents(lines, book.pdf?.numPages || book.pages.length);
  // An index page keeps its links but adds no chapters or rail items.
  if (Book.isIndexList(entries)) section.classList.add("pdf-index-page");
  else {
    if (book.contentsIndex < 0) book.contentsIndex = index;
    book.contents.push(...entries);
  }
  const list = UI.tocList(entries, {
    pageOf: entry => entry.page || "",
    pick: entry => {
      // A group label ("PART II. …") opens where its first entry is.
      const page = entry.page || entry.nextPage;
      let index = page ? Book.findBookPage(page, book.labels) : indexForTitle(entry.title);
      // A folded-away page: show the one it repeats.
      while (index > 0 && book.sections[index]?.classList.contains("pdf-repeat")) index--;
      if (index >= 0) goToTitle(entry.title, index);
    }
  });
  list.querySelectorAll("a").forEach((link, position) => {
    const entry = entries[position];
    if (entry.page || entry.group) return;
    link.classList.add("pdf-toc-unnumbered");
    link.nivFill = () => {
      const index = indexForTitle(entry.title);
      if (index >= 0) link.nivPage.textContent = labelFor(index) || String(index + 1);
      return index >= 0;
    };
    unnumberedLinks.push(link);
  });
  section.append(list);
  book.lastParagraph = null;
  updateSections();
}

// A contents line with no page number is found by its title: the PDF
// outline first, then the chapter titles seen so far.
const unnumberedLinks = [];
function indexForTitle(title) {
  const want = titleKey(title);
  if (want.length < 3) return -1;
  for (const list of [book.outline, book.chapters]) {
    const hit = list.find(entry => {
      const have = titleKey(entry.title);
      return have.length >= 3 && (have === want || (Math.min(have.length, want.length) >= 6 && (have.startsWith(want) || want.startsWith(have))));
    });
    if (hit) return hit.index;
  }
  const bare = bareKey(title);
  if (bare.length >= 4) {
    const hit = book.tops.find(top => top.index > book.contentsIndex && (top.key === bare ||
      (bare.length >= 6 && top.key.length >= 6 && (top.key.startsWith(bare) || (top.key.length >= 12 && bare.startsWith(top.key))))));
    if (hit) return hit.index;
  }
  return /^(?:cover|front cover|cubierta|portada|כריכה)$/iu.test(Book.plain(title)) ? 0 : -1;
}
function fillUnnumberedLinks() {
  for (let i = unnumberedLinks.length - 1; i >= 0; i--) if (unnumberedLinks[i].nivFill()) unnumberedLinks.splice(i, 1);
}

// No contents page in the book, but the PDF has an outline: show it as a
// clickable contents list before the book begins.
let generatedContents = null;
function addOutlineContents() {
  if (generatedContents || book.contentsIndex >= 0 || book.contents.length) return;
  // The outline's own "Contents" entry would only point back at the list.
  const entries = book.outline.filter(entry => entry.level <= 1 && !/^(?:table of )?contents$|^תוכן(?: ה?עני?ינים)?$|^(?:índice|contenido|sumario|sommaire|inhalt)$/iu.test(Book.plain(entry.title).replace(/[\s.:·]+$/u, "")));
  if (entries.length < 3) return;
  const begin = beginningIndex();
  const before = book.sections[begin > 0 ? begin : 0];
  if (!before) return;
  const section = ignored(create("section", "pdf-page pdf-contents-page pdf-generated-contents"));
  section.append(create("h2", "pdf-chapter", "Contents"));
  const list = UI.tocList(entries, {
    pageOf: entry => labelFor(entry.index) || String(entry.index + 1),
    pick: entry => goToTitle(entry.title, entry.index)
  });
  section.append(list);
  documentRoot.insertBefore(section, before);
  generatedContents = section;
}

function noteId(pageIndex, label) {
  return `pdf-note-${pageIndex + 1}-${String(label).replace(/[^\w]/g, "") || "x"}`;
}

/* ---------- Figures ---------- */

// The pictures a page paints, as boxes in page units, each with the place it
// is painted in the drawing order (`op`). Also notes where text is painted
// so a scan can be told apart: its OCR text is invisible (render mode 3 or 7)
// or painted first and covered by the page picture. `lastVisibleText` is the
// last visible text drawing (-1 if none), `textOps` counts all text drawings.
function imageBoxes(operators) {
  const OPS = pdfjs.OPS;
  const multiply = (m, n) => [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]
  ];
  const images = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat].filter(Boolean));
  const texts = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText].filter(Boolean));
  const boxes = [];
  const stack = [];
  let matrix = [1, 0, 0, 1, 0, 0], mode = 0;
  boxes.lastVisibleText = -1;
  boxes.textOps = 0;
  for (let i = 0; i < operators.fnArray.length; i++) {
    const fn = operators.fnArray[i], args = operators.argsArray[i];
    if (fn === OPS.save) stack.push([matrix, mode]);
    else if (fn === OPS.restore) [matrix, mode] = stack.pop() || [matrix, mode];
    else if (fn === OPS.transform && args?.length >= 6) matrix = multiply(matrix, args);
    else if (fn === OPS.setTextRenderingMode) mode = Number(args?.[0]) || 0;
    else if (texts.has(fn)) {
      boxes.textOps++;
      if (mode !== 3 && mode !== 7) boxes.lastVisibleText = i;
    } else if (fn === OPS.paintFormXObjectBegin) {
      stack.push([matrix, mode]);
      if (Array.isArray(args?.[0]) || ArrayBuffer.isView(args?.[0])) matrix = multiply(matrix, [...args[0]]);
    } else if (fn === OPS.paintFormXObjectEnd) [matrix, mode] = stack.pop() || [matrix, mode];
    else if (images.has(fn)) {
      const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]]);
      const xs = corners.map(corner => corner[0]), ys = corners.map(corner => corner[1]);
      boxes.push({ x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys), op: i });
    }
  }
  return boxes;
}

let figureQueue = Promise.resolve();
const figureObserver = "IntersectionObserver" in window ? new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    figureObserver.unobserve(entry.target);
    // One page at a time: drawing pages is heavy.
    const section = entry.target;
    figureQueue = figureQueue
      .then(() => addFigures(section))
      .catch(error => console.warn("Niv: figure", error))
      .finally(() => section.classList.remove("pdf-pending"));
  }
}, { rootMargin: "1200px 0px" }) : null;

async function addFigures(section) {
  const index = Number(section.dataset.pageNumber) - 1;
  const page = await book.pdf.getPage(index + 1);
  try {
    const base = page.getViewport({ scale: 1 });
    const area = base.width * base.height;
    // Pictures are drawn in the PDF's own units (the view box may not start
    // at 0) and placed among the text in page units, like the lines.
    const [vx0, vy0, vx1, vy1] = base.viewBox || [0, 0, base.width, base.height];
    const drawn = imageBoxes(await page.getOperatorList());
    const boxes = drawn
      .map(box => ({ ...box, x1: Math.max(box.x1, vx0), y1: Math.max(box.y1, vy0), x2: Math.min(box.x2, vx1), y2: Math.min(box.y2, vy1) }))
      .filter(box => box.x2 - box.x1 >= 48 && box.y2 - box.y1 >= 36 && (box.x2 - box.x1) * (box.y2 - box.y1) >= area * 0.025);
    const blank = section.nivKind === "blank";
    if (!boxes.length) return;
    // A scan with an OCR text layer shows its content once: its text when
    // the OCR is good, else its picture, with the text kept (hidden) for
    // reading aloud, search and Ask. The book's OCR is judged on a fair
    // sample, so wait for one (pages are read in well under a second each).
    const pageBoxes = boxes.map(box => ({ ...box, x1: box.x1 - vx0, x2: box.x2 - vx0, y1: box.y1 - vy0, y2: box.y2 - vy0 }));
    const scan = !blank && Book.isScanPage(pageBoxes, area, drawn.lastVisibleText, drawn.textOps, book.pages[index]?.lines || []);
    if (scan) {
      while (book.ocr.words < OCR_SAMPLE_WORDS && !book.done) await new Promise(done => setTimeout(done, 150));
      if (!Book.poorOcr(section.nivOcr, book.ocr)) return;
    }
    // A page that is mostly picture (a cover, a plate) is shown whole.
    const whole = blank || scan || boxes.some(box => (box.x2 - box.x1) * (box.y2 - box.y1) >= area * 0.55);
    const spread = scan && Book.isSpread(base.width, base.height, book.pages[index]?.lines || []);
    const middle = (vx0 + vx1) / 2;
    const crops = spread ? [{ x1: vx0, y1: vy0, x2: middle, y2: vy1 }, { x1: middle, y1: vy0, x2: vx1, y2: vy1 }]
      : whole ? [{ x1: vx0, y1: vy0, x2: vx1, y2: vy1 }] : mergeBoxes(boxes);
    const style = getComputedStyle(section);
    const column = section.clientWidth - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0) || 640;
    let canvas = null;
    for (const box of crops) {
      // Draw each picture at the size it will show, times the screen's pixel
      // ratio, so it stays sharp when it fills the column.
      const boxWidth = box.x2 - box.x1, boxHeight = box.y2 - box.y1;
      const shown = scan ? column : whole ? Math.min(column, 520) : Book.figurePixels(boxWidth, boxHeight, column, window.innerHeight);
      const scale = Math.min(4, 4096 / Math.max(boxWidth, boxHeight), Math.max(1, (shown * (window.devicePixelRatio || 1)) / boxWidth));
      const viewport = page.getViewport({ scale });
      const t = viewport.transform;
      const point = (x, y) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]];
      const [left, top] = point(box.x1, box.y1), [right, bottom] = point(box.x2, box.y2);
      const x = Math.max(0, Math.floor(Math.min(left, right))), y = Math.max(0, Math.floor(Math.min(top, bottom)));
      const width = Math.min(Math.ceil(viewport.width) - x, Math.ceil(Math.abs(right - left))), height = Math.min(Math.ceil(viewport.height) - y, Math.ceil(Math.abs(bottom - top)));
      if (width < 8 || height < 8) continue;
      // Only the picture's own part of the page is drawn.
      const crop = document.createElement("canvas");
      crop.width = width;
      crop.height = height;
      await page.render({ canvasContext: crop.getContext("2d"), viewport, transform: [1, 0, 0, 1, -x, -y] }).promise;
      if (whole) canvas = crop;
      // pdf.js draws some scans (JBIG2, CCITT) as plain white here: then the
      // text is all there is to show.
      if (scan) {
        if (blankPicture(crop)) continue;
        hideScanText(section, index, spread);
      }
      const blob = await new Promise(resolve => crop.toBlob(resolve, "image/jpeg", 0.88));
      if (!blob) continue;
      // The picture is not read aloud; its caption, moved in with it, is.
      const figure = create("figure", whole ? "pdf-figure pdf-figure-page" : "pdf-figure");
      const frame = ignored(create("div", "pdf-figure-image"));
      const image = create("img");
      image.alt = whole ? `Page ${labelFor(index) || index + 1}${spread ? (box.x1 < middle ? ", left" : ", right") : ""}` : `Illustration on page ${labelFor(index) || index + 1}`;
      image.decoding = "async";
      image.src = URL.createObjectURL(blob);
      image.style.aspectRatio = `${width} / ${height}`;
      if (!whole) image.style.width = Book.figureWidth(box.x2 - box.x1, box.y2 - box.y1);
      frame.append(image);
      figure.append(frame);
      const onPage = { ...box, x1: box.x1 - vx0, x2: box.x2 - vx0, y1: box.y1 - vy0, y2: box.y2 - vy0 };
      placeFigure(section, figure, onPage);
      if (!whole && addCaption(figure, onPage)) textChanged();
    }
    if (whole) section.classList.remove("pdf-blank");
    // An ebook often opens with two pictures and no text: the cover, then a
    // picture of the printed title page, so the title shows twice. A
    // mostly-white picture page right after the cover picture, before any
    // text, is that title page: fold it away.
    if (whole && canvas && blank && index > 0 && index <= 3 &&
        book.sections.slice(0, index).every(other => other.nivKind === "blank" && (other.querySelector(".pdf-figure-page") || other.classList.contains("pdf-repeat"))) &&
        mostlyPaper(canvas)) {
      section.classList.add("pdf-repeat");
      section.dataset.nivIgnore = "";
    }
  } finally {
    page.cleanup();
  }
}

// A scan shown as its picture: its OCR text stays in the page, unseen, each
// block laid over the picture at about its place on the page, so reading
// aloud and search scroll to the right part of the picture.
const OCR_SAMPLE_WORDS = 2000;
function hideScanText(section, index, spread = false) {
  section.classList.add("pdf-scan");
  const height = book.pages[index]?.height || 0, width = book.pages[index]?.width || 0;
  for (const child of section.children) {
    if (child.classList.contains("pdf-page-number") || child.classList.contains("pdf-figure")) continue;
    child.classList.add("pdf-scan-text");
    const fromTop = typeof child.nivTop === "number" && height ? 1 - child.nivTop / height : child.classList.contains("pdf-notes") ? 0.9 : 0;
    let at = Math.max(0, Math.min(0.96, fromTop));
    // A spread shows its left page above its right one.
    if (spread) at = (at + (typeof child.nivX === "number" && width && child.nivX >= width / 2 ? 1 : 0)) / 2;
    child.style.top = `${(at * 100).toFixed(1)}%`;
  }
}

// True when a picture came out empty: no pixel darker than paper.
function blankPicture(canvas) {
  const small = document.createElement("canvas");
  small.width = 48;
  small.height = 64;
  const context = small.getContext("2d", { willReadFrequently: true });
  context.drawImage(canvas, 0, 0, 48, 64);
  const pixels = context.getImageData(0, 0, 48, 64).data;
  for (let i = 0; i < pixels.length; i += 4) if (Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) < 235) return false;
  return true;
}

// True when at least 85% of a page picture is blank paper.
function mostlyPaper(canvas) {
  const small = document.createElement("canvas");
  small.width = 24;
  small.height = 32;
  const context = small.getContext("2d", { willReadFrequently: true });
  context.drawImage(canvas, 0, 0, 24, 32);
  const pixels = context.getImageData(0, 0, 24, 32).data;
  let paper = 0;
  for (let i = 0; i < pixels.length; i += 4) if (Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) > 225) paper++;
  return paper / (pixels.length / 4) >= 0.85;
}

function mergeBoxes(boxes) {
  const merged = [];
  for (const box of boxes.sort((a, b) => b.y2 - a.y2)) {
    const near = merged.find(other => box.x1 < other.x2 + 6 && box.x2 > other.x1 - 6 && box.y1 < other.y2 + 6 && box.y2 > other.y1 - 6);
    if (near) Object.assign(near, { x1: Math.min(near.x1, box.x1), y1: Math.min(near.y1, box.y1), x2: Math.max(near.x2, box.x2), y2: Math.max(near.y2, box.y2) });
    else merged.push({ ...box });
  }
  return merged;
}

// In reading order: before the first block that starts below the picture.
function placeFigure(section, figure, box) {
  const after = [...section.children].find(child =>
    child.classList.contains("pdf-notes") || (typeof child.nivTop === "number" && child.nivTop < box.y2 - 2));
  section.insertBefore(figure, after || null);
}

// Keep the caption with its picture: the paragraph right below it, or a
// labelled one ("Table 2") right above it.
function addCaption(figure, box) {
  const fits = (element, gap, label = "") => element?.tagName === "P" && typeof element.nivTop === "number" && !element.closest(".pdf-figure") &&
    Book.isCaption(label + (element.nivText || element.textContent), { gap, size: element.nivSize, body: book.body });
  // The caption may sit a few lines down in reading order (a running head
  // or page number can land between), so look at the next few paragraphs.
  let caption = null;
  for (let element = figure.nextElementSibling, step = 0; element && step < 4 && !caption; element = element.nextElementSibling, step++) {
    if (fits(element, box.y1 - element.nivTop)) caption = element;
  }
  const above = figure.previousElementSibling;
  if (!caption && above?.tagName === "P" && /^\S+\s*[\dIVXLא-ת]/u.test(above.textContent.trim()) &&
    fits(above, above.nivTop - box.y2 - (above.nivSize || 0) * 1.4)) caption = above;
  if (!caption || caption === book.lastParagraph) return false;
  // A bare number label ("2.", "Fig. 3") is often its own line: take the
  // caption line right under it too.
  const follower = caption === above ? null : caption.nextElementSibling;
  caption.classList.add("pdf-caption");
  if (caption === above) figure.prepend(caption);
  else figure.append(caption);
  if (follower && follower !== book.lastParagraph && Book.isCaptionLabel(caption.textContent) &&
    fits(follower, caption.nivTop - follower.nivTop - (caption.nivSize || 0), /^[\dIVXLא-ת]/u.test(caption.textContent.trim()) ? "Figure " + caption.textContent.trim() + " " : caption.textContent.trim() + " ")) {
    caption.append(" ", ...follower.childNodes);
    follower.remove();
  }
  return true;
}

/* ---------- Sections: outline, contents, chapters ---------- */

const OUTLINE_RECORD = /^(?:title|author|creator|publisher|isbn\d*|publication date|date|lcc|ddc|oclc|subject|keywords|language|edition)\s*:/iu;
async function loadOutline(pdf) {
  const outline = await pdf.getOutline().catch(() => null);
  if (!outline?.length) return;
  const entries = [];
  const walk = async (items, level) => {
    for (const item of items) {
      if (entries.length >= 400) return;
      let index = -1;
      try {
        const destination = typeof item.dest === "string" ? await pdf.getDestination(item.dest) : item.dest;
        if (Array.isArray(destination)) {
          index = typeof destination[0] === "number" ? destination[0] : await pdf.getPageIndex(destination[0]);
        }
      } catch (_) { /* a broken link stays out of the list */ }
      const title = normalizeFragment(item.title || "");
      if (title && index >= 0) entries.push({ title, index, level });
      if (item.items?.length && level < 1) await walk(item.items, level + 1);
    }
  };
  await walk(outline, 0);
  // Some PDFs carry a library record as bookmarks ("title: …",
  // "publisher: …"), all pointing at one page: that is not a table of contents.
  const kept = entries.filter(entry => !OUTLINE_RECORD.test(entry.title));
  book.outline = new Set(kept.map(entry => entry.index)).size >= 2 ? kept : [];
  updateSections();
}

function addChapter(element, index) {
  book.chapters.push({ title: normalizeFragment(element.textContent), index, element });
  updateSections();
}

// What the rail and the page menu list.
function sectionEntries() {
  const resolved = book.contents
    .map(entry => ({ title: entry.title, level: entry.level, index: entry.page || entry.group ? Book.findBookPage(entry.page || entry.nextPage, book.labels) : unnumberedIndex(entry) }))
    .filter(entry => entry.index >= 0);
  // The PDF's own outline, unless it is a stub next to a full contents page.
  const outlineChapters = book.outline.filter(entry => !entry.level).length;
  if (book.outline.length >= 2 && !(outlineChapters < 6 && resolved.length >= 3 * Math.max(outlineChapters, 1))) {
    return book.outline.map((entry, order) => ({ ...entry, order })).sort((a, b) => a.index - b.index || a.order - b.order);
  }
  if (resolved.length >= 2) return withFrontMatter(resolved);
  return book.chapters.map(entry => ({ title: entry.title, index: entry.index, level: 0 }));
}

// A preface or introduction set before the contents page (or before the
// first entry it lists) is a section of the rail, not a chapter opening.
const FRONT_TITLE = /^(?:preface|foreword|introduction|prologue|acknowledge?ments|author'?s note|a note to the reader|הקדמה|הקדמת המחבר|מבוא|פתח דבר|דברי פתיחה|prólogo|prefacio|introducción|presentación|préface|avant-propos)$/iu;
function withFrontMatter(entries) {
  const first = Math.min(...entries.map(entry => entry.index));
  const listed = new Set(entries.map(entry => titleKey(entry.title)));
  const front = book.chapters
    .filter(chapter => chapter.index < first && chapter.index !== book.contentsIndex && !listed.has(titleKey(chapter.title)) &&
      FRONT_TITLE.test(Book.plain(chapter.title).replace(/[\s.:]+$/u, "")))
    .filter((chapter, position, all) => all.findIndex(other => other.index === chapter.index) === position)
    .map(chapter => ({ title: chapter.title, index: chapter.index, level: 0, front: true }));
  return front.length ? [...front, ...entries] : entries;
}

// A contents entry with no page number, once its page is found.
function unnumberedIndex(entry) {
  if (entry.group) return -1;
  if (!(entry.found >= 0)) entry.found = indexForTitle(entry.title);
  return entry.found;
}

let sectionsQueued = false;
function updateSections() {
  if (sectionsQueued) return;
  sectionsQueued = true;
  requestAnimationFrame(() => {
    sectionsQueued = false;
    renderRail();
    fillUnnumberedLinks();
    markChapterStarts();
  });
}

/* ---------- Chapters start on a new page ---------- */

// Chapter openings: top-level sections, the chapters inside a "Part", and
// the large chapter titles found in the text. Each starts a new sheet.
const PART_TITLE = /^(?:part|book|parte|partie|teil)\b|^חלק/iu;
// Front matter listed in an outline is not a chapter opening.
const FRONT_MATTER = /^(?:cover|front cover|title(?: page)?|half[- ]title|copyright|dedication|epigraph|contents|table of contents|also by|praise(?: for\b.*)?|other books|about the (?:author|publisher)|cubierta|portada|índice|תוכן(?: העניינים)?|שער|הקדשה)$/iu;
let chapterList = [];
const markedStarts = new Set();
function chapterStarts() {
  const starts = new Map();
  let underPart = false;
  const front = book.contentsIndex;
  for (const entry of sectionEntries()) {
    if (entry.index < 0 || entry.heading || entry.front || entry.index <= front || FRONT_MATTER.test(Book.plain(entry.title))) continue;
    if (!entry.level) { underPart = PART_TITLE.test(entry.title); starts.set(entry.index, starts.get(entry.index) || entry.title); }
    else if (underPart && entry.level === 1 && !starts.has(entry.index)) starts.set(entry.index, entry.title);
  }
  for (const chapter of book.chapters) if (chapter.index > front && !starts.has(chapter.index)) starts.set(chapter.index, chapter.title);
  return [...starts].map(([index, title]) => ({ index, title })).sort((a, b) => a.index - b.index);
}
function markChapterStarts() {
  chapterList = chapterStarts();
  // The contents page can turn up after an early guess: undo marks that no
  // longer open a chapter.
  const wanted = new Set(chapterList.map(entry => entry.index));
  for (const index of markedStarts) {
    if (wanted.has(index)) continue;
    markedStarts.delete(index);
    book.sections[index]?.classList.remove("pdf-chapter-start");
    book.sections[index - 1]?.classList.remove("pdf-chapter-end");
    book.sections[index]?.querySelector(".pdf-chapter-title")?.classList.remove("pdf-chapter-title");
  }
  for (const { index, title } of chapterList) {
    if (markedStarts.has(index) || index >= book.rendered || index <= 0) continue;
    const section = book.sections[index];
    if (!section) continue;
    markedStarts.add(index);
    section.classList.add("pdf-chapter-start");
    book.sections[index - 1]?.classList.add("pdf-chapter-end");
    // A chapter title set in body size still opens the chapter clearly.
    const heading = section.querySelector(":scope > h2.pdf-chapter, :scope > .pdf-title-line") || findTitle(title, index);
    if (heading && heading.closest(".pdf-page") === section && !heading.matches("h2.pdf-chapter, .pdf-title-line")) heading.classList.add("pdf-chapter-title");
  }
  trackPosition();
}

// Chapters, and once the whole book is in, the headings inside each
// chapter as sub-lines (shown for the chapter being read).
const rail = UI.createRail({
  onPick: entry => entry.element ? goToElement(entry.element, entry.index) : goToTitle(entry.title, entry.index)
});

function renderRail() {
  if (!rail.render(UI.railItems(sectionEntries(), book.headings, { done: book.done }))) return;
  goto.renderSections(rail.entries);
  trackPosition();
}

/* ---------- Going to a page ---------- */

function toolbarHeight() {
  return document.querySelector(".pdf-toolbar")?.getBoundingClientRect().height || 56;
}

function goToPage(index) {
  if (index < 0) return;
  const target = book.anchors[index] || book.sections[index];
  if (!target) {
    book.pendingJump = index;
    statusElement.textContent = `Opening page ${labelFor(index) || index + 1} when it is ready…`;
    return;
  }
  book.pendingJump = -1;
  goToElement(target, index);
}

// Pages off screen are laid out only when reached: the shared scroll
// measures again once and corrects.
function goToElement(element, index = -1, offset = 0) {
  if (!UI.scrollToElement(element, offset) && index >= 0) goToPage(index);
}

// A contents or outline entry names a page, but the chapter's title can sit
// above where that page's text starts (or on the page before). Land on the
// title itself when it is close by; looked up only on click.
// The key without a leading chapter number: "1. The River" and "1" over
// "The River" match.
const bareKey = text => titleKey(Book.plain(text).replace(/^(?:chapter|chap\.|פרק|cap[ií]tulo)?\s*(?:\d+|[ivxlc]+)\b[.:)]?\s*/iu, ""));
const titleKey = text => String(text || "").replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase().slice(0, 24);
function findTitle(title, index) {
  const want = titleKey(title);
  if (want.length < 2) return null;
  for (const at of [index, index - 1, index + 1]) {
    const section = book.sections[at];
    if (!section) continue;
    const found = [...section.querySelectorAll("h2, h3, .pdf-title-line")].find(element => {
      const have = titleKey(element.textContent);
      return have && (have.startsWith(want) || (have.length >= 6 && want.startsWith(have)));
    });
    if (found) {
      // The chapter really begins on the earlier page: count it as reached there.
      if (at < index) book.titleStarts.set(index, found);
      return found;
    }
  }
  return null;
}

function goToTitle(title, index) {
  const element = findTitle(title, index);
  if (element) goToElement(element, index);
  else goToPage(index);
}

function goToBookPage(label) {
  const index = Book.findBookPage(label, book.labels);
  if (index >= 0) goToPage(index);
  return index;
}

function beginningIndex() {
  const one = book.labels.findIndex(label => label === "1");
  if (one >= 0) return one;
  const front = /^(?:cover|title|half.?title|copyright|contents|table of contents|dedication|epigraph|praise|also by|about the|frontispiece|תוכן|שער|הקדשה)/iu;
  const entry = book.outline.find(item => !item.level && !front.test(item.title));
  if (entry) return entry.index;
  return Book.firstReadingPage(book.sections.map(section => section && {
    kind: section.nivKind,
    words: (section.textContent.match(/\p{L}{2,}/gu) || []).length
  }), book.contentsIndex);
}

function contentsIndex() {
  if (book.contentsIndex >= 0) return book.contentsIndex;
  const entry = book.outline.find(item => /^(?:table of )?contents$|^תוכן|^índice|^contenido/iu.test(item.title));
  return entry ? entry.index : -1;
}

/* ---------- Toolbar: page pill and menu ---------- */

// The pill says the page and how many are left in the chapter; a slim line
// under the toolbar fills as the chapter goes.
const toolbarPill = UI.createPill("Pages");
const pill = toolbarPill.pill;
function showProgress(current, line) {
  let at = -1;
  for (let i = 0; i < chapterList.length && chapterList[i].index <= current; i++) at = i;
  const chapter = chapterList[at];
  const total = book.pdf?.numPages || book.rendered;
  if (!chapter || (!chapterList[at + 1] && !book.done)) {
    toolbarPill.setProgress({ fraction: null });
    return;
  }
  const end = chapterList[at + 1]?.index ?? total;
  const span = Math.max(1, end - chapter.index);
  const section = book.sections[current];
  const box = section?.getBoundingClientRect();
  const within = box && box.height ? Math.min(1, Math.max(0, (line - box.top) / box.height)) : 0;
  const fraction = Math.min(1, (current - chapter.index + within) / span);
  const left = Math.max(0, end - current - 1);
  const percent = Math.round(fraction * 100);
  // "last page of this part", never a bare "last page" (reads as the book's end).
  const lastNote = left ? "" : UI.lastPageNote(chapter.title, chapterList[at + 1]?.title);
  toolbarPill.setProgress({
    fraction: Math.round(fraction * 100) / 100,
    left: left ? ` · ${left} left` : ` · ${lastNote}`,
    title: `${chapter.title} · ${percent}% · ${left ? `${left} page${left === 1 ? "" : "s"} left in ${UI.sectionKind(chapter.title).words}` : lastNote}`
  });
}

const goto = UI.createGoto({
  pill,
  form: {
    placeholder: "Page (e.g. 12 or xiv)",
    label: "Book page",
    invalid: "No such page in this book",
    submit: value => goToBookPage(value) >= 0
  },
  quick: [
    { label: "Beginning of the book", run: () => goToPage(beginningIndex()) },
    {
      label: "Contents",
      visible: () => contentsIndex() >= 0 || !!generatedContents,
      run: () => {
        if (contentsIndex() < 0 && generatedContents) goToElement(generatedContents);
        else goToPage(contentsIndex());
      }
    }
  ],
  pick: entry => goToTitle(entry.title, entry.index),
  pageOf: entry => labelFor(entry.index) || String(entry.index + 1)
});

/* ---------- Where the reader is ---------- */

let positionQueued = false;
function trackPosition() {
  if (positionQueued) return;
  positionQueued = true;
  requestAnimationFrame(() => {
    positionQueued = false;
    const line = toolbarHeight() + window.innerHeight * 0.2;
    const sections = book.sections;
    let low = 0, high = book.rendered - 1, current = 0;
    while (low <= high) {
      const middle = (low + high) >> 1;
      // A folded-away page starts where the next one does.
      const element = sections[middle]?.classList.contains("pdf-repeat") ? sections[middle + 1] : book.anchors[middle] || sections[middle];
      const top = element?.getBoundingClientRect().top ?? Infinity;
      if (top <= line) { current = middle; low = middle + 1; } else high = middle - 1;
    }
    if (!book.rendered) return;
    // Two pages side by side: the row is read left page first, so name that one.
    if (current > 0 && document.documentElement.classList.contains("niv-spread")) {
      const right = sections[current]?.getBoundingClientRect(), left = sections[current - 1]?.getBoundingClientRect();
      if (right && left && left.width && Math.abs(right.top - left.top) < 2 && left.left < right.left) current -= 1;
    }
    const label = labelFor(current);
    toolbarPill.setPage(label ? `p. ${label}` : `Page ${current + 1}`);
    showProgress(current, line);
    let active = -1, chapter = -1;
    rail.entries.forEach((entry, position) => {
      if (entry.index > current) {
        const start = book.titleStarts.get(entry.index);
        if (!start?.isConnected || start.getBoundingClientRect().top > line) return;
      }
      if (entry.heading && entry.element?.isConnected && entry.index === current &&
          entry.element.getBoundingClientRect().top > line) return;
      active = position;
      if (!entry.level) chapter = position;
    });
    rail.setActive(active, chapter);
  });
}
window.addEventListener("scroll", trackPosition, { passive: true });
window.addEventListener("resize", trackPosition, { passive: true });

/* ---------- Note popover ---------- */

// A marker's note on its own page (by label, else by order when OCR broke
// the label), else on the next or previous page (a note that ran over).
function findNote(marker) {
  const pageIndex = Number(marker.dataset.page);
  const section = book.sections[pageIndex];
  if (section?.nivNotes?.length) {
    if (!section.nivNoteMatch) {
      // A paragraph that runs over from the page before holds this page's
      // first markers, so look them up by page, not inside the sheet.
      const markers = [...documentRoot.querySelectorAll(`.pdf-note-ref[data-page="${pageIndex}"], .pdf-note-mark[data-page="${pageIndex}"]`)];
      const match = Book.matchNotes(markers.map(item => item.dataset.note), section.nivNotes);
      section.nivNoteMatch = new Map(markers.map((item, position) => [item, section.nivNotes[match[position]]]));
    }
    const note = section.nivNoteMatch.get(marker);
    if (note) return note;
  }
  const label = marker.dataset.note;
  for (const index of [pageIndex + 1, pageIndex - 1]) {
    const note = book.sections[index]?.nivNotes?.find(item => item.label === label);
    if (note) return note;
  }
  return null;
}

// Back-of-book notes, read once the whole book is in, the first time a
// marker is hovered, focused or clicked (or when the page is idle).
const NOTES_TITLE = /^(?:notes|endnotes|notes to the text|הערות|מקורות והערות|notas)$/iu;
const NOT_A_CHAPTER = /^(?:figures|illustrations|plates|maps|photographs|photos|tables|gallery)$/iu;
let endnotes = null;

function chapterEntries() {
  return sectionEntries().filter(entry => !entry.level);
}

function buildEndnotes() {
  if (endnotes) return endnotes;
  if (!book.done) return null;
  const chapters = chapterEntries();
  const at = chapters.findIndex(entry => NOTES_TITLE.test(entry.title));
  if (at < 0) return (endnotes = { groups: [], blocks: [], runs: new WeakMap(), start: -1, end: -1 });
  const start = chapters[at].index;
  const end = chapters.slice(at + 1).find(entry => entry.index > start)?.index ?? book.sections.length;
  const blocks = [];
  for (let index = start; index < end; index++) {
    const section = book.sections[index];
    if (!section) continue;
    for (const child of section.children) {
      if (child.matches("h2, h3, p") && !("nivIgnore" in child.dataset)) {
        blocks.push({ text: child.nivText ?? child.textContent, element: child, heading: child.matches("h2, h3") });
      } else if (child.matches("aside.pdf-notes")) {
        const items = child.querySelectorAll("li");
        (section.nivNotes || []).forEach((note, position) => {
          blocks.push({ text: note.label ? `${note.label}. ${note.text}` : note.text, element: items[position] });
        });
      }
    }
  }
  const groups = Book.parseEndnotes(blocks);
  const markers = [...documentRoot.querySelectorAll(".pdf-note-ref")].filter(marker => {
    const page = Number(marker.dataset.page);
    return page >= 0 && (page < start || page >= end);
  });
  const runs = new WeakMap();
  Book.markerRuns(markers.map(marker => marker.dataset.note)).forEach((run, position) => runs.set(markers[position], run));
  return (endnotes = { groups, blocks, runs, start, end });
}

function findEndnote(marker) {
  const index = buildEndnotes();
  if (!index?.groups.length) return null;
  const page = Number(marker.dataset.page);
  if (page >= index.start && page < index.end) return null;
  // The sections the marker sits in, the most specific first: a chapter
  // inside a "Part" is named in the notes more often than the part.
  let chapter = null, inner = null;
  for (const entry of sectionEntries()) {
    if (entry.index > page) break;
    if (NOT_A_CHAPTER.test(entry.title)) continue;
    if (!entry.level) { chapter = entry; inner = null; } else inner = entry;
  }
  const titles = [inner?.title, chapter?.title].filter(Boolean);
  const hit = Book.resolveEndnote(marker.dataset.note, titles, index.runs.get(marker) ?? -1, index.groups);
  return hit ? { ...hit, element: index.blocks[hit.note.block]?.element } : null;
}

// → { label, text, source?, element? } or { label, fallback } or null.
function resolveNote(marker) {
  const label = marker.dataset.note;
  const local = findNote(marker);
  if (local) return { label, text: local.text };
  const end = findEndnote(marker);
  if (end) return { label, text: end.note.text, source: end.group.heading ? `Notes · ${end.group.heading}` : "", element: end.element };
  const notes = chapterEntries().find(entry => NOTES_TITLE.test(entry.title));
  if (notes) return { label, fallback: { label: "Go to Notes", run: () => goToPage(notes.index) } };
  return book.done ? null : { label };
}

// A raised mark with no note anywhere stays as printed but is not a link.
function demoteMarker(marker) {
  marker.classList.replace("pdf-note-ref", "pdf-note-mark");
  marker.removeAttribute("tabindex");
  marker.removeAttribute("role");
  marker.removeAttribute("aria-label");
}

// Once the book is in, markers that lead nowhere stop being links. Runs in
// idle slices of a few ms, after the notes index is built.
function demoteDeadMarkers() {
  const markers = [...documentRoot.querySelectorAll(".pdf-note-ref")];
  let position = 0;
  const step = deadline => {
    const until = performance.now() + Math.min(8, deadline?.timeRemaining?.() ?? 8);
    while (position < markers.length && performance.now() < until) {
      const marker = markers[position++];
      if (marker.isConnected && !resolveNote(marker)) demoteMarker(marker);
    }
    if (position < markers.length) requestIdleCallback(step, { timeout: 1000 });
  };
  requestIdleCallback(step, { timeout: 1000 });
}

let deadChecked = false;
if ("requestIdleCallback" in window) {
  document.addEventListener("niv:document-ready", () => {
    if (!book.done || deadChecked) return;
    deadChecked = true;
    requestIdleCallback(() => { buildEndnotes(); demoteDeadMarkers(); }, { timeout: 5000 });
  });
}

// The popover itself is shared (reader-book.js); this finds the note text:
// on the page (or the next/previous), else in the book's Notes section.
UI.createNotes({
  root: documentRoot,
  resolve(marker) {
    const note = resolveNote(marker);
    // Nothing to show: it was never a note (OCR noise, a stray raised letter).
    if (!note && book.done) demoteMarker(marker);
    return note;
  },
  goTo: element => goToElement(element, -1, 0.3)
});

/* ---------- Loading ---------- */

function updateBody(lines, pageNumber) {
  if (pageNumber > 40) return;
  book.bodySample.push(...lines);
  book.body = Book.bodySize(book.bodySample);
}

async function renderDocument(pdf) {
  const total = pdf.numPages;
  const pending = new Map();
  const request = pageNumber => {
    if (pageNumber > total || pending.has(pageNumber)) return;
    pending.set(pageNumber, pdf.getPage(pageNumber).then(async page => {
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent({ disableNormalization: false });
      page.cleanup();
      return { viewport, content };
    }));
  };
  for (let pageNumber = 1; pageNumber <= Math.min(total, PREFETCH); pageNumber++) request(pageNumber);

  for (let pageNumber = 1; pageNumber <= total; pageNumber++) {
    request(pageNumber + PREFETCH);
    const { viewport, content } = await pending.get(pageNumber);
    pending.delete(pageNumber);
    const lines = textItemsToLines(content.items, { markers: true, bodySize: book.body });
    // Measure from the page's own corner: a page whose visible box does not
    // start at 0 (a crop box) would put its page numbers and running heads
    // outside the bands where they are looked for.
    const [x0, y0] = viewport.viewBox || [0, 0];
    if (x0 || y0) for (const line of lines) {
      line.y -= y0;
      line.x -= x0;
      if (line.xEnd != null) line.xEnd -= x0;
    }
    book.pages[pageNumber - 1] = { lines, width: viewport.width, height: viewport.height };
    updateBody(lines, pageNumber);
    noteCapsLines(lines, pageNumber - 1);
    while (book.rendered < pageNumber - LOOKAHEAD) renderNext();
    if (book.rendered) opening.done();
    else opening.pages(pageNumber / Math.min(total, LOOKAHEAD + 1));
    if (book.rendered && document.documentElement.dataset.nivDocumentState === "loading") setDocumentState("partial");
    if (pageNumber % 10 === 0 || pageNumber === total) statusElement.textContent = `Preparing pages… ${pageNumber} of ${total}`;
  }
  while (book.rendered < total) renderNext();
  refreshLabels(true);
  updateSections();
}

async function openNativeViewer() {
  if (originalUrl && extensionApi?.runtime) {
    await extensionApi.runtime.sendMessage({ type: "OPEN_NATIVE_PDF", url: originalUrl });
  }
}

nativeViewerButton.addEventListener("click", openNativeViewer);
document.getElementById("pdf-error-open").addEventListener("click", openNativeViewer);

downloadButton.addEventListener("click", () => {
  if (!pdfBytes) return;
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  downloadUrl = URL.createObjectURL(new Blob([pdfBytes], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = downloadUrl;
  link.download = libName || decodeURIComponent(originalUrl.split("/").pop()?.split("?")[0] || "document.pdf");
  link.click();
});

window.addEventListener("pagehide", () => {
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
});

// A local PDF (file://) is kept in Niv's store once it is shown, when the
// page is idle, so the library can open it again. Web PDFs are not kept.
function keepLocalFile(bytes) {
  const store = globalThis.NivStore;
  if (!store || !bytes) return;
  const id = store.docIdFor(location, document.title);
  const run = () => store.keepFile(id, new Blob([bytes], { type: "application/pdf" }), "application/pdf").catch(() => {});
  globalThis.requestIdleCallback ? requestIdleCallback(run, { timeout: 5000 }) : setTimeout(run, 500);
}

// ?lib=<path inside the library folder>: the PDF is read through the
// library folder handle (niv-library.js) instead of a web or file:// address.
const libPath = new URLSearchParams(location.search).get("lib") || "";
let libName = "";
const allowLibraryButton = document.getElementById("allow-library");
allowLibraryButton.addEventListener("click", async () => {
  const answer = await globalThis.NivLibrary?.allow().catch(() => null);
  if (answer?.state === "ready") location.reload();
});

async function loadPdf() {
  try {
    originalUrl = new URLSearchParams(location.search).get("url") || "";
    if (libPath) {
      const library = globalThis.NivLibrary;
      if (!library) throw new Error("Niv's library could not start.");
      const file = await library.openFile(libPath);
      libName = file.name;
      opening.title(file.name.replace(/\.pdf$/i, ""));
      pdfBytes = new Uint8Array(await file.arrayBuffer());
      nativeViewerButton.hidden = true;
      globalThis.NivReaderSource = { name: file.name, size: file.size, lib: libPath };
    } else {
      if (!originalUrl) throw new Error("No PDF source was provided.");
      opening.title(decodeURIComponent(originalUrl.split("/").pop()?.split("?")[0] || "").replace(/\.pdf$/i, "").replace(/[_+]+/g, " "));
      // Shared loader (file-formats.js): fetch() for web PDFs, XHR for file://.
      // pdf.js takes ownership of the bytes it gets, so it reads a copy.
      pdfBytes = (await globalThis.NivFileFormats.loadUrlBytes(originalUrl, { onProgress: opening.download })).bytes;
      globalThis.NivReaderSource = { name: decodeURIComponent(originalUrl.split("/").pop()?.split("?")[0] || "document.pdf"), url: originalUrl };
    }
    downloadButton.disabled = false;
    // Same content, same fingerprint on every computer: notes in the
    // library folder find their book (niv-library.js).
    const contentFp = await globalThis.NivLibrary?.fingerprint(pdfBytes).catch(() => "");
    if (contentFp) document.documentElement.dataset.nivContentFp = contentFp;

    const loadingTask = pdfjs.getDocument({
      data: pdfBytes.slice(),
      isEvalSupported: false,
      useWorkerFetch: false,
      // JPEG 2000 and JBIG2 decoders: scanned books are mostly one or
      // the other, and without these pdf.js draws their pages white.
      wasmUrl: new URL("./vendor/pdfjs/wasm/", import.meta.url).href
    });
    const pdf = await loadingTask.promise;
    book.pdf = pdf;
    documentRoot.classList.add("pdf-book");
    if (pdf.fingerprints?.[0]) documentRoot.dataset.nivDocumentKey = pdf.fingerprints[0];
    documentRoot.dataset.nivDocumentKind = "pdf";
    documentRoot.dataset.nivDocumentSize = String(pdfBytes.length);
    if (originalUrl) documentRoot.dataset.nivDocumentUrl = originalUrl;
    const metadata = await pdf.getMetadata().catch(() => null);
    const metadataTitle = normalizeFragment(metadata?.info?.Title || "");
    const urlTitle = libName ? libName.replace(/\.pdf$/i, "") : decodeURIComponent(originalUrl.split("/").pop()?.split("?")[0] || "");
    const title = metadataTitle || urlTitle || "PDF document";
    titleElement.textContent = title;
    opening.title(title);
    document.title = `${title} — Niv PDF Reader`;
    statusElement.textContent = `Preparing pages… 0 of ${pdf.numPages}`;

    const labels = await pdf.getPageLabels().catch(() => null);
    book.labels = Book.bookPageLabels(labels, new Array(pdf.numPages).fill(null));
    book.pdfLabelsUsed = book.labels.some(Boolean);
    book.pdfLabels = book.pdfLabelsUsed ? labels : null;
    loadOutline(pdf).catch(() => {});

    await renderDocument(pdf);
    opening.done();
    book.done = true;
    addOutlineContents();
    updateSections();
    statusElement.textContent = `PDF · ${pdf.numPages} page${pdf.numPages === 1 ? "" : "s"}`;
    setDocumentState("ready");
    if (originalUrl.startsWith("file:")) keepLocalFile(pdfBytes);
  } catch (error) {
    console.error("Niv PDF reader failed:", error);
    opening.done();
    statusElement.textContent = "Can’t read this PDF";
    allowLibraryButton.hidden = error?.code !== "permission";
    document.getElementById("pdf-error-open").hidden = Boolean(libPath);
    errorDetailElement.textContent = error?.code === "permission"
      ? "Niv needs your OK to open your library folder. Click the button below, then choose Allow."
      : error?.code === "missing" || error?.code === "no-folder" || error?.code === "bad-path"
        ? "This file is not in your library folder any more."
        : originalUrl.startsWith("file:")
          ? "For a file on your computer, turn on “Allow access to file URLs” in Niv’s details in chrome://extensions, then open it again."
          : "It may be a scanned image or need a sign-in.";
    errorElement.hidden = false;
    pill.hidden = true;
    setDocumentState("error");
  }
}

loadPdf();
