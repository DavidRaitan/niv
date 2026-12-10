// Niv file reader worker: parses .docx, .epub, Markdown and plain text into
// a book (file-formats.js + file-book.js) off the page's main thread, so a
// large book never freezes the reader while it opens.
importScripts("file-formats.js", "text-quality.js", "file-book.js");

self.onmessage = async event => {
  const { id, bytes, kind, contentType } = event.data || {};
  try {
    const book = await self.NivFileBook.parseFile(new Uint8Array(bytes), kind, contentType);
    self.postMessage({ id, book });
  } catch (error) {
    self.postMessage({ id, error: error?.message || String(error) });
  }
};
