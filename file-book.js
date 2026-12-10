// Niv file books: turns a parsed file (file-formats.js) into a book the
// file reader can show like the PDF book: chapters on their own sheets,
// a rail of sections, contents, notes and progress by characters. Pure (no
// DOM), so it runs in the parsing worker (file-worker.js), the page and
// Node tests.
(function (root, factory) {
  const load = (name, file) => root[name] || (typeof require === "function" ? require(file) : null);
  const api = factory(load("NivFileFormats", "./file-formats.js"), load("NivTextQuality", "./text-quality.js"));
  if (typeof module === "object" && module.exports) module.exports = api;
  root.NivFileBook = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (F, Q) {
  "use strict";

  const PART_CHARS = 6000;
  const BOOK_KINDS = new Set(["text", "markdown", "docx", "epub"]);

  /* ---------- Plain text chapters ---------- */

  const PART_WORDS = "part|book|volume|parte|libro|partie|teil|buch|חלק|ספר|שער";
  const CHAPTER_WORDS = "chapter|section|capítulo|capitulo|chapitre|kapitel|פרק";
  const LONE_WORDS = "prologue|epilogue|introduction|preface|foreword|afterword|conclusion|appendix|" +
    "prólogo|prologo|epílogo|epilogo|introducción|introduccion|prefacio|conclusión|apéndice|" +
    "הקדמה|מבוא|פתיחה|סיכום|אחרית דבר|נספח|מבוא";
  const NUMBER_WORDS = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|" +
    "sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|first|second|third|fourth|fifth|sixth|seventh|" +
    "eighth|ninth|tenth|last|final|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|primero|segundo|tercero|" +
    "primera|segunda|tercera|un|deux|trois";
  const NUMBERISH = `(?:\\d{1,3}|[ivxlcdm]{1,7}|(?:${NUMBER_WORDS})(?:[- ](?:${NUMBER_WORDS}))?|[א-ת]{1,3}['׳"״]?|[א-ת]{2,8})`;
  const NUMBERED_HEADING = new RegExp(`^(?:(${PART_WORDS})|(${CHAPTER_WORDS}))\\s+${NUMBERISH}(?=$|[\\s.:;,\\-–—])\\s*[.:;,\\-–—]?\\s*(.{0,70})$`, "iu");
  const LONE_HEADING = new RegExp(`^(?:${LONE_WORDS})(?:\\s*[.:\\-–—]\\s*(.{0,60}))?\\.?$`, "iu");

  function headingKind(text) {
    const value = String(text || "").trim();
    if (!value || value.length > 90) return null;
    const numbered = value.match(NUMBERED_HEADING);
    if (numbered) {
      const rest = numbered[3] || "";
      // "Chapter 3 of the report says that..." is a sentence, not a heading.
      if (/[.!?]["'”’]?$/.test(rest) && rest.split(/\s+/).length > 6) return null;
      return { level: numbered[1] ? 1 : 2, numbered: true };
    }
    if (value.length <= 50 && LONE_HEADING.test(value)) return { level: 2, numbered: false };
    return null;
  }

  function isCapsLine(text) {
    const value = String(text || "").trim();
    if (value.length < 3 || value.length > 60) return false;
    if (/\p{Ll}/u.test(value)) return false;
    const upper = value.match(/\p{Lu}/gu) || [];
    if (upper.length < 3) return false;
    if (/[,;]$/.test(value) || /^[\d\W]+$/u.test(value)) return false;
    return !/[.!?]["'”’]?$/.test(value) || /^[\p{Lu}\s]+\.$/u.test(value);
  }

  // A short title line right after "Chapter 3" names the chapter.
  function isSubtitle(text) {
    const value = String(text || "").trim();
    return value.length >= 2 && value.length <= 70 && !/[.!?,;]["'”’]?$/.test(value) && value.split(/\s+/).length <= 12;
  }

  // A section title on its own line: short, no closing punctuation, not
  // starting in lower case ("The Covenant of Destiny", "What if?").
  function isTitleLine(text) {
    const value = String(text || "").trim();
    if (value.length < 2 || value.length > 60 || value.split(/\s+/).length > 9) return false;
    if (/[.,;:!]["'”’]?$/.test(value) || /^[\p{Ll}\d\W]/u.test(value)) return false;
    return /\p{L}/u.test(value);
  }

  const blockLine = block => block.type === "paragraph" ? block.text : block.type === "lines" ? block.lines[0] : "";

  // Plain text has no markup, so chapters are found only when clearly there:
  // two or more "Chapter N" / "Part N" / "פרק א" lines, or (failing that)
  // three or more short ALL-CAPS lines spread through the text.
  // Last resort: short title lines that each open a long stretch of prose.
  // Only when it is the clear pattern: three or more, most short lines in
  // the file look like that, and they are far apart.
  function titleLines(blocks) {
    const length = block => block?.type === "paragraph" ? block.text.length : block?.type === "lines" ? block.lines.join(" ").length : 0;
    const single = block => block.type === "paragraph" || (block.type === "lines" && block.lines.length === 1);
    const shortBlocks = blocks.filter(block => single(block) && length(block) <= 60).length;
    const found = [];
    blocks.forEach((block, index) => {
      if (!single(block) || !isTitleLine(blockLine(block)) || length(blocks[index + 1]) <= 60) return;
      // The prose that follows, up to the next short line, is long.
      let prose = 0;
      for (let next = index + 1; next < blocks.length && length(blocks[next]) > 60 && prose < 400; next++) prose += length(blocks[next]);
      if (prose < 400) return;
      const previous = blocks[index - 1];
      if (previous && length(previous) <= 60 && single(previous) && found[found.length - 1]?.index !== index - 1 && index > 2) return;
      found.push({ index, level: 2, numbered: false });
    });
    if (found.length < 3 || found.length < shortBlocks * 0.6) return [];
    const total = blocks.slice(found[0].index).reduce((sum, block) => sum + length(block), 0);
    return total / found.length >= 1500 ? found : [];
  }

  function detectTextChapters(blocks) {
    const candidates = [];
    blocks.forEach((block, index) => {
      const kind = headingKind(blockLine(block));
      if (kind && (block.type === "paragraph" || block.lines.length <= 3)) candidates.push({ index, ...kind });
    });
    let chosen = candidates.filter(item => item.numbered).length >= 2 ? candidates : [];
    if (!chosen.length) {
      const caps = [];
      blocks.forEach((block, index) => {
        if (block.type === "paragraph" && isCapsLine(block.text)) caps.push({ index, level: 2 });
      });
      // Merge "PART ONE" / "THE RIVER" pairs: the second names the first.
      const merged = caps.filter((item, position) => position === 0 || caps[position - 1].index !== item.index - 1);
      const gaps = merged.slice(1).map((item, position) => item.index - merged[position].index);
      const averageGap = gaps.length ? gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length : 0;
      if (merged.length >= 3 && merged.length < blocks.length * 0.15 && averageGap >= 4) chosen = merged;
    }
    if (!chosen.length) chosen = titleLines(blocks);
    if (!chosen.length) return blocks;
    // A run of three or more headings in a row is a contents list, not chapters.
    const runs = [];
    for (const item of chosen) {
      const run = runs[runs.length - 1];
      if (run && item.index - run[run.length - 1].index <= 1) run.push(item);
      else runs.push([item]);
    }
    // When the list runs straight into the text, the first chapter repeats
    // the list's first line ("Chapter 1 … Chapter 9, Chapter 1"): keep it.
    const lineOf = item => blockLine(blocks[item.index]).trim().toLowerCase().replace(/\s+/g, " ");
    const kept = runs.map(run => {
      if (run.length < 3) return run;
      const restart = run.findIndex((item, position) => position > 0 && lineOf(item) === lineOf(run[0]));
      return restart > 0 && run.length - restart < 3 ? run.slice(restart) : [];
    });
    const keep = new Map(kept.flat().map(item => [item.index, item]));
    if ([...keep.values()].filter(item => item.numbered !== false).length < 2 && chosen === candidates) return blocks;
    const out = [];
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index];
      const found = keep.get(index);
      if (!found) {
        out.push(block);
        continue;
      }
      let text = blockLine(block).trim();
      let subtitle = "";
      let rest = null;
      if (block.type === "lines") {
        const lines = block.lines.slice(1);
        if (lines.length && isSubtitle(lines[0])) subtitle = lines.shift();
        if (lines.length) rest = { type: "lines", lines };
      } else {
        const next = blocks[index + 1];
        if (next?.type === "paragraph" && !keep.has(index + 1) && isSubtitle(next.text) && blocks[index + 2] &&
          !headingKind(next.text)) {
          subtitle = next.text.trim();
          index++;
        }
      }
      const heading = { type: "heading", level: found.level, text };
      if (subtitle) heading.subtitle = subtitle;
      out.push(heading);
      if (rest) out.push(rest);
    }
    return out;
  }

  /* ---------- Book structure ---------- */

  function blockText(block) {
    if (!block) return "";
    if (block.type === "toc") return "";
    return F.blocksToText([block]);
  }

  function headingTitle(block) {
    const text = String(block.inline ? F.inlineText(block.inline) : block.text || "").trim();
    if (!block.subtitle) return text;
    return `${text.replace(/[\s.:\-–—]+$/u, "")}: ${block.subtitle}`;
  }

  const normalizeTitle = value => String(value || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

  // Which outline level opens a chapter: the shallowest level used at
  // least twice (a lone book title above it does not count). When that
  // level has only a few entries (parts) and the next one down divides the
  // book into chapters of a readable size, the next level opens chapters too.
  function chapterLevel(levels, words) {
    const counts = new Map();
    for (const level of levels) counts.set(level, (counts.get(level) || 0) + 1);
    const used = [...counts.keys()].filter(level => counts.get(level) >= 2).sort((a, b) => a - b);
    if (!used.length) return null;
    let level = used[0];
    const atOrAbove = limit => levels.filter(value => value <= limit).length;
    const next = used[1];
    if (next !== undefined && atOrAbove(level) < 5 && atOrAbove(next) <= Math.max(2, words / 500)) level = next;
    return level;
  }

  function countWords(text) {
    let count = 0;
    const pattern = /[\p{L}\p{N}]+/gu;
    while (pattern.exec(text)) count++;
    return count;
  }

  // The book's own "Contents" heading (any trailing stop: "Contents.").
  const CONTENTS_HEADING = /^(?:table of )?contents$|^תוכן(?: ה?עני?ינים)?$|^(?:índice|indice|contenido|sumario|sommaire|inhaltsverzeichnis|inhalt)$/iu;
  const isContentsTitle = text => CONTENTS_HEADING.test(String(text || "").trim().replace(/[\s.:·]+$/u, ""));

  // A "Contents" heading over a run of short plain lines that name the
  // headings further on is the book's own contents list, typed as text (a
  // DOCX without contents styles, a Markdown list). It becomes a contents
  // block (linked, not read aloud) and its heading stops being a chapter.
  // → { blocks, map } where map[old index] = new index.
  function ownContents(blocks) {
    const at = blocks.findIndex(block => block.type === "heading" && isContentsTitle(headingTitle(block)));
    if (at < 0 || blocks.some(block => block.type === "toc")) return null;
    const lineOf = block => (block.type === "paragraph" || block.type === "list-item") && !block.note ? String(block.text || "").trim() : null;
    let end = at + 1;
    while (end < blocks.length && end - at <= 200) {
      const text = lineOf(blocks[end]);
      if (text === null || !text || text.length > 160) break;
      end++;
    }
    if (end - at - 1 < 3) return null;
    // Each line names a later heading, in order: "Chapter One. The River"
    // names "THE RIVER"; "PART ONE · The River" names "PART ONE" first.
    const later = [];
    for (let index = end; index < blocks.length; index++) {
      if (blocks[index].type !== "heading" || blocks[index].note) continue;
      const key = normalizeTitle(headingTitle(blocks[index]));
      if (key.length >= 4) later.push({ index, key, level: blocks[index].level || 1 });
    }
    let from = 0;
    const entries = [];
    for (let index = at + 1; index < end; index++) {
      const title = lineOf(blocks[index]);
      const key = normalizeTitle(title);
      let hit = -1;
      for (let look = from; look < later.length && hit < 0; look++) if (key.includes(later[look].key)) hit = look;
      if (hit >= 0) from = hit + 1;
      entries.push({ title, heading: hit >= 0 ? later[hit] : null });
    }
    const matched = entries.filter(entry => entry.heading);
    if (matched.length < 3 || matched.length < entries.length * 0.6) return null;
    const top = Math.min(...matched.map(entry => entry.heading.level));
    const out = blocks.slice(0, at);
    out.push(Object.assign({}, blocks[at], { type: "paragraph", role: "contents-title" }));
    const toc = { type: "toc", entries: [] };
    out.push(toc);
    const map = new Array(blocks.length);
    for (let index = 0; index <= at; index++) map[index] = index;
    for (let index = at + 1; index < end; index++) map[index] = at + 1;
    const shift = end - (at + 2);
    for (let index = end; index < blocks.length; index++) { map[index] = index - shift; out.push(blocks[index]); }
    toc.entries = entries.map(entry => ({
      title: entry.title,
      level: entry.heading && entry.heading.level > top ? 1 : 0,
      at: entry.heading ? map[entry.heading.index] : -1
    }));
    for (let index = 0; index < toc.entries.length && toc.entries[index].level; index++) toc.entries[index].level = 0;
    return { blocks: out, map };
  }

  // parsed: { title, sections: [{ blocks, path? }], toc?, notes? } ->
  // { blocks, sheets, rail, subs, anchors, notes, contents, total, words, ... }.
  /* ---------- Text quality (text-quality.js) ---------- */

  // Project Gutenberg wraps every book in a header and a long license.
  const GUTENBERG_START = /^\*{3}\s*start of (?:the|this) project gutenberg/i;
  const GUTENBERG_END = /^\*{3}\s*end of (?:the|this) project gutenberg/i;

  // The book's own text between Gutenberg's markers: [from, to) in a flat
  // list of blocks, or the whole list.
  function bookRange(flat) {
    let from = 0, to = flat.length;
    flat.forEach((block, index) => {
      const text = blockText(block).trim();
      if (GUTENBERG_START.test(text) && from === 0) from = index + 1;
      else if (GUTENBERG_END.test(text) && index >= from && to === flat.length) to = index;
    });
    return to > from ? [from, to] : [0, flat.length];
  }

  // A block cleaned of scanner stamps and OCR noise, or null when nothing
  // readable is left. Plain paragraphs are cleaned sentence by sentence;
  // ones with links or notes only drop out whole.
  function cleanBlock(block) {
    if (!Q || !block) return block;
    if (block.type === "paragraph" && typeof block.text === "string") {
      const text = Q.cleanParagraph(block.text);
      return text ? (text === block.text ? block : { ...block, text }) : null;
    }
    if (block.type === "paragraph" && Array.isArray(block.inline)) {
      const plainOnly = block.inline.every(segment => Object.keys(segment).every(key => key === "text"));
      const full = F.inlineText(block.inline);
      if (plainOnly) {
        const text = Q.cleanParagraph(full);
        if (!text) return null;
        const { inline, ...rest } = block;
        return text === full ? block : { ...rest, text };
      }
      const value = full.trim();
      return value && (Q.isBoilerplate(value) || Q.isGibberish(value)) ? null : block;
    }
    if (block.type === "lines" && Array.isArray(block.lines)) {
      const lines = block.lines.filter(line => {
        const value = String(line || "").trim();
        return !value || !(Q.isBoilerplate(value) || Q.isGibberish(value));
      });
      return lines.some(line => String(line).trim()) ? (lines.length === block.lines.length ? block : { ...block, lines }) : null;
    }
    if (block.type === "heading") {
      const value = headingTitle(block).trim();
      return value && (Q.isBoilerplate(value) || Q.isGibberish(value)) ? null : block;
    }
    return block;
  }

  // A book with no headings of its own (an OCR'd EPUB, a plain DOCX): short
  // ALL-CAPS lines and chapter words become headings.
  function inferHeadings(blocks) {
    // Only for books with no structure at all; a typed-out contents list
    // is handled by ownContents.
    if (!Q || blocks.some(block => block.type === "heading") || ownContents(blocks)) return null;
    // Running heads: an OCR'd page starts with its head ("8 JUDAISM AND
    // ISLAM."). A caps head whose letters come back on later pages is a
    // running head after its first showing, and is dropped.
    const letters = text => String(text).toLowerCase().replace(/[^\p{L}]+/gu, "");
    const candidates = blocks.map(block => {
      if (block.type !== "paragraph" || typeof block.text !== "string") return null;
      const split = Q.splitRunInHeading(block.text);
      if (split) return { head: split[0], rest: split[1] };
      return Q.headingLevel(block.text) ? { head: block.text.trim(), rest: "" } : null;
    });
    const keys = candidates.map(candidate => candidate && letters(candidate.head));
    const seenBefore = index => keys.slice(0, index).some(key => key && key.length >= 6 && Q.dice(key, keys[index]) >= 0.8);
    const out = [];
    const map = [];
    let found = 0;
    blocks.forEach((block, index) => {
      map[index] = out.length;
      const candidate = candidates[index];
      if (!candidate) return out.push(block);
      if (keys[index].length >= 6 && seenBefore(index)) {
        if (candidate.rest) out.push({ ...block, text: candidate.rest });
        return;
      }
      found++;
      out.push({ type: "heading", level: Q.headingLevel(candidate.head) === 2 ? 3 : 2, text: candidate.head });
      if (candidate.rest) out.push({ ...block, text: candidate.rest });
    });
    return found >= 3 ? { blocks: out, map } : null;
  }

  function buildBook(parsed, { kind = "" } = {}) {
    let blocks = [];
    const anchors = {};
    const flat = [];
    for (const section of parsed.sections || []) {
      (section.blocks || []).forEach((block, index) => flat.push({ block, section, first: index === 0 }));
      if (!(section.blocks || []).length && section.path) flat.push({ block: null, section, first: true });
    }
    const [from, to] = bookRange(flat.map(entry => entry.block));
    flat.forEach((entry, index) => {
      const { section } = entry;
      if (section.path && anchors[section.path] === undefined) anchors[section.path] = blocks.length;
      if (!entry.block) return;
      for (const id of entry.block.ids || []) if (anchors[id] === undefined) anchors[id] = blocks.length;
      if (index < from || index >= to) return;
      const block = cleanBlock(entry.block);
      if (block) blocks.push(block);
    });
    const inferred = kind !== "text" && inferHeadings(blocks);
    if (inferred) {
      blocks = inferred.blocks;
      for (const key of Object.keys(anchors)) anchors[key] = inferred.map[anchors[key]] ?? blocks.length;
    }
    const own = ownContents(blocks);
    if (own) {
      blocks.splice(0, blocks.length, ...own.blocks);
      for (const key of Object.keys(anchors)) anchors[key] = anchors[key] < own.map.length ? own.map[anchors[key]] : anchors[key];
    }
    // Character offsets: where each block's text starts.
    const starts = new Array(blocks.length);
    let total = 0;
    let wordTotal = 0;
    blocks.forEach((block, index) => {
      starts[index] = total;
      const text = blockText(block);
      total += text.length + 1;
      wordTotal += countWords(text);
    });

    const headingIndex = [];
    blocks.forEach((block, index) => {
      if (block.type === "heading" && !block.note) headingIndex.push(index);
    });
    const findHeading = title => {
      const wanted = normalizeTitle(title);
      if (!wanted) return undefined;
      return headingIndex.find(index => normalizeTitle(headingTitle(blocks[index])) === wanted);
    };
    const resolve = (target, title) => {
      if (target && anchors[target] !== undefined) return anchors[target];
      if (target && target.includes("#")) {
        const file = target.slice(0, target.indexOf("#"));
        if (file && anchors[file] !== undefined) return anchors[file];
      }
      return findHeading(title);
    };

    // Chapters from the book's own contents (EPUB nav), else from headings.
    let starts0 = [];
    let level = null;
    let fromToc = false;
    let tocSubs = [];
    if (parsed.toc?.length >= 2) {
      const seen = new Set();
      const resolved = [];
      for (const entry of parsed.toc) {
        const at = resolve(entry.target, entry.title);
        if (at === undefined || seen.has(at)) continue;
        seen.add(at);
        resolved.push({ title: entry.title, level: entry.level, at });
      }
      resolved.sort((a, b) => a.at - b.at);
      level = chapterLevel(resolved.map(entry => entry.level), wordTotal);
      if (level !== null) {
        starts0 = resolved.filter(entry => entry.level <= level);
        fromToc = starts0.length >= 2;
        if (fromToc) tocSubs = resolved.filter(entry => entry.level === level + 1);
      }
    }
    let headingLevel = null;
    if (!fromToc) {
      headingLevel = chapterLevel(headingIndex.map(index => blocks[index].level), wordTotal);
      starts0 = headingLevel === null ? [] : headingIndex
        .filter(index => blocks[index].level <= headingLevel)
        .map(index => ({ title: headingTitle(blocks[index]), level: blocks[index].level, at: index }));
    }
    // Chapter sheets only when chapters are long enough to be chapters;
    // short sections of an essay stay in one flow with their headings.
    const sheetsMode = starts0.length >= 2 && wordTotal / starts0.length >= 350;

    const sheets = [];
    const addSheet = (from, to, chapter, title, titleAt) => {
      if (to <= from) return;
      // Long chapters are cut into parts at block edges, so the page lays
      // out only the parts near the reader.
      const offset = index => index < blocks.length ? starts[index] : total;
      const parts = [];
      let partFrom = from;
      for (let index = from + 1; index < to; index++) {
        if (offset(index) - offset(partFrom) >= PART_CHARS) {
          parts.push({ from: partFrom, to: index });
          partFrom = index;
        }
      }
      parts.push({ from: partFrom, to });
      sheets.push({
        from, to, chapter, title, titleAt,
        start: offset(from), len: offset(to) - offset(from),
        parts: parts.map(part => ({ from: part.from, to: part.to, start: offset(part.from), len: offset(part.to) - offset(part.from) }))
      });
    };
    if (sheetsMode) {
      if (starts0[0].at > 0) addSheet(0, starts0[0].at, false, "", -1);
      starts0.forEach((entry, position) => {
        const to = starts0[position + 1]?.at ?? blocks.length;
        const titleBlock = blocks[entry.at];
        const titled = titleBlock.type === "heading" || (titleBlock.type === "paragraph" && blockText(titleBlock).length <= 120);
        addSheet(entry.at, to, true, entry.title, titled ? entry.at : -1);
      });
    } else {
      addSheet(0, blocks.length, false, "", -1);
    }

    const sheetOf = at => {
      let low = 0, high = sheets.length - 1, found = 0;
      while (low <= high) {
        const middle = (low + high) >> 1;
        if (sheets[middle].from <= at) { found = middle; low = middle + 1; } else high = middle - 1;
      }
      return found;
    };
    // A "Contents" heading is never a section of its own.
    const railStarts = starts0.filter(entry => !isContentsTitle(entry.title));
    const rail = railStarts.length >= 2 ? railStarts.map(entry => ({ title: entry.title, at: entry.at, sheet: sheetOf(entry.at) })) : [];
    let subs = [];
    if (fromToc && tocSubs.length) subs = tocSubs.map(entry => ({ title: entry.title, at: entry.at, sheet: sheetOf(entry.at) }));
    else {
      const subLevel = fromToc ? null : headingLevel === null ? null : headingLevel + 1;
      if (subLevel !== null) {
        subs = headingIndex.filter(index => blocks[index].level === subLevel)
          .map(index => ({ title: headingTitle(blocks[index]), at: index, sheet: sheetOf(index) }));
      }
    }
    // Sections before the first chapter (preface, introduction) are front
    // matter: rail items of their own, not chapters.
    if (rail.length) {
      const front = subs.filter(entry => entry.at < rail[0].at && !isContentsTitle(entry.title));
      if (front.length) {
        rail.unshift(...front.map(entry => ({ ...entry, front: true })));
        subs = subs.filter(entry => entry.at >= rail[front.length].at);
      }
    }

    // The book's own contents lists, with each entry's place.
    let hasContents = false;
    blocks.forEach(block => {
      if (block.type !== "toc") return;
      hasContents = true;
      for (const entry of block.entries) {
        if (entry.at !== undefined && entry.target === undefined) continue;
        const at = resolve(entry.target, entry.title);
        entry.at = at === undefined ? -1 : at;
      }
    });
    // A generated contents: the chapters, with their sections when there
    // are not too many of them.
    const listed = rail.map(entry => ({ title: entry.title, level: 0, at: entry.at }));
    if (subs.length <= 60) listed.push(...subs.map(entry => ({ title: entry.title, level: 1, at: entry.at })));
    listed.sort((a, b) => a.at - b.at);
    // The book's own "Contents" heading would only point back at itself.
    for (let index = listed.length - 1; index >= 0; index--) if (isContentsTitle(listed[index].title)) listed.splice(index, 1);
    // A section with no chapter above it (front matter) stands on its own.
    for (let index = 0; index < listed.length && listed[index].level; index++) listed[index].level = 0;
    const contents = listed.length >= 3 && wordTotal >= 2500 && !hasContents ? listed : [];

    return {
      title: parsed.title || "",
      kind,
      blocks,
      starts,
      sheets,
      sheetsMode,
      chapterAt: Object.fromEntries(starts0.map(entry => [entry.at, entry.title])),
      chapterLevel: fromToc ? null : headingLevel,
      rail,
      subs,
      anchors,
      notes: parsed.notes || {},
      contents,
      hasContents,
      total,
      words: wordTotal
    };
  }

  // Bytes -> book (runs in the worker; the page falls back to it).
  async function parseFile(bytes, kind, contentType = "") {
    let parsed;
    if (kind === "docx") parsed = await F.readDocx(bytes);
    else if (kind === "epub") parsed = await F.readEpub(bytes);
    else {
      let text = F.decodeTextBytes(bytes, contentType);
      const truncated = text.length > 4000000;
      if (truncated) text = text.slice(0, 4000000);
      if (kind === "markdown") {
        const { blocks, notes } = F.parseMarkdownBook(text);
        parsed = { title: "", sections: [{ blocks }], notes };
      } else {
        parsed = { title: "", sections: [{ blocks: detectTextChapters(F.plainTextToBlocks(text)) }] };
      }
      parsed.truncated = truncated;
    }
    const book = buildBook(parsed, { kind });
    book.truncated = !!parsed.truncated;
    return book;
  }

  return {
    BOOK_KINDS,
    headingKind,
    isCapsLine,
    detectTextChapters,
    chapterLevel,
    headingTitle,
    buildBook,
    parseFile,
    countWords
  };
});
