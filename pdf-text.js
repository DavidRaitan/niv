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
    return repairLigatures(cleanSpaces(value)).replace(/\s+/g, " ").trim();
  }

  // Ligatures. Real ligature characters (ﬁ ﬂ ﬀ ﬃ ﬄ) become plain letters. Fonts
  // with no Unicode map for their ligature glyphs reach pdf.js as U+0000
  // ("Scienti\0c"); which ligature it was is lost, so it is rebuilt from the
  // spelling around it (checked against a word list; see tests/reader-1-12-2.test.js):
  //  - at the end of a word it is "ff" (off, staff);
  //  - after a doubling prefix (a-, e-, o-, su-, di-: affect, office,
  //    different) or a short stem of consonants and one vowel (bu-, co-,
  //    tra-, shu-: buffer, coffee, traffic, shuffle) it is a double f: "ffl"
  //    before i (affliction, offline), "ffi" before c, n, d, r, t, x, m, g
  //    (office, traffic, muffin), "ffl" in a few -ffle stems (baffle,
  //    shuffle), else "ff" (effect, buffalo, stuffed);
  //  - otherwise "fi" in -ified/-ifies (satisfied), field, fierce, fiery,
  //    "fl" before a vowel (reflect, influence, conflict) and "fi" before a
  //    consonant (scientific, definition, confident).
  const LIGATURE_CHARS = { "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st" };
  const DOUBLING_PREFIX = /^(?:a|e|o|su|di)$/i;
  const OUTER_PREFIX = /^(?:un|in|non|re|dis|mis|over|under|out|counter|co(?=e))(?=\p{L})/iu;
  // One syllable that can begin a word: a consonant (or a cluster such as
  // "st", "shr") and one vowel.
  const SHORT_STEM = /^(?:[bcdghjklmnpqrstvwz]|bl|br|ch|cl|cr|dr|gl|gr|pl|pr|sc|sh|sk|sl|sm|sn|sp|st|sw|th|tr|wh|wr|scr|shr|spr|str|squ)[aeiou]$/i;
  const SINGLE_F_STEM = /^(?:re|de|pre|pro|be)$/i;
  const FFL_STEM = /^(?:ba|ra|wa|sha|shu|mu|ru|scu|snu|tru|whi|pi|sni|snu)$/i;
  const FL_STEM = /^(?:ri|tri|sti)$/i;
  function guessLigature(before, after) {
    const next = after.charAt(0).toLowerCase();
    if (!next || !/\p{L}/u.test(next)) return "ff";
    const stem = before.replace(OUTER_PREFIX, "") || before;
    const double = DOUBLING_PREFIX.test(stem) || (SHORT_STEM.test(stem) && !SINGLE_F_STEM.test(stem));
    if (double) {
      if (FL_STEM.test(stem) && /^(?:e|ed|es|er|ers|i)/i.test(after) && !/^en/i.test(after)) return "fl";
      if (next === "i") return "ffl";
      if (next === "u" && /^[ae]$/i.test(stem) && /^u[ex]/i.test(after)) return "ffl";
      if (FFL_STEM.test(stem) && /^(?:e|ed|es|er|ers|ers)$/i.test(after)) return "ffl";
      // ff never comes before l (that is the ffl glyph); "ffr" is ffi only in affirm.
      if (/^(?:ness|less|r(?!m))/i.test(after)) return "ff";
      if (/[crndtxmgl]/.test(next)) return "ffi";
      return "ff";
    }
    if (/^e(?:ld|nd|rc|ry)/i.test(after)) return "fi";
    if ((before.length >= 3 && /[^aeou]$/i.test(before) || SINGLE_F_STEM.test(before)) && /^(?:e|ed|edly|es|er|ers|able|ably|an(?:ce|t))$/i.test(after)) return "fi";
    return /[aeiouy]/.test(next) ? "fl" : "fi";
  }
  function repairLigatures(text) {
    if (!text) return "";
    let out = text.replace(/[ﬀ-ﬆ]/g, char => LIGATURE_CHARS[char]);
    if (out.indexOf("\u0000") < 0) return out;
    out = out.replace(/(\p{L}*)\u0000(\p{L}*)/gu, (match, before, after) => {
      if (!before && !after) return "";
      return `${before}${guessLigature(before, after)}${after}`;
    });
    return out.replace(/\u0000/g, "");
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

  // A note marker is kept inside the line text between these two characters
  // (private use, never in real text): "word\uE0005\uE001 more".
  const MARK_OPEN = "\uE000", MARK_CLOSE = "\uE001";
  const MARKER_TEXT = /^(?:\d{1,3}|[*†‡§¶]{1,3}|[a-z])$/u;

  function finishLine(lines, currentLine) {
    const text = normalizeFragment(currentLine.parts.join(""));
    if (text) {
      const line = { text, x: currentLine.x, y: currentLine.y, height: currentLine.height };
      if (currentLine.xEnd != null) line.xEnd = currentLine.xEnd;
      lines.push(line);
    }
    currentLine.parts = [];
    currentLine.x = 0;
    currentLine.y = 0;
    currentLine.height = 0;
    currentLine.lastXEnd = null;
    currentLine.lastX = null;
    currentLine.xEnd = null;
    currentLine.markerOnly = false;
  }

  // Right-to-left text. Some Hebrew PDFs store brackets as drawn, so the
  // text reads ")חלק א'(": an opening bracket where one closes. Where a
  // page's right-to-left lines mostly read inside out, their brackets are
  // swapped back. Left-to-right lines are never touched.
  const RTL_LETTER = /[\u0590-\u05FF\u0600-\u06FF\uFB1D-\uFDFF]/gu;
  const LTR_LETTER = /[A-Za-z\u00C0-\u024F]/g;
  const isRtlLine = text => (text.match(RTL_LETTER) || []).length > (text.match(LTR_LETTER) || []).length;
  const MIRROR = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{" };
  function goesNegative(text, open) {
    let depth = 0;
    for (const char of text) {
      if (!(char in MIRROR)) continue;
      depth += open.includes(char) ? 1 : -1;
      if (depth < 0) return true;
    }
    return false;
  }
  function mirrorRtlBrackets(lines) {
    let inside = 0, outside = 0;
    const rtl = lines.filter(line => /[()[\]{}]/.test(line.text) && isRtlLine(line.text));
    for (const line of rtl) {
      const wrong = goesNegative(line.text, "([{"), right = goesNegative(line.text, ")]}");
      if (wrong && !right) inside++;
      else if (right && !wrong) outside++;
    }
    if (inside <= outside) return lines;
    for (const line of rtl) line.text = line.text.replace(/[()[\]{}]/g, char => MIRROR[char]);
    return lines;
  }

  // A small raised number or symbol: a note marker, not a line of its own.
  function isRaisedMarker(text, height, y, lineHeight, lineY) {
    if (!MARKER_TEXT.test(text) || !lineHeight || height > lineHeight * 0.85) return false;
    const rise = y - lineY;
    return rise > lineHeight * 0.12 && rise < lineHeight * 0.95;
  }

  // options.markers: keep raised note markers inline (see MARK_OPEN).
  function textItemsToLines(items, options = {}) {
    const lines = [];
    const currentLine = { parts: [], x: 0, y: 0, height: 0, lastXEnd: null, xEnd: null, markerOnly: false };

    for (const item of items || []) {
      if (typeof item?.str !== "string") continue;

      const text = collapseLetterSpacing(item.str, item);
      const x = Number(item.transform?.[4]) || 0;
      const y = Number(item.transform?.[5]) || 0;
      const height = Math.max(1, Math.abs(Number(item.transform?.[3])) || Number(item.height) || 1);
      const hasCurrentLine = currentLine.parts.length > 0;
      const yTolerance = Math.max(2, Math.min(currentLine.height || height, height) * 0.55);

      if (options.markers) {
        // Spaces carry no position worth breaking a line for.
        if (!text) {
          if (item.hasEOL && !currentLine.markerOnly) finishLine(lines, currentLine);
          continue;
        }
        // A marker that pdf.js lists after its line was already closed.
        const last = lines[lines.length - 1];
        if (!hasCurrentLine && last && isRaisedMarker(text, height, y, last.height, last.y)) {
          last.text += MARK_OPEN + text + MARK_CLOSE;
          continue;
        }
        if (hasCurrentLine && !currentLine.markerOnly && isRaisedMarker(text, height, y, currentLine.height, currentLine.y)) {
          currentLine.parts.push(MARK_OPEN + text + MARK_CLOSE);
          currentLine.lastXEnd = x + Math.max(0, Number(item.width) || 0);
          currentLine.xEnd = Math.max(currentLine.xEnd ?? 0, currentLine.lastXEnd);
          if (item.hasEOL) finishLine(lines, currentLine);
          continue;
        }
        // A note at the foot of the page starts with its raised number.
        if (currentLine.markerOnly && height > currentLine.height * 1.15 &&
            currentLine.y - y >= 0 && currentLine.y - y < height * 0.95) {
          currentLine.y = y;
          currentLine.height = height;
          currentLine.markerOnly = false;
          currentLine.parts.push(" ");
        } else if (!hasCurrentLine && MARKER_TEXT.test(text) && options.bodySize && height < options.bodySize * 0.8) {
          currentLine.parts.push(MARK_OPEN + text + MARK_CLOSE);
          currentLine.x = x;
          currentLine.y = y;
          currentLine.height = height;
          currentLine.markerOnly = true;
          currentLine.lastXEnd = x + Math.max(0, Number(item.width) || 0);
          currentLine.xEnd = currentLine.lastXEnd;
          continue;
        }
      }

      if (hasCurrentLine && Math.abs(y - currentLine.y) > yTolerance) finishLine(lines, currentLine);

      if (text) {
        if (!currentLine.parts.length) {
          currentLine.x = x;
          currentLine.y = y;
          currentLine.height = height;
        } else {
          const previousText = currentLine.parts[currentLine.parts.length - 1];
          let gap = currentLine.lastXEnd == null ? 0 : x - currentLine.lastXEnd;
          // Right-to-left words come leftwards: the gap is on the other side.
          const width = Math.max(0, Number(item.width) || 0);
          const leftwards = gap < 0 && currentLine.lastX != null && x + width <= currentLine.lastX + 0.5;
          if (leftwards) gap = currentLine.lastX - (x + width);
          // (Leftwards, a bracket may be drawn mirrored: the gap decides.)
          const startsWithPunctuation = (leftwards ? /^[,.;:!?%]/ : /^[,.;:!?%)\]}]/).test(text);
          const needsSpace = !/\s$/.test(previousText) && !startsWithPunctuation && gap > Math.max(1, height * 0.08);
          if (needsSpace) currentLine.parts.push(" ");
          currentLine.height = Math.max(currentLine.height, height);
        }
        currentLine.parts.push(text);
        currentLine.lastX = x;
        currentLine.lastXEnd = x + Math.max(0, Number(item.width) || 0);
        if (options.markers) currentLine.xEnd = Math.max(currentLine.xEnd ?? 0, currentLine.lastXEnd);
      }

      if (item.hasEOL) finishLine(lines, currentLine);
    }

    finishLine(lines, currentLine);
    return mirrorRtlBrackets(lines);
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

    let first = null, left = Infinity, right = -Infinity;
    const flush = () => {
      const text = repairWords(normalizeFragment(paragraph));
      if (text) {
        // Where it sat on the page (PDF units, y grows upward).
        paragraphs.push({ text, size, top: first.y + first.height, bottom: previousLine.y, x: left, xEnd: right });
      }
      paragraph = "";
      left = Infinity;
      right = -Infinity;
    };
    const extend = line => {
      left = Math.min(left, line.x);
      right = Math.max(right, line.xEnd ?? line.x);
    };

    // Book layout: a first-line indent or a short last line ends a paragraph.
    // Only lines that know where they end (xEnd) take part.
    const measured = lines.filter(line => line.xEnd != null && line.text.length > 30);
    const marginLeft = measured.length ? Math.min(...measured.map(line => line.x)) : null;
    const marginRight = measured.length ? Math.max(...measured.map(line => line.xEnd)) : null;
    const endsSentence = text => /[.!?:…]["'”’»)\]]*$/u.test(text.replace(/\uE000[^\uE001]*\uE001/g, ""));
    const bookBreak = (previous, line, height) => {
      if (marginLeft == null || previous.xEnd == null || line.xEnd == null || !endsSentence(previous.text)) return false;
      const rtl = /[\u0590-\u08FF]/.test(line.text) && !/[A-Za-z]{3}/.test(line.text);
      const startGap = value => rtl ? marginRight - value.xEnd : value.x - marginLeft;
      const endGap = value => rtl ? value.x - marginLeft : marginRight - value.xEnd;
      const indented = startGap(line) > height * 0.7 && startGap(line) < height * 4 && startGap(previous) < height * 0.4;
      const shortLast = endGap(previous) > height * 2.5 && startGap(line) < height * 4;
      return indented || shortLast;
    };

    for (const line of lines) {
      if (!previousLine) {
        paragraph = line.text;
        size = line.height;
        first = line;
        extend(line);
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
        bookBreak(previousLine, line, lineHeight) ||
        // A new list item ("2.", "b)", "•") after a finished sentence.
        (/[.!?:;]$/.test(previousLine.text) && /^(?:\d{1,2}[.)]|[a-z][.)]|[•·▪◦‣●■–-])\s/u.test(line.text));

      if (startsNewParagraph) {
        flush();
        paragraph = line.text;
        size = line.height;
        first = line;
      } else if (/-$/.test(paragraph) && /^[\p{Ll}]/u.test(line.text)) {
        paragraph = paragraph.slice(0, -1) + line.text;
      } else {
        paragraph += " " + line.text;
      }
      extend(line);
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

  // The last paragraph of a page and the first of the next, when the sentence
  // runs on across the page break: { text, hyphen } joined, or null.
  // Markers (MARK_OPEN…MARK_CLOSE) are left out of the decision.
  function joinAcrossPages(previous, next, language = globalThis.NivLanguage) {
    const plain = value => String(value || "").replace(/\uE000[^\uE001]*\uE001/g, "").trim();
    const before = plain(previous), after = plain(next);
    if (!before || !after || !language?.continuesSentence?.(before, after)) return null;
    const text = language.joinWrappedLines ? language.joinWrappedLines(`${before}\n${after}`) : `${before} ${after}`;
    return { text, hyphen: text === before.slice(0, -1) + after };
  }

  // Word exports can leave a bookmark echo such as "11F" right before note
  // marker 12. Drop it so it is neither shown nor read.
  function dropMarkerEchoes(text) {
    return String(text).replace(/\s?(\d{1,3})F(?=\s*\uE000(\d{1,3})\uE001)/g,
      (match, number, next) => Number(number) + 1 === Number(next) ? "" : match);
  }

  // A real sentence, not a label, code or heading: used to pick samples.
  function looksLikeProse(text) {
    const clean = normalizeFragment(text);
    const words = clean.split(" ").filter(word => /\p{L}{2,}/u.test(word));
    const letters = (clean.match(/\p{L}/gu) || []).length;
    return words.length >= 10 && letters / Math.max(clean.replace(/\s/g, "").length, 1) >= 0.75 &&
      (/\p{Ll}/u.test(clean) || /[֐-׿]/u.test(clean));
  }

  return { MARK_OPEN, MARK_CLOSE, repairLigatures, dropMarkerEchoes, joinAcrossPages, normalizeFragment, collapseLetterSpacing, textItemsToLines, linesToBlocks, linesToParagraphs, headingIndexes, repairWords, findRunningParagraphs, looksLikeProse };
});
