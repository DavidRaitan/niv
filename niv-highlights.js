// @ts-check
// Niv's highlights and memory model (v1.15): pure functions, no DOM, so the
// readers, the Highlights page, the panel, the sync engine and the node tests
// all share one set of rules.
//
// One record per document in Niv's store "highlights" (id = the document's
// id, like notes): { id, docId, title, items: [...], updatedAt, deleted }.
// Every item has its own id, updatedAt and `deleted` (a tombstone), so two
// devices merge item by item (niv-store.js combineItems). Item kinds:
//   highlight  { text, key, page, label, chapter, color, note, lang, createdAt,
//                review?, anchor: { fp, extractorVersion, sheet, page, offset,
//                quote, prefix, suffix } } (W3C TextQuote style; see
//                project-docs/data-model.md)
//   summary    { chapter, chapterKey, text, lang, createdAt, review }
//              (id "sum:<chapterKey>": the user's own chapter summary)
//   asked      { chapterKey } (id "ask:<chapterKey>": the end-of-chapter card
//              was shown; never shown twice, on any device)
//   collection { name } (id "col:<name>": this document is in that collection)
// Quotes saved before 1.15 (blockquotes in the note) become highlights once
// (quotesFromNoteHtml); the blockquote stays in the note, nothing is lost.
//
// Anchors: page/sheet + the exact words + 32 characters either side, all
// compared without whitespace (PDF text layers and the selection disagree on
// spaces). findAnchor re-finds them: exact, then case-insensitive, then head
// and tail of the quote (OCR or a reflow changed the middle).
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.NivHighlights = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const COLORS = ["accent", "yellow", "green", "blue"];
  const COLOR_NAMES = { accent: "Accent", yellow: "Yellow", green: "Green", blue: "Blue" };
  const DAY = 86400000;
  // Review gaps: about 1 day, 3 days, 1 week, 1 month, 3 months, then 6 months.
  const INTERVALS = [1, 3, 7, 30, 90, 180];
  const CONTEXT = 32;
  const WHY_PROMPT = "If you want to remember this, write why you found it interesting. It’s worth the minute.";
  const CHAPTER_PROMPT = "In a sentence or two, what was this chapter about?";
  const time = value => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);

  // ---- Text for comparing: no whitespace, no soft hyphens or zero-width
  // marks, one kind of quote mark. Each kept character is one character, so
  // positions map straight back to the page.
  const SKIP = /[\s­​-‍⁠﻿]/;
  const FOLD = { "‘": "'", "’": "'", "‚": "'", "‛": "'", "“": '"', "”": '"', "„": '"', "‟": '"', "‐": "-", "‑": "-" };
  function keep(text) {
    let out = "";
    for (const char of String(text || "")) if (!SKIP.test(char)) out += FOLD[char] || char;
    return out;
  }
  // Display text: one space between words.
  const clean = text => String(text || "").replace(/\s+/g, " ").trim();
  // Same words on the same page = the same highlight (the 1.12.4 rule).
  function keyOf(text, page) {
    const words = String(text || "").normalize("NFC").replace(/[‘’‚‛]/g, "'").replace(/[“”„‟]/g, '"').replace(/\s+/g, " ").trim();
    return words ? `${String(page || "").trim()}|${words}` : "";
  }

  // ---- An index over text nodes (anything with .nodeValue): the kept text of
  // all nodes in order, where each node starts in it, and the way back.
  function buildIndex(nodes) {
    const list = [], starts = [];
    let text = "";
    for (const node of nodes) {
      const value = keep(node.nodeValue);
      if (!value) continue;
      list.push(node); starts.push(text.length); text += value;
    }
    return { nodes: list, starts, text };
  }
  // Characters kept in the first `offset` characters of a node.
  function keptBefore(value, offset) {
    let count = 0;
    for (let i = 0; i < Math.min(offset, value.length); i++) {
      const code = value.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) { i++; count += 2; continue; } // surrogate pair stays whole
      if (!SKIP.test(value[i])) count++;
    }
    return count;
  }
  // Position in index.text of (node, offset); null when the node is not in it.
  function posOf(index, node, offset) {
    const at = index.nodes.indexOf(node);
    if (at < 0) return null;
    return index.starts[at] + keptBefore(String(node.nodeValue || ""), offset);
  }
  // The node and raw offset of a position. `end` = the place right after the
  // character before `pos` (so a range ends inside the right node).
  function pointAt(index, pos, end = false) {
    const { nodes, starts, text } = index;
    if (!nodes.length) return null;
    const want = Math.max(0, Math.min(pos, text.length));
    const target = end ? want - 1 : want;
    let low = 0, high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= Math.max(0, target)) low = middle; else high = middle - 1;
    }
    const node = nodes[low], value = String(node.nodeValue || "");
    let count = starts[low];
    for (let i = 0; i < value.length; i++) {
      if (SKIP.test(value[i])) continue;
      if (end ? count === target : count === want) return { node, offset: end ? i + 1 : i };
      count++;
    }
    return { node, offset: value.length };
  }

  // The anchor of text[start, end) in an index's text.
  function makeAnchor(text, start, end) {
    return {
      quote: text.slice(start, end),
      prefix: text.slice(Math.max(0, start - CONTEXT), start),
      suffix: text.slice(end, end + CONTEXT),
      offset: start
    };
  }
  // How well the text around [start, end) agrees with the anchor's context.
  function contextScore(text, start, end, anchor) {
    let score = 0;
    const prefix = anchor.prefix || "", suffix = anchor.suffix || "";
    for (let i = 1; i <= prefix.length && start - i >= 0 && text[start - i] === prefix[prefix.length - i]; i++) score++;
    for (let i = 0; i < suffix.length && end + i < text.length && text[end + i] === suffix[i]; i++) score++;
    return score;
  }
  function allIndexes(haystack, needle, limit = 200) {
    const out = [];
    if (!needle) return out;
    for (let at = haystack.indexOf(needle); at >= 0 && out.length < limit; at = haystack.indexOf(needle, at + 1)) out.push(at);
    return out;
  }
  // The candidate whose surroundings agree best; a tie goes to the one
  // nearest the saved offset.
  function best(text, candidates, anchor) {
    let pick = null, top = -1, gap = Infinity;
    const at = Number.isFinite(anchor.offset) ? anchor.offset : null;
    for (const [start, end] of candidates) {
      const score = contextScore(text, start, end, anchor);
      const distance = at == null ? 0 : Math.abs(start - at);
      if (score > top || (score === top && distance < gap)) { top = score; gap = distance; pick = { start, end, score }; }
    }
    return pick;
  }
  // Find an anchor in an index's text: { start, end, how } or null.
  function findAnchor(text, anchor) {
    const exact = keep(anchor?.quote ?? anchor?.exact);
    if (!text || exact.length < 2) return null;
    const ctx = { prefix: keep(anchor.prefix), suffix: keep(anchor.suffix), offset: Number(anchor.offset) };
    let hits = allIndexes(text, exact).map(at => [at, at + exact.length]);
    if (hits.length) return { ...best(text, hits, ctx), how: "exact" };
    const lower = text.toLowerCase(), lowerExact = exact.toLowerCase();
    if (lower.length === text.length && lowerExact.length === exact.length) {
      hits = allIndexes(lower, lowerExact).map(at => [at, at + exact.length]);
      if (hits.length) return { ...best(text, hits, ctx), how: "case" };
    }
    // Head and tail: the first and last few characters, at about the right
    // distance apart. Short quotes must match exactly.
    if (exact.length < 12) return null;
    const size = Math.min(24, Math.max(6, Math.floor(exact.length / 3)));
    const head = lowerExact.slice(0, size), tail = lowerExact.slice(-size);
    const candidates = [];
    for (const at of allIndexes(lower, head)) {
      const from = at + Math.floor(exact.length * 0.7) - size, to = at + Math.ceil(exact.length * 1.3);
      const window = lower.slice(Math.max(at + size, from), to);
      let found = window.indexOf(tail);
      let end = -1;
      while (found >= 0) { end = Math.max(at + size, from) + found + size; if (Math.abs(end - at - exact.length) <= exact.length * 0.3) break; found = window.indexOf(tail, found + 1); }
      if (end > at) candidates.push([at, end]);
    }
    // Only the head survived (the end changed): keep the length.
    if (!candidates.length && exact.length >= 40) for (const at of allIndexes(lower, head, 5)) candidates.push([at, Math.min(text.length, at + exact.length)]);
    if (!candidates.length) {
      for (const at of allIndexes(lower, tail, 5)) candidates.push([Math.max(0, at + size - exact.length), at + size]);
      if (!candidates.length || exact.length < 40) return null;
    }
    return { ...best(text, candidates, ctx), how: "fuzzy" };
  }

  // ---- Items and records ----
  const newId = (now = Date.now()) => `h${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const live = item => !!item && !item.deleted;
  const chapterKeyOf = (position, title) => `${Number(position) || 0}|${clean(title).toLowerCase().slice(0, 80)}`;
  // Chapters the end-of-chapter card never asks about.
  const NOT_A_CHAPTER = /^(?:contents|table of contents|índice|תוכן|notes|endnotes|notas|הערות|bibliography|references|further reading|bibliograf|index|índice analítico|מפתח|glossary|glosario|acknowledge?ments|agradecimientos|תודות|copyright|about the author|title page|cover)\b/iu;
  const isChapterTitle = title => !!clean(title) && !NOT_A_CHAPTER.test(clean(title));

  // A note or summary to look back on gets a review schedule.
  function startReview(now = Date.now()) { return { step: 0, due: now + INTERVALS[0] * DAY, last: 0, count: 0 }; }
  // "Remembered" pushes the next date out one step; "Show me again soon"
  // brings it back to tomorrow and one step back.
  function nextReview(review, remembered, now = Date.now()) {
    const step = Math.max(0, Math.min(INTERVALS.length - 1, Number(review?.step) || 0));
    const next = remembered ? Math.min(INTERVALS.length - 1, step + 1) : Math.max(0, step - 1);
    const days = remembered ? INTERVALS[next] : INTERVALS[0];
    return { step: next, due: now + days * DAY, last: now, count: (Number(review?.count) || 0) + 1 };
  }
  const reviewable = item => live(item) && ((item.kind === "highlight" && clean(item.note)) || (item.kind === "summary" && clean(item.text)));
  // Give a highlight a schedule when it gets a note (keep one that exists).
  function withReview(item, now = Date.now()) {
    if (!reviewable(item)) return item;
    return item.review ? item : { ...item, review: startReview(now) };
  }

  // One record changed by `change(items)` (which returns the new items).
  function updateRecord(record, base, change, now = Date.now()) {
    const items = change([...(record?.items || [])]);
    return { ...(record || {}), ...base, items, updatedAt: now, deleted: false };
  }
  // Patch one item by id; a new item when it is not there.
  function upsert(items, item, now = Date.now()) {
    const at = items.findIndex(other => other.id === item.id);
    const next = { ...(at >= 0 ? items[at] : {}), ...item, updatedAt: now, deleted: !!item.deleted };
    if (at >= 0) items[at] = next; else items.push(next);
    return next;
  }
  const tombstone = (item, now = Date.now()) => ({ id: item.id, kind: item.kind, deleted: true, updatedAt: now,
    ...(item.kind === "highlight" ? { key: item.key || keyOf(item.text, item.page) } : {}), ...(item.chapterKey ? { chapterKey: item.chapterKey } : {}) });

  // Merging items lives in niv-store.js (the store, backup restore and the
  // sync engine all use it): union by id, newer wins, ties by deviceId,
  // both-changed notes keep both texts, one highlight per key.
  const storeModule = () => (typeof module === "object" && module.exports && typeof require === "function") ? require("./niv-store.js") : globalThis.NivStore;
  const combineItems = (...args) => storeModule().combineItems(...args);
  const combineRecords = (...args) => storeModule().combineRecords(...args);

  // ---- Old quotes (blockquotes with a page tag in a note's HTML) ----
  const decode = text => String(text).replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  const plain = html => decode(String(html || "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h\d)>/gi, "\n").replace(/<[^>]+>/g, ""));
  function quotesFromNoteHtml(html) {
    const out = [];
    const source = String(html || "");
    const pattern = /<blockquote[^>]*>([\s\S]*?)<\/blockquote>(\s*<p[^>]*>([\s\S]*?)<\/p>)?/gi;
    for (let match; (match = pattern.exec(source));) {
      const inner = match[1];
      const tag = inner.match(/<span[^>]*class="[^"]*note-src[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
      if (!tag) continue;
      const attrs = tag[0];
      const page = decode((attrs.match(/data-page="([^"]*)"/) || [])[1] || "");
      const shown = clean(plain(tag[1]));
      const label = /^p\.\s*/.test(shown) ? shown.replace(/^p\.\s*/, "") : "";
      const text = clean(plain(inner.replace(tag[0], "")));
      if (text.length < 2) continue;
      // The comment written right under the quote ("Comment on this").
      const after = match[3] != null && !/<blockquote/i.test(match[3]) ? clean(plain(match[3])).slice(0, 2000) : "";
      out.push({ text, page, label, note: after });
    }
    return out;
  }

  // ---- Language, for grouping (by script, then common words) ----
  const LATIN_WORDS = {
    en: /^(the|and|of|to|is|in|that|it|was|for|with|as|his|her|they|this|which|not|but|are|be|from|have|had|by)$/,
    es: /^(el|la|los|las|de|que|y|en|un|una|es|por|con|para|se|del|al|lo|como|pero|más|su|sus|no)$/,
    fr: /^(le|la|les|des|et|est|un|une|du|que|qui|dans|pour|pas|sur|au|avec|ce|il|elle|sont|nous|vous)$/,
    de: /^(der|die|das|und|ist|nicht|ein|eine|zu|den|von|mit|sich|des|auf|für|im|dem|auch|es|wir|sie)$/
  };
  function detectLanguage(text) {
    const sample = String(text || "").slice(0, 600);
    const count = re => (sample.match(re) || []).length;
    const letters = count(/\p{L}/gu) || 1;
    if (count(/[֐-׿]/g) / letters > 0.3) return "he";
    if (count(/[؀-ۿ]/g) / letters > 0.3) return "ar";
    if (count(/[Ѐ-ӿ]/g) / letters > 0.3) return "ru";
    if (count(/[Ͱ-Ͽ]/g) / letters > 0.3) return "el";
    if (count(/[぀-ヿ]/g) > 2) return "ja";
    if (count(/[가-힯]/g) > 2) return "ko";
    if (count(/[一-鿿]/g) / letters > 0.3) return "zh";
    const words = sample.toLowerCase().match(/\p{L}+/gu) || [];
    let top = "en", most = 0;
    for (const [lang, re] of Object.entries(LATIN_WORDS)) {
      const n = words.filter(word => re.test(word)).length + (lang === "es" ? count(/[ñ¿¡]/g) * 2 : 0) + (lang === "de" ? count(/[ßäöü]/g) : 0);
      if (n > most) { most = n; top = lang; }
    }
    return top;
  }
  const LANGUAGE_NAMES = { en: "English", he: "Hebrew", es: "Spanish", fr: "French", de: "German", ar: "Arabic", ru: "Russian", el: "Greek", ja: "Japanese", ko: "Korean", zh: "Chinese" };

  // ---- The Highlights page: rows, filters, groups, Markdown ----
  // One row per live highlight or summary across all records.
  function flatten(records, docs = new Map()) {
    const rows = [];
    for (const record of records || []) {
      if (!record || record.deleted) continue;
      const items = record.items || [];
      const collections = items.filter(item => item.kind === "collection" && live(item)).map(item => item.name).filter(Boolean);
      const card = docs.get?.(record.id) || null;
      const book = clean(record.title || card?.title || "Untitled");
      for (const item of items) {
        if (!live(item) || (item.kind !== "highlight" && item.kind !== "summary")) continue;
        const text = item.kind === "summary" ? item.text : item.text;
        const createdAt = time(item.createdAt) || time(item.updatedAt);
        rows.push({
          id: item.id, docId: record.id, kind: item.kind, book, collections,
          text: clean(text), note: item.kind === "summary" ? "" : String(item.note || "").trim(),
          chapter: clean(item.chapter), color: COLORS.includes(item.color) ? item.color : "accent",
          page: item.label || item.page || "", lang: item.lang || detectLanguage(text), createdAt,
          hay: `${text} ${item.note || ""} ${book} ${item.chapter || ""}`.toLowerCase()
        });
      }
    }
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  }
  const monthOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  // filter: { query, color, book, collection, lang, month, year }
  function filterRows(rows, filter = {}) {
    const words = clean(filter.query).toLowerCase().split(" ").filter(Boolean);
    return rows.filter(row => (!filter.color || row.color === filter.color)
      && (!filter.book || row.book === filter.book)
      && (!filter.collection || (filter.collection === NO_COLLECTION ? !row.collections.length : row.collections.includes(filter.collection)))
      && (!filter.lang || row.lang === filter.lang)
      && (!filter.month || monthOf(row.createdAt) === filter.month)
      && (!filter.year || String(new Date(row.createdAt).getFullYear()) === String(filter.year))
      && words.every(word => row.hay.includes(word)));
  }
  const NO_COLLECTION = "\u0000none";
  // by: book | collection | lang | month | year | color. Groups in a stable,
  // useful order: books by their newest highlight, dates newest first, the
  // rest by name; a highlight is in every collection its book is in.
  function groupRows(rows, by = "book") {
    const groups = new Map();
    const add = (key, label, row) => {
      let group = groups.get(key);
      if (!group) groups.set(key, group = { key, label, rows: [], newest: 0 });
      group.rows.push(row);
      group.newest = Math.max(group.newest, row.createdAt);
    };
    for (const row of rows) {
      if (by === "collection") {
        if (!row.collections.length) add(NO_COLLECTION, "Not in a collection", row);
        for (const name of row.collections) add(`c:${name}`, name, row);
      } else if (by === "lang") add(row.lang, LANGUAGE_NAMES[row.lang] || row.lang.toUpperCase(), row);
      else if (by === "month") { const d = new Date(row.createdAt); add(monthOf(row.createdAt), `${MONTHS[d.getMonth()]} ${d.getFullYear()}`, row); }
      else if (by === "year") add(String(new Date(row.createdAt).getFullYear()), String(new Date(row.createdAt).getFullYear()), row);
      else if (by === "color") add(row.color, COLOR_NAMES[row.color] || row.color, row);
      else add(`b:${row.book}`, row.book, row);
    }
    const list = [...groups.values()];
    if (by === "month" || by === "year") list.sort((a, b) => (a.key < b.key ? 1 : -1));
    else if (by === "book") list.sort((a, b) => b.newest - a.newest);
    else if (by === "color") list.sort((a, b) => COLORS.indexOf(a.key) - COLORS.indexOf(b.key));
    else list.sort((a, b) => Number(a.key === NO_COLLECTION) - Number(b.key === NO_COLLECTION) || a.label.localeCompare(b.label));
    return list;
  }
  const dateLabel = ms => { const d = new Date(ms); return `${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)} ${d.getFullYear()}`; };
  function toMarkdown(groups, { title = "Highlights", by = "book" } = {}) {
    const lines = [`# ${title}`, ""];
    for (const group of groups) {
      lines.push(`## ${group.label}`, "");
      for (const row of group.rows) {
        if (row.kind === "summary") {
          lines.push(`**${row.chapter || "Chapter"}** (my summary): ${row.text}`);
        } else {
          lines.push(...row.text.split("\n").map(line => `> ${line}`));
        }
        const where = [by === "book" ? "" : row.book, row.page ? `p. ${row.page}` : row.chapter, dateLabel(row.createdAt)].filter(Boolean).join(" · ");
        lines.push("", `— ${where}`);
        if (row.note) lines.push("", ...row.note.split("\n"));
        lines.push("");
      }
    }
    return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`;
  }
  // The highlights part of a document's readable .niv/notes/<title>.md.
  function recordMarkdown(record) {
    const items = (record?.items || []).filter(live);
    const marks = items.filter(item => item.kind === "highlight").sort((a, b) => (Number(a.anchor?.sheet) || 0) - (Number(b.anchor?.sheet) || 0) || (Number(a.anchor?.offset) || 0) - (Number(b.anchor?.offset) || 0) || time(a.createdAt) - time(b.createdAt));
    const sums = items.filter(item => item.kind === "summary" && clean(item.text));
    const lines = [];
    if (marks.length) {
      lines.push("## Highlights", "");
      for (const mark of marks) {
        lines.push(...clean(mark.text).split("\n").map(line => `> ${line}`), "", `— ${[mark.label || mark.page ? `p. ${mark.label || mark.page}` : mark.chapter, mark.color !== "accent" ? mark.color : ""].filter(Boolean).join(" · ") || "highlight"}`);
        if (clean(mark.note)) lines.push("", String(mark.note).trim());
        lines.push("");
      }
    }
    if (sums.length) {
      lines.push("## Chapter summaries", "");
      for (const sum of sums) lines.push(`### ${sum.chapter || "Chapter"}`, "", String(sum.text).trim(), "");
    }
    return lines.join("\n").trim();
  }

  // ---- Resurfacing: which card the panel shows today ----
  // Due items (notes on highlights and chapter summaries), most overdue first.
  function dueItems(records, now = Date.now()) {
    const due = [];
    for (const record of records || []) {
      if (!record || record.deleted) continue;
      for (const item of record.items || []) {
        if (!reviewable(item) || !item.review || time(item.review.due) > now) continue;
        due.push({ record, item });
      }
    }
    return due.sort((a, b) => time(a.item.review.due) - time(b.item.review.due));
  }
  const dayOf = (ms = Date.now()) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  // today = { day, shown: [ids], done: [ids] } (kept per device). At most
  // `perDay` cards a day; the card being looked at stays until it is answered.
  function pickCard(records, today, { now = Date.now(), perDay = 1 } = {}) {
    const day = dayOf(now);
    const log = today?.day === day ? { day, shown: [...(today.shown || [])], done: [...(today.done || [])] } : { day, shown: [], done: [] };
    if (perDay <= 0) return { card: null, today: log };
    const due = dueItems(records, now);
    const open = log.shown.find(id => !log.done.includes(id));
    const stillDue = open && due.find(entry => entry.item.id === open);
    if (stillDue) return { card: stillDue, today: log };
    if (log.shown.length >= perDay) return { card: null, today: log };
    const next = due.find(entry => !log.shown.includes(entry.item.id));
    if (next) log.shown.push(next.item.id);
    return { card: next || null, today: log };
  }
  const summaryQuestion = (chapter, book) => `What was ${clean(chapter) || "this chapter"} of ${clean(book) || "this book"} about?`;

  // Springs: a critically damped spring as CSS linear() points (Apple's
  // default feel: no overshoot, quick settle). omega in rad/s.
  function springEasing(omega = 22, duration = 0.36, points = 18) {
    const values = [];
    for (let i = 0; i <= points; i++) {
      const t = (i / points) * duration;
      values.push(i === points ? 1 : 1 - (1 + omega * t) * Math.exp(-omega * t));
    }
    return `linear(${values.map(v => Math.round(v * 1000) / 1000).join(", ")})`;
  }

  return {
    COLORS, COLOR_NAMES, INTERVALS, DAY, WHY_PROMPT, CHAPTER_PROMPT, LANGUAGE_NAMES, NO_COLLECTION,
    keep, clean, keyOf, buildIndex, posOf, pointAt, makeAnchor, findAnchor, newId, chapterKeyOf, isChapterTitle,
    startReview, nextReview, reviewable, withReview, updateRecord, upsert, tombstone, combineItems, combineRecords,
    quotesFromNoteHtml, detectLanguage, flatten, filterRows, groupRows, toMarkdown, recordMarkdown, monthOf, dateLabel,
    dueItems, dayOf, pickCard, summaryQuestion, springEasing
  };
});
