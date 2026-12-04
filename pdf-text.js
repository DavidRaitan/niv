// Turns pdf.js text items into readable paragraphs for Niv's PDF reader.
// PDFs only store glyph positions, so this file repairs what extraction breaks:
// letter-spaced headings ("R E V : J A N U A R Y"), words split at ligatures
// ("effec tive"), glued initials ("RICHARDS.RUBACK"), and the running headers,
// footers and page numbers that repeat on every page.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivPdfText = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function cleanSpaces(value) {
    return (value || "").replace(/[​-‍﻿]/g, "").replace(/ /g, " ");
  }

  function normalizeFragment(value) {
    return cleanSpaces(value).replace(/\s+/g, " ").trim();
  }

  // One glyph per token: wide tracking that pdf.js turned into spaces.
  function isLetterSpaced(tokens, advancePerGlyph) {
    if (tokens.length < 2) return false;
    // Spread far apart (a row of table cells), not tracked text.
    if (advancePerGlyph != null && advancePerGlyph > 1.4) return false;
    if (tokens.every(token => [...token].length === 1)) {
      return tokens.length >= 3 || tokens.some(token => !/\p{L}/u.test(token));
    }
    // "N2 -2 1 5 -0 32": short pieces of a code or number, never prose.
    const single = tokens.filter(token => [...token].length === 1).length;
    return tokens.length >= 4 &&
      tokens.every(token => [...token].length <= 2) &&
      single * 3 >= tokens.length &&
      tokens.some(token => /\d/.test(token)) &&
      !tokens.some(token => /\p{Ll}/u.test(token));
  }

  // Undo letter-spacing inside one text item. Wider gaps (two or more spaces)
  // are real word breaks and stay.
  function collapseLetterSpacing(value, item) {
    const raw = cleanSpaces(value);
    const glyphs = raw.replace(/\s+/g, "").length;
    const size = item ? Math.abs(Number(item.transform?.[3])) || Number(item.height) || 0 : 0;
    const advance = item && size && glyphs ? (Number(item.width) || 0) / (glyphs * size) : null;
    return raw.split(/\s{2,}/).map(group => {
      const tokens = group.trim().split(/\s+/).filter(Boolean);
      return isLetterSpaced(tokens, advance) ? tokens.join("") : tokens.join(" ");
    }).filter(Boolean).join(" ");
  }

  function finishLine(lines, currentLine) {
    const text = normalizeFragment(currentLine.parts.join(""));
    if (text) lines.push({ text, x: currentLine.x, y: currentLine.y, height: currentLine.height });
    currentLine.parts = [];
    currentLine.x = 0;
    currentLine.y = 0;
    currentLine.height = 0;
    currentLine.lastXEnd = null;
  }

  function textItemsToLines(items) {
    const lines = [];
    const currentLine = { parts: [], x: 0, y: 0, height: 0, lastXEnd: null };

    for (const item of items || []) {
      if (typeof item?.str !== "string") continue;

      const text = collapseLetterSpacing(item.str, item);
      const x = Number(item.transform?.[4]) || 0;
      const y = Number(item.transform?.[5]) || 0;
      const height = Math.max(1, Math.abs(Number(item.transform?.[3])) || Number(item.height) || 1);
      const hasCurrentLine = currentLine.parts.length > 0;
      const yTolerance = Math.max(2, Math.min(currentLine.height || height, height) * 0.55);

      if (hasCurrentLine && Math.abs(y - currentLine.y) > yTolerance) finishLine(lines, currentLine);

      if (text) {
        if (!currentLine.parts.length) {
          currentLine.x = x;
          currentLine.y = y;
          currentLine.height = height;
        } else {
          const previousText = currentLine.parts[currentLine.parts.length - 1];
          const gap = currentLine.lastXEnd == null ? 0 : x - currentLine.lastXEnd;
          const startsWithPunctuation = /^[,.;:!?%)\]}]/.test(text);
          const needsSpace = !/\s$/.test(previousText) && !startsWithPunctuation && gap > Math.max(1, height * 0.08);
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

  // Endings that are never words on their own, so "effec tive" can only be one
  // word split where a ligature (ti, fi, ff, fl) or kerning broke the text.
  const SPLIT_TAIL = new RegExp(
    "(\\p{Ll}{2,}) (" + [
      "ti(?:ve|ves|vely|veness|on|ons|onal|onally|oned|oning|al|ally|ent|ents|ence|ate|ated|ates|ating|ation|ations|tude|tudes)",
      "fi(?:cant|cantly|ce|ces|cial|cially|cation|cations|ed|es|er|ers)",
      "ff(?:ect|ects|ective|ectively|ice|ices|icer|icers|ered|ering|ort|orts|erent|erence|erences|icult|iculty)",
      "fl(?:ect|ected|ects|ection|uence|uenced|uential)",
      "ment|ments|ness|nesses"
    ].join("|") + ")(?![\\p{L}])", "gu");

  function repairWords(text) {
    return (text || "")
      .replace(SPLIT_TAIL, "$1$2")
      // "RICHARDS.RUBACK" → "RICHARD S. RUBACK" (a middle initial lost its spaces).
      .replace(/(^|\s)([A-Z]{3,})([A-Z])\.([A-Z]{2,})(?=\s|$)/g, (match, lead, first, initial, last) =>
        /^(?:COM|ORG|NET|EDU|GOV|IO|CO|UK)$/.test(last) ? match : `${lead}${first} ${initial}. ${last}`);
  }

  // Paragraphs with their font size: [{ text, size }].
  function linesToBlocks(lines) {
    const paragraphs = [];
    let paragraph = "";
    let size = 0;
    let previousLine = null;

    const flush = () => {
      const text = repairWords(normalizeFragment(paragraph));
      if (text) paragraphs.push({ text, size });
      paragraph = "";
    };

    for (const line of lines) {
      if (!previousLine) {
        paragraph = line.text;
        size = line.height;
        previousLine = line;
        continue;
      }
      const lineHeight = Math.max(previousLine.height, line.height, 1);
      const verticalGap = Math.abs(previousLine.y - line.y);
      const indentChange = Math.abs(previousLine.x - line.x);
      const sizeChange = Math.abs(previousLine.height - line.height) / lineHeight;
      const startsNewParagraph =
        verticalGap > lineHeight * 1.85 ||
        sizeChange > 0.2 ||
        (indentChange > lineHeight * 1.8 && /[.!?:]$/.test(previousLine.text)) ||
        // A new list item ("2.", "b)", "•") after a finished sentence.
        (/[.!?:;]$/.test(previousLine.text) && /^(?:\d{1,2}[.)]|[a-z][.)]|[•·▪◦‣●■–-])\s/u.test(line.text));

      if (startsNewParagraph) {
        flush();
        paragraph = line.text;
        size = line.height;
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

  function linesToParagraphs(lines) {
    return linesToBlocks(lines).map(block => block.text);
  }

  // Blocks set clearly larger than the page's body text and short enough to be
  // a title: shown (and read) as headings instead of running into the paragraph.
  function headingIndexes(blocks) {
    const sizes = [];
    for (const block of blocks) for (let i = 0; i < Math.ceil(block.text.length / 40); i++) sizes.push(block.size);
    sizes.sort((a, b) => a - b);
    const body = sizes[Math.floor(sizes.length / 2)] || 0;
    const headings = new Set();
    blocks.forEach((block, index) => {
      if (body && block.size >= body * 1.2 && block.text.length <= 140 && !/[.,;]$/.test(block.text)) headings.add(index);
    });
    return headings;
  }

  const PAGE_NUMBER = /^(?:(?:page|p\.|pág\.?|página|עמוד)\s*)?[-–—]?\s*\d{1,4}\s*[-–—]?(?:\s*(?:of|\/|de|מתוך)\s*\d{1,4})?$/iu;
  const runningKey = text => normalizeFragment(text).toLowerCase().replace(/\d+/g, "#");

  // Which paragraphs are page furniture: page numbers, and headers or footers
  // that repeat near the top or bottom of many pages. `pages` is an array of
  // arrays of paragraph strings; returns a matching array of Sets of indexes.
  function findRunningParagraphs(pages, edge = 3) {
    const counts = new Map();
    const edgeIndexes = paragraphs => {
      const indexes = new Set();
      for (let i = 0; i < Math.min(edge, paragraphs.length); i++) indexes.add(i);
      for (let i = Math.max(0, paragraphs.length - edge); i < paragraphs.length; i++) indexes.add(i);
      return indexes;
    };
    const textOf = paragraph => (typeof paragraph === "string" ? paragraph : paragraph?.text || "");
    const sizeOf = paragraph => (typeof paragraph === "string" ? 0 : Number(paragraph?.size) || 0);
    const sizes = new Map();
    for (const paragraphs of pages) {
      const seen = new Set();
      for (const index of edgeIndexes(paragraphs)) {
        const key = runningKey(textOf(paragraphs[index]));
        if (!seen.has(key)) (sizes.get(key) || sizes.set(key, []).get(key)).push(sizeOf(paragraphs[index]));
        seen.add(key);
      }
      for (const key of seen) counts.set(key, (counts.get(key) || 0) + 1);
    }
    const usualSize = key => {
      const list = [...(sizes.get(key) || [])].sort((a, b) => a - b);
      return list[Math.floor(list.length / 2)] || 0;
    };
    const minimum = Math.max(3, Math.ceil(pages.length * 0.4));
    return pages.map(paragraphs => {
      const running = new Set();
      for (const index of edgeIndexes(paragraphs)) {
        const text = normalizeFragment(textOf(paragraphs[index]));
        const key = runningKey(text);
        const size = sizeOf(paragraphs[index]), usual = usualSize(key);
        const sameSize = !size || !usual || size <= usual * 1.3;
        const repeats = text.length <= 260 && pages.length >= 3 && (counts.get(key) || 0) >= minimum && sameSize;
        if (PAGE_NUMBER.test(text) || repeats) running.add(index);
      }
      return running;
    });
  }

  // A real sentence, not a label, code or heading: used to pick samples.
  function looksLikeProse(text) {
    const clean = normalizeFragment(text);
    const words = clean.split(" ").filter(word => /\p{L}{2,}/u.test(word));
    const letters = (clean.match(/\p{L}/gu) || []).length;
    return words.length >= 10 && letters / Math.max(clean.replace(/\s/g, "").length, 1) >= 0.75 &&
      (/\p{Ll}/u.test(clean) || /[֐-׿]/u.test(clean));
  }

  return { normalizeFragment, collapseLetterSpacing, textItemsToLines, linesToBlocks, linesToParagraphs, headingIndexes, repairWords, findRunningParagraphs, looksLikeProse };
});
