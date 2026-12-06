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

// Text repair lives in pdf-text.js (loaded first as a classic script, tested in Node).
const { normalizeFragment, textItemsToLines, linesToBlocks, headingIndexes, findRunningParagraphs } = globalThis.NivPdfText;

function isMostlyRtl(text) {
  const letters = text.match(/\p{L}/gu) || [];
  const rtlLetters = text.match(/[\u0590-\u08FF]/g) || [];
  return rtlLetters.length / Math.max(letters.length, 1) >= 0.3;
}

async function renderPage(pdfDocument, pageNumber, section) {
  const page = await pdfDocument.getPage(pageNumber);
  const textContent = await page.getTextContent({ disableNormalization: false });
  const paragraphs = linesToBlocks(textItemsToLines(textContent.items));

  if (!paragraphs.length) {
    const empty = document.createElement("p");
    empty.className = "pdf-page-empty";
    empty.dataset.nivIgnore = "";
    empty.textContent = "No selectable text was found on this page. It may be a scanned image.";
    section.appendChild(empty);
    page.cleanup();
    return;
  }

  const headings = headingIndexes(paragraphs);
  for (const [index, { text, size }] of paragraphs.entries()) {
    const paragraph = document.createElement(headings.has(index) ? "h3" : "p");
    if (headings.has(index)) paragraph.className = "pdf-heading";
    paragraph.textContent = text;
    paragraph.nivSize = size;
    if (isMostlyRtl(text)) paragraph.dir = "rtl";
    section.appendChild(paragraph);
  }
  page.cleanup();
}

async function renderDocument(pdfDocument) {
  const sections = [];
  for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber++) {
    const section = document.createElement("section");
    section.className = "pdf-page";
    section.dataset.pageNumber = String(pageNumber);

    const pageLabel = document.createElement("h2");
    pageLabel.className = "pdf-page-number";
    pageLabel.dataset.nivIgnore = "";
    pageLabel.textContent = `Page ${pageNumber}`;
    section.appendChild(pageLabel);
    documentRoot.appendChild(section);
    sections.push(section);
  }

  let nextPage = 1;
  let renderedPages = 0;
  const workerCount = Math.min(3, pdfDocument.numPages);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextPage <= pdfDocument.numPages) {
      const pageNumber = nextPage++;
      await renderPage(pdfDocument, pageNumber, sections[pageNumber - 1]);
      renderedPages++;
      statusElement.textContent = `Preparing text… ${renderedPages} of ${pdfDocument.numPages} pages`;
    }
  });
  await Promise.all(workers);
  markRunningParagraphs(sections);
}

// Headers, footers and page numbers that repeat on every page stay visible but
// muted, and Niv skips them when reading aloud or making an audiobook.
function markRunningParagraphs(sections) {
  const pages = sections.map(section => [...section.querySelectorAll(":scope > p:not(.pdf-page-empty)")]);
  const running = findRunningParagraphs(pages.map(paragraphs => paragraphs.map(paragraph => ({ text: paragraph.textContent, size: paragraph.nivSize }))));
  pages.forEach((paragraphs, page) => {
    for (const index of running[page]) {
      paragraphs[index].classList.add("pdf-running");
      paragraphs[index].dataset.nivIgnore = "";
    }
  });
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
    pdfBytes = (await globalThis.NivFileFormats.loadUrlBytes(originalUrl)).bytes;
    downloadButton.disabled = false;

    const loadingTask = pdfjs.getDocument({
      data: pdfBytes,
      isEvalSupported: false,
      useWorkerFetch: false
    });
    const pdfDocument = await loadingTask.promise;
    const metadata = await pdfDocument.getMetadata().catch(() => null);
    const metadataTitle = normalizeFragment(metadata?.info?.Title || "");
    const urlTitle = decodeURIComponent(originalUrl.split("/").pop()?.split("?")[0] || "");
    const title = metadataTitle || urlTitle || "PDF document";
    titleElement.textContent = title;
    document.title = `${title} — Niv PDF Reader`;
    statusElement.textContent = `Preparing text… 0 of ${pdfDocument.numPages} pages`;

    await renderDocument(pdfDocument);
    statusElement.textContent = `PDF · ${pdfDocument.numPages} page${pdfDocument.numPages === 1 ? "" : "s"}`;
    document.documentElement.dataset.nivDocumentState = "ready";
    document.dispatchEvent(new CustomEvent("niv:document-ready"));
  } catch (error) {
    console.error("Niv PDF reader failed:", error);
    statusElement.textContent = "Can’t read this PDF";
    errorDetailElement.textContent = originalUrl.startsWith("file:")
      ? "For a file on your computer, turn on “Allow access to file URLs” in Niv’s details in chrome://extensions, then open it again."
      : "It may be a scanned image or need a sign-in.";
    errorElement.hidden = false;
    document.documentElement.dataset.nivDocumentState = "error";
    document.dispatchEvent(new CustomEvent("niv:document-ready"));
  }
}

loadPdf();
