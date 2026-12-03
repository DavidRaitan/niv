(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivGeometry = api;
})(globalThis, function () {
  "use strict";

  function normalize(text) {
    return String(text || "").replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
      .replace(/\s+/g, " ").trim();
  }

  // Matching ignores layout-only whitespace, but retains original UTF-16
  // indices for speech boundaries and partial selections.
  function canonical(text) {
    let value = "";
    const offsets = [];
    for (let i = 0; i < text.length; i++) {
      if (/[\s\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/u.test(text[i])) continue;
      value += text[i];
      offsets.push(i);
    }
    return { value, offsets };
  }

  function isRtl(text) {
    const first = String(text).match(/\p{L}/u)?.[0] || "";
    return /[\u0590-\u08FF]/u.test(first);
  }

  // Keep the visible play glyph comfortably clear of the text. The outer
  // target is deliberately larger than the glyph, so this is measured from
  // the glyph rather than merely from the button box.
  const BUTTON_TEXT_GAP = 14;

  function buttonPosition(rect, rtl, size, viewportWidth, viewportHeight) {
    // Center the visible glyph (26px) on the first line, independent of the
    // much wider paragraph/page container and its padding or alignment.
    const inset = (size - 26) / 2;
    const left = rtl
      ? rect.right + BUTTON_TEXT_GAP - inset
      : rect.left - 26 - BUTTON_TEXT_GAP - inset;
    return {
      left: Math.max(2, Math.min(left, viewportWidth - size - 2)),
      top: Math.max(2, Math.min((rect.top + rect.bottom - size) / 2, viewportHeight - size - 2))
    };
  }

  // Return both gutters in reading-order preference. Callers can reject the
  // preferred side when a page control already occupies it instead of laying
  // an invisible TTS hit target over that control.
  function buttonPositions(rect, rtl, size, viewportWidth, viewportHeight) {
    const positions = [
      buttonPosition(rect, rtl, size, viewportWidth, viewportHeight),
      buttonPosition(rect, !rtl, size, viewportWidth, viewportHeight)
    ];
    return positions.filter((position, index) => !positions.slice(0, index).some(previous =>
      previous.left === position.left && previous.top === position.top
    ));
  }

  function firstTextLine(element) {
    const doc = element.ownerDocument;
    const walker = doc.createTreeWalker(element, 4, {
      acceptNode(node) {
        if (!normalize(node.nodeValue) || node.parentElement?.closest(
          "[data-niv-ignore], button, script, style, [hidden], [aria-hidden='true']"
        )) return 2;
        return 1;
      }
    });
    let first = null;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const range = doc.createRange();
      const start = node.nodeValue.search(/\S/u);
      range.setStart(node, Math.max(0, start));
      range.setEnd(node, node.nodeValue.trimEnd().length);
      for (const rect of range.getClientRects()) {
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (!first) first = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          rtl: getComputedStyle(node.parentElement).direction === "rtl" || isRtl(node.nodeValue) };
        else if (Math.abs(rect.top - first.top) < Math.min(rect.height, first.bottom - first.top) * 0.65) {
          first.left = Math.min(first.left, rect.left);
          first.right = Math.max(first.right, rect.right);
          first.bottom = Math.max(first.bottom, rect.bottom);
        } else return first;
      }
    }
    return first;
  }

  function intersects(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  // Resolve repeated text with both adjacent runs. Never map an ambiguous
  // short word to an unrelated occurrence elsewhere in the document.
  function alignRuns(source, runs) {
    const full = canonical(source);
    const parts = runs.map(run => canonical(run.text));
    let cursor = 0;
    return runs.map((run, index) => {
      const part = parts[index];
      if (!part.value) return { ...run, sourceOffsets: [] };
      const next = parts.slice(index + 1, index + 5).map(p => p.value).join("").slice(0, 100);
      let found = full.value.indexOf(part.value + next, cursor);
      if (found < 0) found = full.value.indexOf(part.value, cursor);
      if (found < 0) {
        const unique = full.value.indexOf(part.value);
        if (unique >= 0 && full.value.indexOf(part.value, unique + 1) < 0) found = unique;
      }
      if (found < 0) return { ...run, sourceOffsets: [] };
      cursor = found + part.value.length;
      const sourceOffsets = new Array(run.text.length).fill(null);
      part.offsets.forEach((offset, i) => { sourceOffsets[offset] = full.offsets[found + i]; });
      return { ...run, sourceOffsets, start: full.offsets[found], end: full.offsets[cursor - 1] + 1 };
    });
  }

  function selectedRange(runs, rectangles) {
    const offsets = [];
    for (const run of runs) for (let i = 0; i < run.chars.length; i++) {
      const box = run.chars[i];
      const offset = run.sourceOffsets[i];
      if (!box || !Number.isInteger(offset)) continue;
      const center = { left: (box.left + box.right) / 2 - .1, right: (box.left + box.right) / 2 + .1,
        top: box.top + (box.bottom - box.top) * .4, bottom: box.top + (box.bottom - box.top) * .6 };
      if (rectangles.some(rect => intersects(center, rect))) offsets.push(offset);
    }
    return offsets.length ? { start: Math.min(...offsets), end: Math.max(...offsets) + 1 } : null;
  }

  return { normalize, canonical, isRtl, buttonPosition, buttonPositions, firstTextLine,
    intersects, alignRuns, selectedRange };
});
