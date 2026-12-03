(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivGeometry = api;
})(globalThis, function () {
  "use strict";

  const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

  function normalize(text) {
    return String(text || "").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  }

  // Like normalize, but a whitespace run that contains a line break or tab
  // becomes one "\n" instead of one space. Paragraphs, headings, list items
  // and table cells keep their boundaries (natural pauses, per-paragraph
  // language detection), while every offset stays identical to normalize():
  // normalizeLines(text).replace(/\n/g, " ") === normalize(text).
  function normalizeLines(text) {
    return String(text || "").replace(INVISIBLE, "")
      .replace(/\s+/g, run => /[\n\r\t\v\f\u2028\u2029]/.test(run) ? "\n" : " ").trim();
  }

  function commentName(index) {
    let name = "";
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(97 + (n - 1) % 26) + name;
    return name;
  }

  // The Docs plain-text export appends comment bodies after the document
  // ("[a]Please fix", "[b]...") and leaves "[a]" markers in the text. Remove
  // both, but only when every trailing marker is also anchored in the body,
  // so genuine bracketed text is never touched.
  function cleanDocsExport(text) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const marker = /^\uFEFF?\[([a-z]{1,3})\]/;
    let start = -1;
    for (let i = lines.length - 1; i >= 0; i--) if (/^\uFEFF?\[a\]/.test(lines[i])) { start = i; break; }
    if (start <= 0) return lines.join("\n");
    const body = lines.slice(0, start).join("\n");
    const names = lines.slice(start).map(line => line.match(marker)?.[1]).filter(Boolean);
    // Docs letters comments a, b, c... in order and appends the marker
    // directly to the commented text ("word[a]").
    const sequence = names.every((name, i) => name === commentName(i));
    if (!sequence || !names.every(name => new RegExp(`\\S\\[${name}\\]`).test(body))) return lines.join("\n");
    // Footnote bodies ("[1]...") that follow the comments stay readable.
    const kept = [];
    let inComment = false;
    for (const line of lines.slice(start)) {
      if (marker.test(line)) inComment = true;
      else if (/^\[\d+\]/.test(line)) inComment = false;
      if (!inComment) kept.push(line);
    }
    const anchors = new RegExp(`\\[(?:${[...new Set(names)].join("|")})\\]`, "g");
    return [body.replace(anchors, ""), ...kept].join("\n");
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

  let canonicalCache = { text: null, value: null };
  function canonicalSource(text) {
    if (canonicalCache.text !== text) canonicalCache = { text, value: canonical(text) };
    return canonicalCache.value;
  }

  // Resolve repeated text with both adjacent runs. Never map an ambiguous
  // short word to an unrelated occurrence elsewhere in the document: page
  // numbers, headers and footers are painted on the page but are not in the
  // export, and must not drag the cursor ahead (which unmapped the rest of
  // the page and made the highlight disappear or drift).
  // startOffset is a source offset where the first run is expected to begin.
  function alignRuns(source, runs, startOffset = 0) {
    const full = canonicalSource(source);
    const parts = runs.map(run => canonical(run.text));
    let cursor = 0;
    while (cursor < full.offsets.length && full.offsets[cursor] < startOffset) cursor++;
    let anchored = cursor > 0;
    return runs.map((run, index) => {
      const part = parts[index];
      if (!part.value) return { ...run, sourceOffsets: [] };
      const following = parts.slice(index + 1, index + 5).map(p => p.value);
      let found = -1;
      for (const count of [4, 1]) {
        const next = following.slice(0, count).join("").slice(0, 100);
        if (!next) break;
        found = full.value.indexOf(part.value + next, cursor);
        if (found >= 0) break;
      }
      let moves = true;
      if (found < 0) {
        const alone = full.value.indexOf(part.value, cursor);
        const near = anchored && alone >= 0 && alone - cursor <= 40;
        const unverifiable = !following.join("") && !anchored && part.value.length >= 4;
        if (alone >= 0 && (part.value.length >= 12 || near || unverifiable)) found = alone;
      }
      if (found < 0 && part.value.length >= 6) {
        const unique = full.value.indexOf(part.value);
        if (unique >= 0 && full.value.indexOf(part.value, unique + 1) < 0) { found = unique; moves = found >= cursor; }
      }
      if (found < 0) return { ...run, sourceOffsets: [] };
      // Footnotes are painted at the bottom of their page but exported at
      // the end of the document. A far jump maps the run without moving the
      // cursor, so the next page's lines are still found after it.
      if (anchored && found - cursor > 600) moves = false;
      const end = found + part.value.length;
      if (moves) { cursor = end; anchored = true; }
      const sourceOffsets = new Array(run.text.length).fill(null);
      part.offsets.forEach((offset, i) => { sourceOffsets[offset] = full.offsets[found + i]; });
      return { ...run, sourceOffsets, start: full.offsets[found], end: full.offsets[end - 1] + 1 };
    });
  }

  function lineDirection(runs) {
    let rtl = 0, ltr = 0;
    for (const run of runs) {
      rtl += (String(run.text).match(/[\u0590-\u08FF]/gu) || []).length;
      ltr += (String(run.text).match(/[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF]/gu) || []).length;
    }
    return rtl > ltr;
  }

  // Reading order for painted runs: top to bottom, then along each line in
  // the line's own direction. A Hebrew line containing an English word or a
  // number is read right to left as a whole (comparing each pair by its own
  // direction gave an inconsistent, effectively random order).
  function orderRuns(runs) {
    const sorted = [...runs].sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
    const lines = [];
    for (const run of sorted) {
      const line = lines[lines.length - 1];
      const height = Math.min(run.rect.bottom - run.rect.top, line ? line.bottom - line.top : Infinity);
      if (line && Math.abs(run.rect.top - line.top) <= height * .5) {
        line.runs.push(run); line.bottom = Math.max(line.bottom, run.rect.bottom);
      } else lines.push({ top: run.rect.top, bottom: run.rect.bottom, runs: [run] });
    }
    return lines.flatMap(line => {
      const rtl = lineDirection(line.runs);
      return line.runs.sort((a, b) => rtl ? b.rect.right - a.rect.right : a.rect.left - b.rect.left);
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

  return { normalize, normalizeLines, cleanDocsExport, canonical, isRtl, buttonPosition, buttonPositions,
    firstTextLine, intersects, alignRuns, orderRuns, lineDirection, selectedRange };
});
