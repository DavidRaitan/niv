// Niv 1.15 highlights and memory: anchoring and re-finding, old quotes,
// review schedule, merging, grouping, Markdown. Made-up text only.
const test = require("node:test");
const assert = require("node:assert/strict");
const H = require("../niv-highlights.js");
const NivStoreModule = require("../niv-store.js");
const { createFakeIndexedDB } = require("./helpers/fake-indexeddb.js");

const nodes = (...values) => values.map(nodeValue => ({ nodeValue }));
const DAY = H.DAY;

test("an anchor is made and found again across text nodes, ignoring spaces", () => {
  // A PDF text layer: one node per line fragment, spaces in odd places.
  const page = nodes("The lantern keeper ", "counted the boats", "  twice,\nthen  slept.", " Morning came late.");
  const index = H.buildIndex(page);
  assert.equal(index.text, "Thelanternkeepercountedtheboatstwice,thenslept.Morningcamelate.");
  // "counted the boats twice" as the user selected it: node 1 offset 0 to node 2 offset 7.
  const start = H.posOf(index, page[1], 0), end = H.posOf(index, page[2], 7);
  const anchor = H.makeAnchor(index.text, start, end);
  assert.equal(anchor.quote, "countedtheboatstwice");
  assert.equal(anchor.prefix, "Thelanternkeeper");
  assert.equal(anchor.offset, start);
  const found = H.findAnchor(index.text, anchor);
  assert.deepEqual([found.start, found.end, found.how], [start, end, "exact"]);
  // Back to DOM points: the range starts in node 1 and ends after "twice".
  const from = H.pointAt(index, found.start), to = H.pointAt(index, found.end, true);
  assert.equal(from.node, page[1]); assert.equal(from.offset, 0);
  assert.equal(to.node, page[2]); assert.equal(page[2].nodeValue.slice(0, to.offset), "  twice");
});

test("the same words twice on a page: prefix and suffix pick the right one", () => {
  const text = H.keep("The tide was low. He waited. The tide was low again at noon, and the gulls left.");
  const second = text.lastIndexOf("Thetidewaslow");
  const anchor = H.makeAnchor(text, second, second + "Thetidewaslow".length);
  assert.equal(H.findAnchor(text, anchor).start, second);
  // Without context the saved offset breaks the tie.
  assert.equal(H.findAnchor(text, { quote: anchor.quote, offset: second }).start, second);
  assert.equal(H.findAnchor(text, { quote: anchor.quote, offset: 0 }).start, 0);
});

test("re-finding survives case, quote marks, OCR changes in the middle; a lost anchor gives null", () => {
  const original = H.keep("“Every harbour,” she said, “keeps a list of the ships that never came home to it.”");
  const anchor = H.makeAnchor(original, 0, original.length);
  // Curly vs straight quotes and different spacing are the same text.
  assert.equal(H.findAnchor(H.keep('"Every harbour," she said, "keeps a list of the ships that never came home to it."'), anchor).how, "exact");
  assert.equal(H.findAnchor(H.keep("“EVERY HARBOUR,” SHE SAID, “KEEPS A LIST OF THE SHIPS THAT NEVER CAME HOME TO IT.”"), anchor).how, "case");
  // OCR read two letters wrong in the middle: head and tail still match.
  const ocr = H.keep("Intro. “Every harbour,” she sa1d, “keeps a 1ist of the ships that never came home to it.” End.");
  const fuzzy = H.findAnchor(ocr, anchor);
  assert.equal(fuzzy.how, "fuzzy");
  assert.equal(ocr.slice(fuzzy.start, fuzzy.end), H.keep("“Every harbour,” she sa1d, “keeps a 1ist of the ships that never came home to it.”"));
  assert.equal(H.findAnchor(H.keep("A different page about orchards and bees."), anchor), null);
  assert.equal(H.findAnchor("", anchor), null);
  assert.equal(H.findAnchor("abc", { quote: "a" }), null, "one character is never an anchor");
});

test("soft hyphens and zero-width marks do not move positions", () => {
  const page = nodes("light­house keep​er");
  const index = H.buildIndex(page);
  assert.equal(index.text, "lighthousekeeper");
  const found = H.findAnchor(index.text, { quote: "housekeep" });
  const from = H.pointAt(index, found.start), to = H.pointAt(index, found.end, true);
  assert.equal(page[0].nodeValue.slice(from.offset, to.offset), "house keep");
});

test("old quotes in a note become highlights, with the comment under them", () => {
  const html = `<p>My thoughts.</p><blockquote>The keeper counted every boat twice. <span class="note-src" contenteditable="false" data-quote="The keeper counted every boat twice." data-page="4">p. iv</span></blockquote><p>Why twice?</p>`
    + `<blockquote>Fog &amp; salt. <span class="note-src" contenteditable="false" data-quote="Fog &amp; salt.">Go to text</span></blockquote><blockquote>No tag here.</blockquote>`;
  const quotes = H.quotesFromNoteHtml(html);
  assert.deepEqual(quotes, [
    { text: "The keeper counted every boat twice.", page: "4", label: "iv", note: "Why twice?" },
    { text: "Fog & salt.", page: "", label: "", note: "" }
  ]);
  assert.deepEqual(H.quotesFromNoteHtml(""), []);
});

test("review schedule: about 1 day, 3 days, 1 week, 1 month, 3 months; again soon goes back", () => {
  const now = Date.UTC(2026, 11, 7);
  const first = H.startReview(now);
  assert.equal(first.due - now, 1 * DAY);
  let review = first;
  const gaps = [];
  for (let i = 0; i < 6; i++) { review = H.nextReview(review, true, now); gaps.push((review.due - now) / DAY); }
  assert.deepEqual(gaps, [3, 7, 30, 90, 180, 180]);
  const soon = H.nextReview({ step: 3, due: now }, false, now);
  assert.deepEqual([soon.step, (soon.due - now) / DAY, soon.last, soon.count], [2, 1, now, 1]);
  assert.equal(H.nextReview({ step: 0 }, false, now).step, 0);
  // Only highlights with a note, and summaries with text, are reviewed.
  assert.equal(H.withReview({ id: "a", kind: "highlight", note: "" }, now).review, undefined);
  assert.equal(H.withReview({ id: "a", kind: "highlight", note: "Why it matters" }, now).review.due, now + DAY);
  assert.equal(H.withReview({ id: "s", kind: "summary", text: "It was about tides." }, now).review.step, 0);
});

test("the panel shows at most one card a day, the same one until it is answered", () => {
  const now = Date.UTC(2026, 11, 7, 9);
  const record = { id: "doc", title: "Made-up Tides", items: [
    { id: "a", kind: "highlight", text: "A", note: "n", review: { step: 0, due: now - 3 * DAY } },
    { id: "b", kind: "highlight", text: "B", note: "n", review: { step: 0, due: now - DAY } },
    { id: "c", kind: "highlight", text: "C", note: "", review: { step: 0, due: now - 9 * DAY } },
    { id: "d", kind: "summary", chapter: "Two", text: "About fog.", review: { step: 0, due: now + DAY } }
  ] };
  let { card, today } = H.pickCard([record], null, { now });
  assert.equal(card.item.id, "a", "most overdue first; no note = no review");
  assert.equal(H.pickCard([record], today, { now: now + 1000 }).card.item.id, "a", "same card again today");
  today = { ...today, done: ["a"] };
  assert.equal(H.pickCard([record], today, { now }).card, null, "one a day");
  assert.equal(H.pickCard([record], today, { now, perDay: 3 }).card.item.id, "b");
  assert.equal(H.pickCard([record], today, { now: now + DAY }).card.item.id, "a", "a new day");
  assert.equal(H.pickCard([record], null, { now, perDay: 0 }).card, null, "turned off");
  assert.equal(H.summaryQuestion("Chapter 2: Fog", "Made-up Tides"), "What was Chapter 2: Fog of Made-up Tides about?");
});

test("merging highlights: union by id, newer wins, tombstones stay, ties by deviceId, unknown fields kept", () => {
  const a = { id: "h1", kind: "highlight", text: "Salt", page: "1", color: "yellow", note: "", createdAt: 1, updatedAt: 10, deviceId: "dA" };
  const b = { ...a, color: "blue", updatedAt: 20, deviceId: "dB" };
  const gone = { id: "h2", kind: "highlight", deleted: true, updatedAt: 30 };
  const old2 = { id: "h2", kind: "highlight", text: "Wind", page: "1", createdAt: 2, updatedAt: 5 };
  const merged = H.combineItems([a, old2], [b, gone]);
  assert.equal(merged.find(item => item.id === "h1").color, "blue");
  assert.equal(merged.find(item => item.id === "h2").deleted, true, "a delete is not undone by an older copy");
  assert.deepEqual(H.combineItems([b, gone], [a, old2]).map(i => i.id).sort(), merged.map(i => i.id).sort(), "order does not matter");
  // Same time: the higher deviceId wins on every device.
  const x = { ...a, color: "green", updatedAt: 50, deviceId: "dA" }, y = { ...a, color: "blue", updatedAt: 50, deviceId: "dZ" };
  assert.equal(H.combineItems([x], [y])[0].color, "blue");
  assert.equal(H.combineItems([y], [x])[0].color, "blue");
  // A later Niv's fields on an item survive when this version's copy wins.
  const future = { ...a, strokeWidth: 2, updatedAt: 5 };
  assert.equal(H.combineItems([b], [future])[0].strokeWidth, 2);
});

test("merging highlights: both devices changed a note = both texts; the same words twice = one highlight", () => {
  const base = 100;
  const mine = { id: "h1", kind: "highlight", text: "Salt", page: "1", note: "Reminds me of the sea.", createdAt: 1, updatedAt: 150 };
  const theirs = { ...mine, note: "A word for memory.", updatedAt: 160 };
  const both = H.combineItems([mine], [theirs], base)[0];
  assert.equal(both.note, "A word for memory.\n\nReminds me of the sea.");
  // Only one side changed since the last sync: no doubling.
  assert.equal(H.combineItems([{ ...mine, updatedAt: 90 }], [theirs], base)[0].note, "A word for memory.");
  // Two devices highlighted the same words on the same page under different ids.
  const one = { id: "hA", kind: "highlight", text: "The  tide ran", page: "3", note: "first", color: "yellow", createdAt: 10, updatedAt: 10 };
  const two = { id: "hB", kind: "highlight", text: "The tide ran", page: "3", note: "second", color: "blue", createdAt: 20, updatedAt: 20 };
  const out = H.combineItems([one], [two]);
  const keep = out.find(item => item.id === "hA"), drop = out.find(item => item.id === "hB");
  assert.ok(!keep.deleted);
  assert.equal(keep.note, "first\n\nsecond");
  assert.equal(keep.color, "blue");
  assert.equal(drop.deleted, true);
  assert.deepEqual(H.combineItems(out, out), out, "running it again changes nothing");
});

test("the store keeps both devices' highlights when a record comes in (restore, sync)", async () => {
  const store = NivStoreModule.create({ indexedDB: createFakeIndexedDB(), now: () => 1000, deviceId: "dA" });
  await store.put("highlights", { id: "doc", docId: "doc", title: "Made-up", items: [{ id: "h1", kind: "highlight", text: "One", page: "1", createdAt: 1, updatedAt: 1 }] });
  await store.merge("highlights", [{ id: "doc", docId: "doc", title: "Made-up", updatedAt: 500, items: [{ id: "h2", kind: "highlight", text: "Two", page: "1", createdAt: 2, updatedAt: 2 }] }]);
  const record = await store.get("highlights", "doc");
  assert.deepEqual(record.items.map(item => item.id).sort(), ["h1", "h2"]);
  // An older incoming record still adds its items, never removes ours.
  await store.merge("highlights", [{ id: "doc", docId: "doc", updatedAt: 1, items: [{ id: "h3", kind: "highlight", text: "Three", page: "2", createdAt: 3, updatedAt: 3 }] }]);
  assert.equal((await store.get("highlights", "doc")).items.length, 3);
});

test("rows: grouped by book, collection, language, month, year and colour; filtered and searched", () => {
  const t = (y, m, d) => Date.UTC(y, m - 1, d, 12);
  const records = [
    { id: "d1", title: "Made-up Tides", items: [
      { id: "1", kind: "highlight", text: "The tide keeps its own calendar.", note: "Like habits", color: "yellow", page: "3", createdAt: t(2026, 11, 2) },
      { id: "2", kind: "highlight", text: "La marea no espera a nadie y el puerto lo sabe.", color: "blue", page: "9", createdAt: t(2026, 12, 1) },
      { id: "3", kind: "summary", chapter: "One", text: "Tides as clocks.", createdAt: t(2025, 5, 5) },
      { id: "x", kind: "highlight", text: "gone", deleted: true },
      { id: "col:sea", kind: "collection", name: "Sea" }
    ] },
    { id: "d2", title: "Made-up Orchards", items: [
      { id: "4", kind: "highlight", text: "עץ התפוח זוכר את החורף", color: "green", createdAt: t(2026, 12, 5) }
    ] }
  ];
  const rows = H.flatten(records);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map(row => row.id), ["4", "2", "1", "3"], "newest first");
  assert.deepEqual(rows.map(row => row.lang), ["he", "es", "en", "en"]);
  assert.deepEqual(H.groupRows(rows, "book").map(g => [g.label, g.rows.length]), [["Made-up Orchards", 1], ["Made-up Tides", 3]]);
  assert.deepEqual(H.groupRows(rows, "collection").map(g => g.label), ["Sea", "Not in a collection"]);
  assert.deepEqual(H.groupRows(rows, "lang").map(g => g.label), ["English", "Hebrew", "Spanish"]);
  assert.deepEqual(H.groupRows(rows, "month").map(g => g.label), ["December 2026", "November 2026", "May 2025"]);
  assert.deepEqual(H.groupRows(rows, "year").map(g => g.label), ["2026", "2025"]);
  assert.deepEqual(H.groupRows(rows, "color").map(g => g.key), ["accent", "yellow", "green", "blue"]);
  assert.deepEqual(H.filterRows(rows, { query: "habits" }).map(r => r.id), ["1"], "notes are searched");
  assert.deepEqual(H.filterRows(rows, { query: "TIDE calendar" }).map(r => r.id), ["1"]);
  assert.deepEqual(H.filterRows(rows, { color: "green" }).map(r => r.id), ["4"]);
  assert.deepEqual(H.filterRows(rows, { collection: "Sea" }).length, 3);
  assert.deepEqual(H.filterRows(rows, { collection: H.NO_COLLECTION }).map(r => r.id), ["4"]);
  assert.deepEqual(H.filterRows(rows, { year: 2025 }).map(r => r.id), ["3"]);
  assert.deepEqual(H.filterRows(rows, { month: "2026-12", lang: "es" }).map(r => r.id), ["2"]);
});

test("Markdown export follows the groups shown; the readable notes list highlights and summaries", () => {
  const rows = H.flatten([{ id: "d1", title: "Made-up Tides", items: [
    { id: "1", kind: "highlight", text: "The tide keeps its own calendar.", note: "Like habits", page: "3", createdAt: Date.UTC(2026, 11, 2) },
    { id: "3", kind: "summary", chapter: "One", text: "Tides as clocks.", createdAt: Date.UTC(2026, 11, 1) }
  ] }]);
  const md = H.toMarkdown(H.groupRows(rows, "book"));
  assert.match(md, /^# Highlights\n\n## Made-up Tides\n\n> The tide keeps its own calendar\.\n\n— p\. 3 · 2 Dec 2026\n\nLike habits\n/);
  assert.match(md, /\*\*One\*\* \(my summary\): Tides as clocks\./);
  const readable = H.recordMarkdown({ items: [
    { id: "1", kind: "highlight", text: "Salt and time.", label: "12", color: "blue", note: "Why: it rhymes with my week.", anchor: { sheet: 2 } },
    { id: "s", kind: "summary", chapter: "Two", text: "Fog." }
  ] });
  assert.match(readable, /## Highlights\n\n> Salt and time\.\n\n— p\. 12 · blue\n\nWhy: it rhymes with my week\./);
  assert.match(readable, /## Chapter summaries\n\n### Two\n\nFog\./);
});

test("2,000 made-up highlights group, filter and search in a few milliseconds", () => {
  const records = Array.from({ length: 80 }, (_, b) => ({ id: `d${b}`, title: `Made-up Book ${b}`, items: Array.from({ length: 25 }, (_, i) => ({
    id: `h${b}-${i}`, kind: "highlight", text: `Made-up sentence ${i} about harbours, lamps and the patient sea number ${b}.`,
    note: i % 3 ? "" : `note ${i}`, color: H.COLORS[i % 4], page: String(i + 1), createdAt: Date.UTC(2026, i % 12, 1 + b % 28)
  })).concat([{ id: "col:x", kind: "collection", name: `Shelf ${b % 5}` }]) }));
  const started = performance.now();
  const rows = H.flatten(records);
  for (const by of ["book", "collection", "lang", "month", "year", "color"]) H.groupRows(H.filterRows(rows, { query: "lamps sea" }), by);
  const elapsed = performance.now() - started;
  assert.equal(rows.length, 2000);
  assert.ok(elapsed < 200, `took ${elapsed} ms`);
});

test("chapter titles: notes, index and contents never get the end-of-chapter card", () => {
  assert.equal(H.isChapterTitle("Chapter 3: The Fog"), true);
  assert.equal(H.isChapterTitle("Notes"), false);
  assert.equal(H.isChapterTitle("Index"), false);
  assert.equal(H.isChapterTitle("Contents"), false);
  assert.equal(H.isChapterTitle(""), false);
  assert.equal(H.chapterKeyOf(4, "  Chapter 3:  The Fog "), "4|chapter 3: the fog");
  assert.match(H.springEasing(), /^linear\(0, [\d., ]+, 1\)$/);
});
