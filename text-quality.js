// Text quality for both readers (PDF and files): general rules, never
// per-book patches. See project-docs/reader-quality.md for where each rule
// and threshold comes from.
//   cleanChars(text)      odd code points out (soft hyphens, private use,
//                         U+FFFD, presentation-form ligatures, stray symbols)
//   isGibberish(text)     clearly broken OCR that must not be shown or read
//   isBoilerplate(text)   scanner, library and archive stamps
//   cleanParagraph(text)  the readable part of a paragraph ("" if none)
//   headingLevel(text)    0 (body), 1 (chapter) or 2 (heading) from wording
//   splitRunInHeading(t)  "JUDAISM AND ISLAM. It will be…" -> [heading, rest]
//   runningHeads(pages)   repeated page heads/feet to drop, by page and block
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivTextQuality = api;
})(globalThis, function () {
  "use strict";

  // ---- Characters ----
  // U+E000 and U+E001 are kept: pdf-text.js uses them as its own markers.
  const STRIP = /[­​-‍⁠﻿�-]/g;
  const FORMS = /[ﬀ-ﭏ]/g;
  // Tokens made only of these are scanner dust, never words.
  const DUST = /^[\^\\|~¦¬¤■□▪▫♦◆°*#_=+]+$/u;
  function cleanChars(text) {
    if (!text) return "";
    let out = String(text).replace(FORMS, ch => ch.normalize("NFKC")).replace(STRIP, "");
    // "pub~ lic": OCR read a line-end hyphen as "~".
    out = out.replace(/(\p{L})~\s+(\p{Ll})/gu, "$1$2");
    out = out.split(/(\s+)/).filter(part => !DUST.test(part)).join("");
    return out.replace(/[ \t]{2,}/g, " ").replace(/\s+([,.;:!?])/g, "$1").trim();
  }

  // ---- Gibberish ----
  // A token is junk when it has a symbol no real word has, digits or marks
  // glued inside letters, a lower-to-upper flip inside, no vowel, or a start
  // no European word has (Hebrew and Arabic script read as Latin letters).
  const SYMBOL = /[\^\\|~£¥©®™■□▪♦•°€·{}<>$@¢¤¦¬]/u;
  const EDGE = /^[\s"'“”‘’«»„(\[]+|[\s"'“”‘’«»„)\],.;:!?*†‡]+$/gu;
  const ROMAN = /^[IVXLCDM]+$|^[ivxlcdm]+$/;
  const NUMBER = /^[—–-]?\d{1,4}(?:[.,:–—-]\s?\d{1,4})*(?:st|nd|rd|th|f|ff|[a-d])?[—–-]?$/;
  const ABBR = /^(?:\p{L}{1,4}\.){1,3}\p{L}{0,4}$/u;
  const WORD = /^\p{L}[\p{L}\p{M}]*(?:['’-]\p{L}[\p{L}\p{M}]*)*$/u;
  const CASEFLIP = /\p{Ll}\p{Lu}/u;
  const NAMEFLIP = /^(?:Mc|Mac|O'|O’|D'|D’|L'|L’|De|Le|La|Van|Von|Al|Ibn|Bar|Ben)\p{Lu}/u;
  const GOODSTART = /^(?:[bcdfgkpt][lr]|s[chklmnpqtwv]|sch|[bcdgkpstwrz]h|wr|kn|gn|qu|ps|pt|ts|tz|pf|dv|sz|zw|sv|dj|ng|mb|nd|nk|mn|tsch|chr|[dgkt]w|v[lr]|[bfhjlnv]j|[cdz]z|kv|zv)/i;
  const CONSONANTS2 = /^[bcdfghjklmnpqrstvwxz]{2}/i;
  function tokenKind(raw) {
    if (SYMBOL.test(raw)) return "junk";
    const t = raw.replace(EDGE, "");
    if (!t) return "punct";
    if (NUMBER.test(t) || ROMAN.test(t)) return "num";
    if (ABBR.test(t)) return "word";
    if (!/[A-Za-z]/.test(t)) return WORD.test(t) ? "word" : "junk"; // other scripts: Hebrew, Arabic, Greek
    if (!WORD.test(t)) return "junk";
    if (CASEFLIP.test(t) && !NAMEFLIP.test(t) && !/^\p{Lu}+s$/u.test(t)) return "junk";
    if (/^[a-z]{3,}$/i.test(t) && !/[aeiouy]/i.test(t) && t !== t.toUpperCase()) return "junk";
    if (/(.)\1\1\1/.test(t)) return "junk";
    if (CONSONANTS2.test(t) && !GOODSTART.test(t) && t !== t.toUpperCase()) return "junk";
    return "word";
  }
  function isGibberish(text) {
    const tokens = String(text || "").split(/\s+/).filter(Boolean);
    if (!tokens.length) return false;
    const kinds = tokens.map(tokenKind);
    const count = kind => kinds.filter(k => k === kind).length;
    const words = count("word"), junk = count("junk"), nums = count("num");
    const counted = words + junk;
    if (!counted) return nums === 0 && String(text).replace(/[\W_]/gu, "").length <= 1;
    // Letter dust: OCR of vowel points, stains or a picture reads as a run of
    // lone letters ("V T T T; T T:").
    const lettered = tokens.filter(t => /\p{L}/u.test(t));
    const lone = lettered.filter(t => /^\p{L}$/u.test(t.replace(EDGE, ""))).length;
    if ((lettered.length >= 4 && lone / lettered.length >= 0.6) || (lettered.length === 3 && lone === 3 && !/\p{Ll}/u.test(text))) return true;
    const chars = tokens.reduce((sum, t) => sum + t.length, 0);
    const junkChars = tokens.reduce((sum, t, i) => sum + (kinds[i] === "junk" ? t.length : 0), 0);
    if (junkChars / chars >= 0.6) return true;
    if (counted <= 2) return junk === counted;
    const shortWords = tokens.filter((t, i) => kinds[i] === "word" && t.replace(EDGE, "").length <= 2).length;
    const share = junk / (counted + nums * 0.5);
    return junk >= 2 && (share >= 0.5 || (share >= 0.3 && shortWords / counted >= 0.4));
  }

  // ---- Boilerplate ----
  const BOILERPLATE = [
    /^this book was produced in epub format by the internet archive/i,
    /^the book pages were scanned and converted to epub format automatically/i,
    /^the internet archive was founded in 1996/i,
    /^created with hocr-to-epub/i,
    /^the text on this page is estimated to be only [\d.]+ ?% accurate\.?$/i,
    /^digitized by (the internet archive|google|microsoft)\b/i,
    /the original of t(?:h|li)is book is in\s+t(?:h|li)e .{0,60}library/i,
    /there are no known copyright restrictions/i,
    /^\S*archive\.org\/details\/\S*$/i,
    /^fragile p.?.?per\b/i, /please handle this book with care/i,
    /^(\d+\s+)?(fragile\s+)?does no[tl1] circulate\b/i,
    /^date due\b/i, /^the gift of\b.{0,40}$/i, /^copyright,? \d{4},? by\.?$/i,
    /^this is a digital copy of a book that was preserved for generations/i,
    /^(usage guidelines|about google book search)$/i,
    /^generated (on|at) .{4,40}\bgmt\b/i, /hdl\.handle\.net\/2027\//i, /hathitrust\.org\/access_use/i
  ];
  const isBoilerplate = text => {
    const t = String(text || "").trim();
    return !!t && BOILERPLATE.some(re => re.test(t));
  };

  // ---- Headings ----
  const CHAPTER = /^(chapter|book|part|volume|prologue|epilogue|preface|introduction|foreword|afterword|appendix|contents|index|bibliography|notes)\b[\s.:]*([ivxlcdm]+|\d+|[a-z]+)?\b/i;
  const letters = text => (String(text).match(/\p{L}/gu) || []);
  function isCapsLine(text) {
    const t = String(text || "").trim();
    if (!t || t.length > 65) return false;
    const words = t.split(/\s+/);
    if (words.length > 12) return false;
    const ls = letters(t);
    if (ls.length < 3) return false;
    const upper = ls.filter(ch => ch !== ch.toLowerCase()).length;
    const cased = ls.filter(ch => ch !== ch.toLowerCase() || ch !== ch.toUpperCase()).length;
    return cased > 0 && upper / cased >= 0.85;
  }
  // 1 = chapter (a chapter word, or a caps line of 1-6 words), 2 = heading.
  function headingLevel(text) {
    const t = cleanChars(text);
    if (!t || t.length > 80 || isGibberish(t) || isBoilerplate(t)) return 0;
    if (/[.!?]["”’)]?$/.test(t) && t.split(/\s+/).length > 12) return 0;
    if (CHAPTER.test(t) && t.split(/\s+/).length <= 8) return 1;
    // A caps line needs a real word: numerals alone ("XII.", "60, XLIV.") are
    // verse or index numbers, and "PAGE" over an index column is a label.
    const realWords = t.split(/\s+/).map(w => w.replace(EDGE, "")).filter(w => /\p{L}{2,}/u.test(w) && !/^[ivxlcdm]+$/i.test(w) && !/^pages?$/i.test(w));
    if (!realWords.length) return 0;
    if (isCapsLine(t)) return t.split(/\s+/).length <= 6 ? 1 : 2;
    return 0;
  }
  // A caps title run into the paragraph that follows it.
  function splitRunInHeading(text) {
    const t = String(text || "");
    const m = t.match(/^((?:[\p{Lu}\d][\p{Lu}\d'’.,:;-]*\s+){0,7}[\p{Lu}\d][\p{Lu}\d'’,:;-]*\.)\s+(?=\p{Lu}\p{Ll})/u);
    if (!m) return null;
    const head = m[1].trim();
    if (!isCapsLine(head) || isGibberish(head)) return null;
    return [head, t.slice(m[0].length)];
  }

  // A paragraph with some broken sentences (scanned books put a whole page
  // in one paragraph): drop the broken or stamp sentences, keep the rest.
  // Returns "" when nothing readable is left.
  function cleanParagraph(text) {
    const t = cleanChars(text);
    if (!t) return "";
    if (isBoilerplate(t) || isGibberish(t)) return "";
    const parts = t.split(/(?<=[.!?]["”’)]?)\s+(?=[\p{Lu}\d"“‘(])/u);
    if (parts.length < 2) return t;
    const kept = parts.filter(part => !isBoilerplate(part) && !(isGibberish(part) && part.split(/\s+/).length >= 2));
    return kept.join(" ").trim();
  }

  // ---- Running heads and feet ----
  // pages: [[blockText, ...], ...]. The first two and last two blocks of a
  // page are candidates (inner ones only when short); one is a running head when (digits aside) it nearly
  // matches a candidate on at least two other pages within ten pages.
  // Returns a Set of "page:block" keys.
  const normal = text => String(text || "").toLowerCase().replace(/[\d\s.,:;'’"“”·•|-]+/g, " ").trim();
  function bigrams(s) {
    const out = new Map();
    for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); out.set(g, (out.get(g) || 0) + 1); }
    return out;
  }
  function dice(a, b) {
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    const A = bigrams(a), B = bigrams(b);
    let both = 0;
    for (const [g, n] of A) both += Math.min(n, B.get(g) || 0);
    return (2 * both) / (a.length - 1 + b.length - 1);
  }
  function runningHeads(pages, { window = 10, similar = 0.8, maxChars = 80 } = {}) {
    const candidates = [];
    pages.forEach((blocks, page) => {
      const n = blocks.length;
      const picks = new Set([0, 1, n - 2, n - 1].filter(i => i >= 0 && i < n));
      for (const block of picks) {
        const raw = String(blocks[block] || "").trim();
        const edge = block === 0 || block === n - 1;
        if (!raw || raw.length > (edge ? maxChars : 40)) continue;
        const key = normal(raw);
        if (/^\d+$/.test(raw.replace(/[\s.\-–—]/g, "")) || /^[ivxlc]+\.?$/i.test(raw)) {
          candidates.push({ page, block, key: "#page-number#" });
        } else if (key.length >= 3) candidates.push({ page, block, key });
      }
    });
    const drop = new Set();
    for (const c of candidates) {
      const pagesSeen = new Set();
      for (const o of candidates) {
        if (o.page === c.page || Math.abs(o.page - c.page) > window) continue;
        if (c.key === "#page-number#" ? o.key === c.key : dice(c.key, o.key) >= similar) pagesSeen.add(o.page);
      }
      if (pagesSeen.size >= 2) drop.add(`${c.page}:${c.block}`);
    }
    return drop;
  }

  return { cleanChars, cleanParagraph, tokenKind, isGibberish, isBoilerplate, isCapsLine, headingLevel, splitRunInHeading, runningHeads, dice };
});
