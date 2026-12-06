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
  wasContents: false,
  lastParagraph: null,
  pendingJump: -1,
  done: false
};

const create = (tag, className = "", text = "") => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
};
const ignored = element => { element.dataset.nivIgnore = ""; return element; };

function isMostlyRtl(text) {
  const letters = text.match(/\p{L}/gu) || [];
  const rtlLetters = text.match(/[֐-ࣿ]/g) || [];
  return rtlLetters.length / Math.max(letters.length, 1) >= 0.3;
}

function textChanged() {
  documentRoot.dataset.nivTextVersion = String(++book.textVersion);
}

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
    const marker = ignored(create("sup", "pdf-note-ref", match[1]));
    marker.tabIndex = 0;
    marker.setAttribute("role", "button");
    marker.setAttribute("aria-label", `Note ${match[1]}`);
    marker.dataset.note = match[1];
    marker.dataset.page = String(pageIndex);
    element.append(marker);
    last = match.index + match[0].length;
  }
  if (last < text.length) element.append(text.slice(last));
}

/* ---------- Page labels ---------- */

function labelFor(index) {
  return book.labels[index] || "";
}

function pageMarkText(index) {
  const label = labelFor(index);
  return label || (book.labels.some(Boolean) ? "" : String(index + 1));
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

function renderPage(index, furniture) {
  const page = book.pages[index];
  const kept = page.lines.filter((_, lineIndex) => !furniture.has(lineIndex));
  const section = create("section", "pdf-page");
  section.dataset.pageNumber = String(index + 1);
  section.dataset.bookPage = labelFor(index);
  section.append(ignored(create("span", "pdf-page-number", pageMarkText(index))));
  book.sections[index] = section;

  const kind = Book.pageKind(kept, page, book.body);
  const contents = kind !== "blank" && Book.isContentsPage(kept, book.wasContents);
  const total = book.pdf?.numPages || book.pages.length;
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

// Small, muted and never read aloud (data-niv-ignore).
function renderFinePrint(section, lines) {
  section.classList.add("pdf-fine-print");
  for (const block of linesToBlocks(lines)) {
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
  for (const block of linesToBlocks(lines)) {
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
  const noteStart = Book.footnoteStart(lines, book.body, page.height);
  const bodyLines = noteStart >= 0 ? lines.slice(0, noteStart) : lines;
  const notes = noteStart >= 0 ? Book.splitNotes(lines.slice(noteStart)) : [];
  section.nivNotes = notes;

  linesToBlocks(bodyLines).forEach((block, blockIndex) => {
    const kind = Book.blockKind(block, book.body);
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
    appendText(element, block.text, index);
    element.nivText = block.text;
    element.nivTop = block.top;
    element.nivSize = block.size;
    if (isMostlyRtl(block.text)) element.dir = "rtl";
    section.append(element);
    if (kind === "chapter") addChapter(element, index);
    else if (kind === "heading") book.headings.push({ title: Book.plain(block.text), index, element });
    book.lastParagraph = kind === "text" ? element : null;
  });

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
  if (book.contentsIndex < 0) book.contentsIndex = index;
  const titleLine = lines.slice(0, 4).find(line => /^(?:table of )?contents$|^תוכן|^índice|^contenido|^sumario|^sommaire|^inhalt/iu.test(Book.plain(line.text)));
  if (titleLine) {
    const heading = create("h2", "pdf-chapter", Book.plain(titleLine.text));
    if (isMostlyRtl(heading.textContent)) heading.dir = "rtl";
    section.append(heading);
  }
  const entries = Book.parseContents(lines);
  const list = ignored(create("ol", "pdf-toc"));
  for (const entry of entries) {
    book.contents.push(entry);
    const item = create("li", entry.level ? "pdf-toc-sub" : entry.part ? "pdf-toc-part" : "");
    const link = create("a");
    link.href = "#";
    const pageText = create("span", "pdf-toc-page", entry.page || "");
    link.append(create("span", "pdf-toc-title", entry.title), create("span", "pdf-toc-leader"), pageText);
    if (!entry.page) {
      link.classList.add("pdf-toc-unnumbered");
      link.nivFill = () => {
        const index = indexForTitle(entry.title);
        if (index >= 0) pageText.textContent = labelFor(index) || String(index + 1);
        return index >= 0;
      };
      unnumberedLinks.push(link);
    }
    link.addEventListener("click", event => {
      event.preventDefault();
      let index = entry.page ? Book.findBookPage(entry.page, book.labels) : indexForTitle(entry.title);
      // A folded-away page: show the one it repeats.
      while (index > 0 && book.sections[index]?.classList.contains("pdf-repeat")) index--;
      if (index >= 0) goToTitle(entry.title, index);
    });
    if (isMostlyRtl(entry.title)) item.dir = "rtl";
    item.append(link);
    list.append(item);
  }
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
  const entries = book.outline.filter(entry => entry.level <= 1);
  if (entries.length < 3) return;
  const begin = beginningIndex();
  const before = book.sections[begin > 0 ? begin : 0];
  if (!before) return;
  const section = ignored(create("section", "pdf-page pdf-contents-page pdf-generated-contents"));
  section.append(create("h2", "pdf-chapter", "Contents"));
  const list = create("ol", "pdf-toc");
  for (const entry of entries) {
    const item = create("li", entry.level ? "pdf-toc-sub" : "");
    const link = create("a");
    link.href = "#";
    link.append(create("span", "pdf-toc-title", entry.title), create("span", "pdf-toc-leader"),
      create("span", "pdf-toc-page", labelFor(entry.index) || String(entry.index + 1)));
    link.addEventListener("click", event => { event.preventDefault(); goToTitle(entry.title, entry.index); });
    if (isMostlyRtl(entry.title)) item.dir = "rtl";
    item.append(link);
    list.append(item);
  }
  section.append(list);
  documentRoot.insertBefore(section, before);
  generatedContents = section;
}

function noteId(pageIndex, label) {
  return `pdf-note-${pageIndex + 1}-${String(label).replace(/[^\w]/g, "") || "x"}`;
}

/* ---------- Figures ---------- */

function imageBoxes(operators) {
  const OPS = pdfjs.OPS;
  const multiply = (m, n) => [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]
  ];
  const images = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat].filter(Boolean));
  const boxes = [];
  const stack = [];
  let matrix = [1, 0, 0, 1, 0, 0];
  for (let i = 0; i < operators.fnArray.length; i++) {
    const fn = operators.fnArray[i], args = operators.argsArray[i];
    if (fn === OPS.save) stack.push(matrix);
    else if (fn === OPS.restore) matrix = stack.pop() || matrix;
    else if (fn === OPS.transform && args?.length >= 6) matrix = multiply(matrix, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(matrix);
      if (Array.isArray(args?.[0]) || ArrayBuffer.isView(args?.[0])) matrix = multiply(matrix, [...args[0]]);
    } else if (fn === OPS.paintFormXObjectEnd) matrix = stack.pop() || matrix;
    else if (images.has(fn)) {
      const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]]);
      const xs = corners.map(corner => corner[0]), ys = corners.map(corner => corner[1]);
      boxes.push({ x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) });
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
    const boxes = imageBoxes(await page.getOperatorList())
      .map(box => ({ ...box, x1: Math.max(box.x1, 0), y1: Math.max(box.y1, 0), x2: Math.min(box.x2, base.width), y2: Math.min(box.y2, base.height) }))
      .filter(box => box.x2 - box.x1 >= 48 && box.y2 - box.y1 >= 36 && (box.x2 - box.x1) * (box.y2 - box.y1) >= area * 0.025);
    const blank = section.nivKind === "blank";
    if (!boxes.length) return;
    const scale = Math.min(3, Math.max(1, (760 * (window.devicePixelRatio || 1)) / base.width));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    // A page that is mostly picture (a cover, a plate) is shown whole.
    const whole = blank || boxes.some(box => (box.x2 - box.x1) * (box.y2 - box.y1) >= area * 0.55);
    const crops = whole ? [{ x1: 0, y1: 0, x2: base.width, y2: base.height, whole: true }] : mergeBoxes(boxes);
    for (const box of crops) {
      const t = viewport.transform;
      const point = (x, y) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]];
      const [left, top] = point(box.x1, box.y1), [right, bottom] = point(box.x2, box.y2);
      const x = Math.max(0, Math.floor(Math.min(left, right))), y = Math.max(0, Math.floor(Math.min(top, bottom)));
      const width = Math.min(canvas.width - x, Math.ceil(Math.abs(right - left))), height = Math.min(canvas.height - y, Math.ceil(Math.abs(bottom - top)));
      if (width < 8 || height < 8) continue;
      const crop = document.createElement("canvas");
      crop.width = width;
      crop.height = height;
      crop.getContext("2d").drawImage(canvas, x, y, width, height, 0, 0, width, height);
      const blob = await new Promise(resolve => crop.toBlob(resolve, "image/jpeg", 0.88));
      if (!blob) continue;
      const figure = ignored(create("figure", whole ? "pdf-figure pdf-figure-page" : "pdf-figure"));
      const image = create("img");
      image.alt = whole ? `Page ${labelFor(index) || index + 1}` : `Illustration on page ${labelFor(index) || index + 1}`;
      image.src = URL.createObjectURL(blob);
      image.style.aspectRatio = `${width} / ${height}`;
      image.style.width = `${Math.min(100, ((box.x2 - box.x1) / base.width) * 100 * 1.25).toFixed(1)}%`;
      figure.append(image);
      placeFigure(section, figure, box.y2);
    }
    if (whole) section.classList.remove("pdf-blank");
    // An ebook often opens with two pictures and no text: the cover, then a
    // picture of the printed title page, so the title shows twice. A
    // mostly-white picture page right after the cover picture, before any
    // text, is that title page: fold it away.
    if (whole && blank && index > 0 && index <= 3 &&
        book.sections.slice(0, index).every(other => other.nivKind === "blank" && (other.querySelector(".pdf-figure-page") || other.classList.contains("pdf-repeat"))) &&
        mostlyPaper(canvas)) {
      section.classList.add("pdf-repeat");
      section.dataset.nivIgnore = "";
    }
  } finally {
    page.cleanup();
  }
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
function placeFigure(section, figure, top) {
  const after = [...section.children].find(child =>
    child.classList.contains("pdf-notes") || (typeof child.nivTop === "number" && child.nivTop < top - 2));
  section.insertBefore(figure, after || null);
}

/* ---------- Sections: outline, contents, chapters ---------- */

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
  book.outline = entries;
  updateSections();
}

function addChapter(element, index) {
  book.chapters.push({ title: normalizeFragment(element.textContent), index, element });
  updateSections();
}

// What the rail and the page menu list.
function sectionEntries() {
  const resolved = book.contents
    .map(entry => ({ title: entry.title, level: entry.level, index: Book.findBookPage(entry.page, book.labels) }))
    .filter(entry => entry.index >= 0);
  // The PDF's own outline, unless it is a stub next to a full contents page.
  const outlineChapters = book.outline.filter(entry => !entry.level).length;
  if (book.outline.length >= 2 && !(outlineChapters < 6 && resolved.length >= 3 * Math.max(outlineChapters, 1))) {
    return book.outline.map((entry, order) => ({ ...entry, order })).sort((a, b) => a.index - b.index || a.order - b.order);
  }
  if (resolved.length >= 2) return resolved;
  return book.chapters.map(entry => ({ title: entry.title, index: entry.index, level: 0 }));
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
    if (entry.index < 0 || entry.heading || entry.index <= front || FRONT_MATTER.test(Book.plain(entry.title))) continue;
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

const rail = ignored(create("nav", "pdf-rail"));
rail.setAttribute("aria-label", "Sections");
document.body.append(rail);
let railEntries = [];

// Chapters, and once the whole book is in, the headings inside each
// chapter as sub-lines (shown for the chapter being read).
const MAX_SUBS = 14;
function railItems() {
  // Sub-lines stay folded except under the chapter being read, so only a
  // very long list of chapters needs thinning.
  let entries = sectionEntries();
  const chapterCount = entries.filter(entry => !entry.level).length;
  if (chapterCount > 60) {
    entries = entries.filter(entry => !entry.level);
    entries = entries.filter((_, index) => index % Math.ceil(entries.length / 60) === 0);
  }
  const items = [];
  let parent = null;
  entries.forEach(entry => {
    // A sub-entry with no chapter above it stands as a chapter.
    const level = entry.level && parent ? entry.level : 0;
    if (!level) parent = entry;
    items.push({ ...entry, level, parent: level ? parent : null });
  });
  if (!book.done || items.some(item => item.level)) return items;
  const out = [];
  items.forEach((item, position) => {
    out.push(item);
    const end = items[position + 1]?.index ?? Infinity;
    const seen = new Set([item.title.toLowerCase()]);
    let count = 0;
    for (const heading of book.headings) {
      if (heading.index < item.index || heading.index >= end) continue;
      const key = heading.title.toLowerCase();
      if (count >= MAX_SUBS || heading.title.length > 90 || heading.title.length < 2 || seen.has(key)) continue;
      seen.add(key);
      count++;
      out.push({ title: heading.title, index: heading.index, element: heading.element, level: 1, heading: true, parent: item });
    }
  });
  return out;
}

function renderRail() {
  const entries = railItems();
  const signature = entries.map(entry => `${entry.index}:${entry.title}`).join("|");
  if (rail.dataset.signature === signature) return;
  rail.dataset.signature = signature;
  railEntries = entries;
  let parentPosition = -1;
  rail.replaceChildren(...entries.map((entry, position) => {
    if (!entry.level) parentPosition = position;
    const button = create("button", entry.level ? "pdf-rail-item pdf-rail-sub" : "pdf-rail-item");
    button.type = "button";
    button.dataset.position = String(position);
    if (entry.level) button.dataset.parent = String(parentPosition);
    const label = entry.parent ? `${entry.parent.title} → ${entry.title}` : entry.title;
    // Keep the section name readable: shorten the chapter part, not the end.
    const parentTitle = entry.parent?.title || "";
    const shown = entry.parent && parentTitle.length > 32 ? `${parentTitle.slice(0, 30).trimEnd()}… → ${entry.title}` : label;
    button.append(create("span", "pdf-rail-line"), create("span", "pdf-rail-label", shown));
    button.setAttribute("aria-label", label);
    button.addEventListener("click", () => entry.element ? goToElement(entry.element, entry.index) : goToTitle(entry.title, entry.index));
    return button;
  }));
  rail.hidden = entries.filter(entry => !entry.level).length < 2;
  renderMenuSections();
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

// Pages off screen are laid out only when reached, so the first scroll can
// land a little off: measure again once and correct.
function goToElement(element, index = -1, offset = 0) {
  if (!element?.isConnected) { if (index >= 0) goToPage(index); return; }
  const place = () => {
    const top = element.getBoundingClientRect().top + window.scrollY - toolbarHeight() - 16 - window.innerHeight * offset;
    window.scrollTo({ top: Math.max(0, top), behavior: "auto" });
  };
  place();
  requestAnimationFrame(() => {
    const top = element.getBoundingClientRect().top - toolbarHeight() - 16 - window.innerHeight * offset;
    if (Math.abs(top) > 4) place();
  });
}

// A contents or outline entry names a page, but the chapter's title can sit
// above where that page's text starts (or on the page before). Land on the
// title itself when it is close by; looked up only on click.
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
  const start = Math.max(0, book.contentsIndex + 1);
  const page = book.sections.findIndex((section, index) => index >= start && section?.nivKind === "body");
  return page >= 0 ? page : 0;
}

function contentsIndex() {
  if (book.contentsIndex >= 0) return book.contentsIndex;
  const entry = book.outline.find(item => /^(?:table of )?contents$|^תוכן|^índice|^contenido/iu.test(item.title));
  return entry ? entry.index : -1;
}

/* ---------- Toolbar: page pill and menu ---------- */

const actions = document.querySelector(".pdf-actions");
const pill = create("button", "pdf-page-pill");
pill.type = "button";
pill.id = "pdf-page-pill";
pill.setAttribute("aria-haspopup", "dialog");
pill.setAttribute("aria-expanded", "false");
pill.title = "Go to a page or section";
const pillPage = create("span", "pdf-pill-page", "Pages");
const pillLeft = create("span", "pdf-pill-left");
pill.append(pillPage, pillLeft);
actions?.prepend(pill);
// Where you are in the chapter: a slim line under the toolbar, and the
// pages left beside the page number.
const progress = ignored(create("div", "pdf-progress"));
progress.setAttribute("aria-hidden", "true");
progress.hidden = true;
progress.append(create("span"));
(document.querySelector(".pdf-toolbar") || document.body).append(progress);
let progressKey = "";
function showProgress(current, line) {
  let at = -1;
  for (let i = 0; i < chapterList.length && chapterList[i].index <= current; i++) at = i;
  const chapter = chapterList[at];
  const total = book.pdf?.numPages || book.rendered;
  if (!chapter || (!chapterList[at + 1] && !book.done)) {
    if (progressKey) { progressKey = ""; pillLeft.textContent = ""; progress.hidden = true; pill.title = "Go to a page or section"; }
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
  const key = `${chapter.index}:${left}:${percent}`;
  if (key === progressKey) return;
  progressKey = key;
  progress.hidden = false;
  progress.firstChild.style.transform = `scaleX(${fraction.toFixed(3)})`;
  pillLeft.textContent = left ? ` · ${left} left` : " · last page";
  pill.title = `${chapter.title} · ${percent}% · ${left ? `${left} page${left === 1 ? "" : "s"} left in this chapter` : "last page of this chapter"}`;
}

const menu = ignored(create("div", "pdf-goto"));
menu.hidden = true;
menu.setAttribute("role", "dialog");
menu.setAttribute("aria-label", "Go to");
const gotoForm = create("form", "pdf-goto-form");
const gotoInput = create("input");
gotoInput.type = "text";
gotoInput.placeholder = "Page (e.g. 12 or xiv)";
gotoInput.setAttribute("aria-label", "Book page");
gotoInput.autocomplete = "off";
const gotoButton = create("button", "", "Go");
gotoButton.type = "submit";
gotoForm.append(gotoInput, gotoButton);
const quick = create("div", "pdf-goto-quick");
const beginningButton = create("button", "", "Beginning of the book");
beginningButton.type = "button";
const contentsButton = create("button", "", "Contents");
contentsButton.type = "button";
quick.append(beginningButton, contentsButton);
const menuSections = create("ol", "pdf-goto-sections");
menu.append(gotoForm, quick, menuSections);
document.body.append(menu);

function setMenu(open) {
  menu.hidden = !open;
  pill.setAttribute("aria-expanded", String(open));
  if (open) {
    const rect = pill.getBoundingClientRect();
    menu.style.top = `${Math.round(rect.bottom + 8)}px`;
    menu.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;
    contentsButton.hidden = contentsIndex() < 0 && !generatedContents;
    gotoInput.value = "";
    gotoInput.focus();
  }
}

pill.addEventListener("click", event => {
  event.stopPropagation();
  setMenu(menu.hidden);
});
document.addEventListener("click", event => {
  if (!menu.hidden && !menu.contains(event.target) && event.target !== pill) setMenu(false);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !menu.hidden) { setMenu(false); pill.focus(); }
});
gotoForm.addEventListener("submit", event => {
  event.preventDefault();
  const index = goToBookPage(gotoInput.value);
  if (index < 0) {
    gotoInput.setCustomValidity("No such page in this book");
    gotoInput.reportValidity();
    setTimeout(() => gotoInput.setCustomValidity(""), 1500);
    return;
  }
  setMenu(false);
});
beginningButton.addEventListener("click", () => { setMenu(false); goToPage(beginningIndex()); });
contentsButton.addEventListener("click", () => {
  setMenu(false);
  if (contentsIndex() < 0 && generatedContents) goToElement(generatedContents);
  else goToPage(contentsIndex());
});

function renderMenuSections() {
  menuSections.replaceChildren(...railEntries.filter(entry => !entry.heading).map(entry => {
    const item = create("li", entry.level ? "pdf-goto-sub" : "");
    const button = create("button");
    button.type = "button";
    button.append(create("span", "", entry.title), create("span", "pdf-goto-page", labelFor(entry.index) || String(entry.index + 1)));
    if (isMostlyRtl(entry.title)) button.dir = "rtl";
    button.addEventListener("click", () => { setMenu(false); goToTitle(entry.title, entry.index); });
    item.append(button);
    return item;
  }));
}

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
    const label = labelFor(current);
    pillPage.textContent = label ? `p. ${label}` : `Page ${current + 1}`;
    showProgress(current, line);
    let active = -1, chapter = -1;
    railEntries.forEach((entry, position) => {
      if (entry.index > current) {
        const start = book.titleStarts.get(entry.index);
        if (!start?.isConnected || start.getBoundingClientRect().top > line) return;
      }
      if (entry.heading && entry.element?.isConnected && entry.index === current &&
          entry.element.getBoundingClientRect().top > line) return;
      active = position;
      if (!entry.level) chapter = position;
    });
    for (const button of rail.children) {
      const position = Number(button.dataset.position);
      button.classList.toggle("is-current", position === active);
      if (button.dataset.parent) button.classList.toggle("is-open", Number(button.dataset.parent) === chapter);
    }
  });
}
window.addEventListener("scroll", trackPosition, { passive: true });
window.addEventListener("resize", trackPosition, { passive: true });

/* ---------- Note popover ---------- */

const popover = ignored(create("div", "pdf-note-popover"));
popover.hidden = true;
popover.setAttribute("role", "dialog");
document.body.append(popover);
let popoverMarker = null;

function findNote(pageIndex, label) {
  for (const index of [pageIndex, pageIndex + 1, pageIndex - 1]) {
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
        blocks.push({ text: child.nivText ?? child.textContent, element: child });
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
  let chapter = null;
  for (const entry of chapterEntries()) {
    if (entry.index > page) break;
    if (!NOT_A_CHAPTER.test(entry.title)) chapter = entry;
  }
  const hit = Book.resolveEndnote(marker.dataset.note, chapter?.title || "", index.runs.get(marker) ?? -1, index.groups);
  return hit ? { ...hit, element: index.blocks[hit.note.block]?.element } : null;
}

if ("requestIdleCallback" in window) {
  document.addEventListener("niv:document-ready", () => {
    if (book.done) requestIdleCallback(() => buildEndnotes(), { timeout: 5000 });
  });
}

const backButton = ignored(create("button", "pdf-note-back", "↩ Back to the text"));
backButton.type = "button";
backButton.hidden = true;
document.body.append(backButton);
let backTo = null;
backButton.addEventListener("click", () => {
  backButton.hidden = true;
  if (backTo?.isConnected) {
    goToElement(backTo, Number(backTo.dataset.page), 0.4);
    flash(backTo);
  }
  backTo = null;
});

function flash(element) {
  element.classList.remove("pdf-flash");
  void element.offsetWidth;
  element.classList.add("pdf-flash");
  setTimeout(() => element.classList.remove("pdf-flash"), 1800);
}

function showNote(marker, pinned = false) {
  const label = marker.dataset.note;
  popoverMarker = marker;
  if (pinned) popover.dataset.pinned = ""; else delete popover.dataset.pinned;
  const local = findNote(Number(marker.dataset.page), label);
  const end = local ? null : findEndnote(marker);
  const text = local?.text || end?.note.text || "";
  popover.replaceChildren(create("span", "pdf-note-label", label));
  if (text) {
    popover.append(create("span", "", text));
    if (isMostlyRtl(text)) popover.dir = "rtl"; else popover.removeAttribute("dir");
    if (end) {
      const row = create("div", "pdf-note-actions");
      if (end.group.heading) row.append(create("span", "pdf-note-source", `Notes · ${end.group.heading}`));
      if (end.element) {
        const go = create("button", "", "Go to note");
        go.type = "button";
        go.addEventListener("click", () => {
          hideNote();
          backTo = marker;
          backButton.hidden = false;
          goToElement(end.element, -1, 0.3);
          flash(end.element);
        });
        row.append(go);
      }
      popover.append(row);
    }
  } else {
    popover.removeAttribute("dir");
    popover.append(create("span", "", "This note is in the notes section of the book."));
    const notes = chapterEntries().find(entry => NOTES_TITLE.test(entry.title));
    if (notes) {
      const go = create("button", "", "Go to Notes");
      go.type = "button";
      go.addEventListener("click", () => {
        hideNote();
        backTo = marker;
        backButton.hidden = false;
        goToPage(notes.index);
      });
      popover.append(go);
    }
  }
  popover.hidden = false;
  const rect = marker.getBoundingClientRect();
  const width = Math.min(400, window.innerWidth - 24);
  popover.style.width = `${width}px`;
  popover.style.left = `${Math.round(Math.min(Math.max(12, rect.left - width / 2), window.innerWidth - width - 12))}px`;
  const below = rect.bottom + 8;
  popover.style.top = `${Math.round(below + popover.offsetHeight > window.innerHeight ? Math.max(12, rect.top - popover.offsetHeight - 8) : below)}px`;
}

function hideNote() {
  popover.hidden = true;
  delete popover.dataset.pinned;
  popoverMarker = null;
}

// Hover: a short wait before showing; it stays while the pointer is on the
// marker or the note.
let hoverTimer = 0, hideTimer = 0;
function scheduleHide() {
  clearTimeout(hideTimer);
  if ("pinned" in popover.dataset) return;
  hideTimer = setTimeout(hideNote, 300);
}
documentRoot.addEventListener("pointerover", event => {
  const marker = event.target.closest?.(".pdf-note-ref");
  if (!marker || event.pointerType === "touch") return;
  clearTimeout(hideTimer);
  clearTimeout(hoverTimer);
  if (popoverMarker === marker && !popover.hidden) return;
  hoverTimer = setTimeout(() => showNote(marker), 200);
});
documentRoot.addEventListener("pointerout", event => {
  const marker = event.target.closest?.(".pdf-note-ref");
  if (!marker || marker.contains(event.relatedTarget)) return;
  clearTimeout(hoverTimer);
  if (!popover.contains(event.relatedTarget)) scheduleHide();
});
popover.addEventListener("pointerenter", () => clearTimeout(hideTimer));
popover.addEventListener("pointerleave", scheduleHide);
documentRoot.addEventListener("focusin", event => {
  const marker = event.target.closest?.(".pdf-note-ref");
  if (marker) { clearTimeout(hideTimer); showNote(marker); }
});
documentRoot.addEventListener("focusout", event => {
  if (event.target.closest?.(".pdf-note-ref") && !popover.contains(event.relatedTarget)) scheduleHide();
});

documentRoot.addEventListener("click", event => {
  const marker = event.target.closest?.(".pdf-note-ref");
  if (!marker) return;
  event.preventDefault();
  clearTimeout(hoverTimer);
  clearTimeout(hideTimer);
  showNote(marker, true);
});
documentRoot.addEventListener("keydown", event => {
  const marker = event.target.closest?.(".pdf-note-ref");
  if (marker && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); showNote(marker, true); }
});
document.addEventListener("click", event => {
  if (!popover.hidden && !popover.contains(event.target) && !event.target.closest?.(".pdf-note-ref")) hideNote();
});
document.addEventListener("keydown", event => { if (event.key === "Escape") hideNote(); });
window.addEventListener("scroll", () => { if (!popover.hidden) hideNote(); }, { passive: true });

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
    book.pages[pageNumber - 1] = { lines, width: viewport.width, height: viewport.height };
    updateBody(lines, pageNumber);
    while (book.rendered < pageNumber - LOOKAHEAD) renderNext();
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
  link.download = decodeURIComponent(originalUrl.split("/").pop()?.split("?")[0] || "document.pdf");
  link.click();
});

window.addEventListener("pagehide", () => {
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
});

async function loadPdf() {
  try {
    originalUrl = new URLSearchParams(location.search).get("url") || "";
    if (!originalUrl) throw new Error("No PDF source was provided.");

    // Shared loader (file-formats.js): fetch() for web PDFs, XHR for file://.
    // pdf.js takes ownership of the bytes it gets, so it reads a copy.
    pdfBytes = (await globalThis.NivFileFormats.loadUrlBytes(originalUrl)).bytes;
    downloadButton.disabled = false;

    const loadingTask = pdfjs.getDocument({
      data: pdfBytes.slice(),
      isEvalSupported: false,
      useWorkerFetch: false
    });
    const pdf = await loadingTask.promise;
    book.pdf = pdf;
    documentRoot.classList.add("pdf-book");
    if (pdf.fingerprints?.[0]) documentRoot.dataset.nivDocumentKey = pdf.fingerprints[0];
    const metadata = await pdf.getMetadata().catch(() => null);
    const metadataTitle = normalizeFragment(metadata?.info?.Title || "");
    const urlTitle = decodeURIComponent(originalUrl.split("/").pop()?.split("?")[0] || "");
    const title = metadataTitle || urlTitle || "PDF document";
    titleElement.textContent = title;
    document.title = `${title} — Niv PDF Reader`;
    statusElement.textContent = `Preparing pages… 0 of ${pdf.numPages}`;

    const labels = await pdf.getPageLabels().catch(() => null);
    book.labels = Book.bookPageLabels(labels, new Array(pdf.numPages).fill(null));
    book.pdfLabelsUsed = book.labels.some(Boolean);
    book.pdfLabels = book.pdfLabelsUsed ? labels : null;
    loadOutline(pdf).catch(() => {});

    await renderDocument(pdf);
    book.done = true;
    addOutlineContents();
    updateSections();
    statusElement.textContent = `PDF · ${pdf.numPages} page${pdf.numPages === 1 ? "" : "s"}`;
    setDocumentState("ready");
  } catch (error) {
    console.error("Niv PDF reader failed:", error);
    statusElement.textContent = "Can’t read this PDF";
    errorDetailElement.textContent = originalUrl.startsWith("file:")
      ? "For a file on your computer, turn on “Allow access to file URLs” in Niv’s details in chrome://extensions, then open it again."
      : "It may be a scanned image or need a sign-in.";
    errorElement.hidden = false;
    pill.hidden = true;
    setDocumentState("error");
  }
}

loadPdf();
