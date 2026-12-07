// Record shapes of Niv's store and sync format (project-docs/data-model.md).
// Used from JSDoc in the `// @ts-check` files:
//   /** @typedef {import("./types/records").HighlightItem} HighlightItem */
// Change this file, data-model.md and tests/fixtures/protocol together.
// Every shape allows unknown fields: a newer Niv may add some, and they are
// carried along untouched (data-model.md, "Format rules").

/** Fields every stored record has. A delete is a tombstone, never a gap. */
export interface BaseRecord {
  /** The document's id in the store; `fp:<fingerprint>` inside state files. */
  id: string;
  docId?: string;
  /** Milliseconds since 1970. Newer wins; ties go to the larger deviceId. */
  updatedAt?: number;
  deleted?: boolean;
  /** `d` + time + random, made once per install (chrome.storage.local nivDeviceId). */
  deviceId?: string;
  [unknown: string]: unknown;
}

/** Store `notes`: the note (chapter summaries appear as p.note-summary). */
export interface NoteRecord extends BaseRecord {
  html?: string;
  text?: string;
  title?: string;
}

export interface ChatMessage {
  role: "user" | "assistant" | string;
  text: string;
  at?: number;
  [unknown: string]: unknown;
}

/** Store `chats`: the Ask chat. */
export interface ChatRecord extends BaseRecord {
  messages?: ChatMessage[];
}

/** Store `positions`: the reading spot. */
export interface PositionRecord extends BaseRecord {
  offset?: number;
  length?: number;
  title?: string;
}

/** Spaced review: steps are 1, 3, 7, 30, 90, 180 days. */
export interface Review {
  step: number;
  due: number;
  last?: number;
  count?: number;
}

/** W3C TextQuote-style anchor. */
export interface Anchor {
  /** The document fingerprint (`f1-` + 32 hex). */
  fp?: string;
  /** Which extractor made the text: `pdf-1`, `file-1`. */
  extractorVersion?: string;
  sheet?: number;
  page?: string | number;
  /** A hint inside that sheet's text. */
  offset?: number;
  quote: string;
  prefix?: string;
  suffix?: string;
}

export type HighlightColor = "accent" | "yellow" | "green" | "blue";

/** Fields every item inside a highlights record has. */
export interface ItemBase {
  id: string;
  kind: "highlight" | "summary" | "asked" | "collection" | string;
  updatedAt?: number;
  deleted?: boolean;
  deviceId?: string;
  createdAt?: number;
  [unknown: string]: unknown;
}

export interface HighlightItem extends ItemBase {
  kind: "highlight";
  text: string;
  /** Page + the words without spaces: the same words on the same page are one highlight. */
  key?: string;
  page?: string | number;
  label?: string;
  chapter?: string;
  color?: HighlightColor | string;
  /** The why-note. */
  note?: string;
  lang?: string;
  review?: Review;
  anchor?: Anchor;
}

/** id `sum:<chapterKey>`: the user's chapter summary. */
export interface SummaryItem extends ItemBase {
  kind: "summary";
  chapter?: string;
  chapterKey: string;
  text: string;
  lang?: string;
  review?: Review;
}

/** id `ask:<chapterKey>`: the end-of-chapter card was shown. */
export interface AskedItem extends ItemBase {
  kind: "asked";
  chapterKey: string;
}

/** id `col:<name>`: this document is in that collection. */
export interface CollectionItem extends ItemBase {
  kind: "collection";
  name: string;
}

export type Item = HighlightItem | SummaryItem | AskedItem | CollectionItem | ItemBase;

/** Store `highlights`: one record per document. */
export interface HighlightsRecord extends BaseRecord {
  title?: string;
  items?: Item[];
}

export interface StoreRecords {
  notes?: NoteRecord;
  chats?: ChatRecord;
  positions?: PositionRecord;
  highlights?: HighlightsRecord;
  [unknownStore: string]: BaseRecord | undefined;
}

/** `.niv/state/<fp>.json`. */
export interface StateFile {
  app: "niv";
  kind: "doc-state";
  /** The major. A newer major is read but never written over. */
  format: number;
  /** Missing = 0 (1.14 files). Never lowered. */
  minor?: number;
  fp: string;
  title?: string;
  file?: string;
  path?: string;
  size?: number;
  url?: string;
  openedAt?: number;
  savedAt?: number;
  readable?: string;
  records: StoreRecords;
  [unknown: string]: unknown;
}

/** A sync target (niv-sync.js): the library folder today, Drive or CloudKit later. */
export interface SyncTarget {
  id: string;
  list(prefix: string): Promise<string[]>;
  /** null = missing; throws { code: "unreadable" } for a file that is not JSON. */
  read(path: string): Promise<any>;
  write(path: string, data: unknown): Promise<void>;
  remove(path: string): Promise<void>;
  /** false = not usable now (no permission). */
  available?(): Promise<boolean>;
  /** Readable copies (notes as Markdown). */
  writeText?(path: string, text: string): Promise<void>;
}
