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
let loadedFromMimeStream = false;

function normalizeFragment(value) {
  return (value || "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\u00A0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function finishLine(lines, currentLine) {
  const text = normalizeFragment(currentLine.parts.join(""));
  if (text) {
    lines.push({
      text,
      x: currentLine.x,
      y: currentLine.y,
      height: currentLine.height
    });
  }
  currentLine.parts = [];
  currentLine.x = 0;
  currentLine.y = 0;
  currentLine.height = 0;
  currentLine.lastXEnd = null;
}

function textItemsToLines(items) {
  const lines = [];
  const currentLine = { parts: [], x: 0, y: 0, height: 0, lastXEnd: null };

  for (const item of items) {
    if (typeof item?.str !== "string") continue;

    const text = normalizeFragment(item.str);
    const x = Number(item.transform?.[4]) || 0;
    const y = Number(item.transform?.[5]) || 0;
    const height = Math.max(1, Math.abs(Number(item.transform?.[3])) || Number(item.height) || 1);
    const hasCurrentLine = currentLine.parts.length > 0;
    const yTolerance = Math.max(2, Math.min(currentLine.height || height, height) * 0.55);

    if (hasCurrentLine && Math.abs(y - currentLine.y) > yTolerance) {
      finishLine(lines, currentLine);
    }

    if (text) {
      if (!currentLine.parts.length) {
        currentLine.x = x;
        currentLine.y = y;
        currentLine.height = height;
      } else {
        const previousText = currentLine.parts[currentLine.parts.length - 1];
        const gap = currentLine.lastXEnd == null ? 0 : x - currentLine.lastXEnd;
        const startsWithPunctuation = /^[,.;:!?%)\]}]/.test(text);
        const needsSpace =
          !/\s$/.test(previousText) &&
          !startsWithPunctuation &&
          gap > Math.max(1, height * 0.08);
        if (needsSpace) currentLine.parts.push(" ");
        currentLine.height = Math.max(currentLine.height, height);
      }

      currentLine.parts.push(text);
      currentLine.lastXEnd = x + Math.max(0, Number(item.width) || 0);
    }

    if (item.hasEOL) finishLine(lines, currentLine);
  }

  finishLine(lines, currentLine);
  return lines;
}

function linesToParagraphs(lines) {
  const paragraphs = [];
  let paragraph = "";
  let previousLine = null;

  const flush = () => {
    const text = normalizeFragment(paragraph);
    if (text) paragraphs.push(text);
    paragraph = "";
  };

  for (const line of lines) {
    if (!previousLine) {
      paragraph = line.text;
      previousLine = line;
      continue;
    }

    const lineHeight = Math.max(previousLine.height, line.height, 1);
    const verticalGap = Math.abs(previousLine.y - line.y);
    const indentChange = Math.abs(previousLine.x - line.x);
    const sizeChange = Math.abs(previousLine.height - line.height) / lineHeight;
    const startsNewParagraph =
      verticalGap > lineHeight * 1.85 ||
      sizeChange > 0.3 ||
      (indentChange > lineHeight * 1.8 && /[.!?:]$/.test(previousLine.text));

    if (startsNewParagraph) {
      flush();
      paragraph = line.text;
    } else if (/-$/.test(paragraph) && /^[\p{Ll}]/u.test(line.text)) {
      paragraph = paragraph.slice(0, -1) + line.text;
    } else {
      paragraph += " " + line.text;
    }
    previousLine = line;
  }

  flush();
  return paragraphs;
}

function isMostlyRtl(text) {
  const letters = text.match(/\p{L}/gu) || [];
  const rtlLetters = text.match(/[\u0590-\u08FF]/g) || [];
  return rtlLetters.length / Math.max(letters.length, 1) >= 0.3;
}

async function renderPage(pdfDocument, pageNumber, section) {
  const page = await pdfDocument.getPage(pageNumber);
  const textContent = await page.getTextContent({ disableNormalization: false });
  const paragraphs = linesToParagraphs(textItemsToLines(textContent.items));

  if (!paragraphs.length) {
    const empty = document.createElement("p");
    empty.className = "pdf-page-empty";
    empty.dataset.nivIgnore = "";
    empty.textContent = "No selectable text was found on this page. It may be a scanned image.";
    section.appendChild(empty);
    page.cleanup();
    return;
  }

  for (const text of paragraphs) {
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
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
}

async function openNativeViewer() {
  if (loadedFromMimeStream && extensionApi?.mimeHandler?.abortAndFallbackToNativeHandler) {
    await extensionApi.mimeHandler.abortAndFallbackToNativeHandler();
    return;
  }
  if (originalUrl && extensionApi?.runtime) {
    await extensionApi.runtime.sendMessage({ type: "OPEN_NATIVE_PDF", url: originalUrl });
  }
}

nativeViewerButton.addEventListener("click", openNativeViewer);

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
    let sourceUrl = "";
    if (extensionApi?.mimeHandler?.getStreamInfo) {
      try {
        const streamInfo = await extensionApi.mimeHandler.getStreamInfo();
        loadedFromMimeStream = true;
        originalUrl = streamInfo.originalUrl || "";
        sourceUrl = streamInfo.streamUrl;
        if (streamInfo.embedded) document.body.classList.add("embedded-view");
      } catch (error) {
      }
    }
    if (!sourceUrl) {
      originalUrl = new URLSearchParams(location.search).get("url") || "";
      sourceUrl = originalUrl;
    }
    if (!sourceUrl) throw new Error("No PDF source was provided.");

    const response = await fetch(sourceUrl, { credentials: "include" });
    if (!response.ok) throw new Error(`Could not read PDF stream (${response.status}).`);
    pdfBytes = new Uint8Array(await response.arrayBuffer());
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
    statusElement.textContent = `${pdfDocument.numPages} page${pdfDocument.numPages === 1 ? "" : "s"} ready`;
    document.documentElement.dataset.nivDocumentState = "ready";
    document.dispatchEvent(new CustomEvent("niv:document-ready"));
  } catch (error) {
    console.error("Niv PDF reader failed:", error);
    statusElement.textContent = "Could not prepare this PDF";
    errorDetailElement.textContent = originalUrl.startsWith("file:")
      ? "For a local PDF, open Niv’s extension details, enable ‘Allow access to file URLs,’ then reopen the file."
      : "The PDF may require a sign-in, contain only scanned images, or use an unsupported format. You can open it in Chrome’s original viewer.";
    errorElement.hidden = false;
    document.documentElement.dataset.nivDocumentState = "error";
    document.dispatchEvent(new CustomEvent("niv:document-ready"));
  }
}

loadPdf();
