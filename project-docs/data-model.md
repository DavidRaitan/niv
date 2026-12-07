# Niv data model and sync protocol (v1.15, format 2.1)

The contract every Niv client must keep (this extension now; the Swift app later). Shared made-up fixtures:
`tests/fixtures/protocol/*.json`, checked by `tests/niv-sync-format.test.js`. Record shapes as TypeScript types: `types/records.d.ts` (used by `npm run typecheck`). Change this file, the fixtures and the types together.

## Stores (IndexedDB `niv`, niv-store.js)
- One record per document in each store, `id` = the document's id (`fp:<fp>` inside state files).
- Every record: `{ id, docId, updatedAt, deleted, deviceId, ... }`. A delete is a tombstone (`deleted: true`, newer `updatedAt`), never a missing row, so it reaches other devices.
- `notes` `{ html, text, title }` - the note; chapter summaries also appear here as `p.note-summary` under the chapter's heading.
- `chats` `{ messages: [{ role, text, at }] }` - the Ask chat.
- `positions` `{ offset, length, title }` - the reading spot.
- `highlights` `{ title, items: [...] }` (1.15) - items each have `id, kind, updatedAt, deleted, deviceId, createdAt`:
  - `highlight` `{ text, key, page, label, chapter, color (accent|yellow|green|blue), note, lang, review?, anchor }`; `key` = page + the words without spaces, so the same words on the same page are one highlight.
  - `summary` `{ chapter, chapterKey, text, lang, review }`, id `sum:<chapterKey>` - the user's chapter summary.
  - `asked` `{ chapterKey }`, id `ask:<chapterKey>` - the end-of-chapter card was shown (never again, on any device).
  - `collection` `{ name }`, id `col:<name>` - this document is in that collection.
- `review` = `{ step, due, last, count }`; steps are 1, 3, 7, 30, 90, 180 days. Remembered = one step on; "Show me again soon" = tomorrow, one step back. Only highlights with a note and summaries get one.

## Anchor (W3C TextQuote style)
`{ fp, extractorVersion, sheet, page, offset, quote, prefix, suffix }`
- `fp` = the document fingerprint; `extractorVersion` = which text extractor made the text (`pdf-1`, `file-1`); bump it when the extracted text changes.
- `sheet`/`page` = where it was; `offset` = a hint inside that sheet's text; `quote` = the exact words, `prefix`/`suffix` = 32 characters either side.
- Re-finding compares without whitespace: the sheet and the next one first, then the whole document; exact, then case-insensitive, then the head and tail of the quote. The offset and context only break ties.

## Fingerprint
`f1-` + the first 32 hex of SHA-256(size as 8 bytes little-endian + first 64 KB + last 64 KB). The same bytes give the same fp on any computer, whatever the file is called. A new scheme gets a new prefix (`f2-`); never change `f1-`.

## State file `.niv/state/<fp>.json`
- Envelope: `{ app: "niv", kind: "doc-state", format: 2, minor: 1, fp, title, file, path, size, url, openedAt, savedAt, readable, records: { notes, chats, positions, highlights } }`. 1.14 files have no `minor` (= 0); they are read and upgraded.
- Format rules:
  - A newer `minor` is fine: keep every unknown top-level field, unknown store under `records`, unknown record field and unknown item field when rewriting. Never lower `minor`.
  - A newer major (`format` > 2) is read (its records merge in) but the file is never written over.
  - A file that does not parse or has no `app: "niv"` is unreadable: never overwritten, left for the user.
- `.niv/notes/<title>.md` is for people (note, highlights with their notes, summaries); it is written, never read back.

## Merge rules
- Records: three-way against the last synced copy (per target, store and record). One side changed = it wins. Both changed: notes keep both texts, delete vs edit keeps the edit, chats = union of messages, positions = newer, highlights = items merged.
- Items (niv-store `combineItems`): union by id; newer `updatedAt` wins; the loser's unknown fields are carried along; both changed since the base and both live = both notes (or summary texts) kept. Then two live highlights with the same `key` become one: the older keeps the latest colour, the notes joined, and the other becomes a tombstone.
- Ties: equal `updatedAt` is broken by `deviceId` (the larger string wins), so both devices pick the same winner. No deviceId on either side: the local copy stays.
- `deviceId`: made once per install (`d` + time + random, chrome.storage.local `nivDeviceId`), stamped on every record and item it writes.
