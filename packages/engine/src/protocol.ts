// The DocumentEngine message protocol.
//
// The DocumentEngine runs in the worker. The page talks to it with
// EngineRequest messages and applies EngineReply messages to its SpanStore
// (src/client.ts); the page's PageEngine (src/page.ts) writes same-frame
// results for edited lines into the same store. Field names never start with
// "_": LOAD mangles /^_[A-Za-z]/ properties in the worker chunk only.
//
// Exactness rule (fixes RA2's three hazards; implemented by SpanStore.applyBatch):
//   1. batches are applied line by line, in arrival order, which is version
//      order (the worker processes requests in order and postMessage is FIFO);
//   2. a batch line is remapped through every edit newer than the batch
//      (LineSplice deltas); a line inside a newer edit's replaced range is
//      dead and skipped;
//   3. a surviving line is applied only if the batch is at least as new as the
//      line's current value (a line touched by a newer edit has that edit's
//      version, so it is skipped; a page-side result at version w is never
//      overwritten by a worker batch older than w);
//   4. an exact value always replaces a provisional one, also an older one: a
//      reply read ahead of the queue can bring a guess before an exact value
//      still queued, so a guess does not count as the line's value under rule
//      3. A provisional value never replaces a line holding an exact value with
//      spans, of any version (an unchanged exact line is never re-sent, so a
//      guess over it would stick), and never a newer provisional one;
//   5. the engine never drops an unfinished repair: an edit above a pending
//      repair keeps the repair's position (mapped) and resumes it.
// The worker re-sends every line whose spans or end state changed and every
// line an edit touched, so a line skipped under rule 2 or 3 is always covered
// by a newer batch.

/** Protocol revision; bump on any incompatible change. */
export const PROTOCOL_VERSION = 1;

/**
 * Replace lines [from, oldTo) of the document, as left by the previous splice
 * in the same edit, with `lines` (no line terminators). An insertion has
 * oldTo === from; a deletion has lines.length === 0. Line count must stay >= 1.
 */
export interface LineSplice {
  readonly from: number;
  readonly oldTo: number;
  readonly lines: readonly string[];
}

/**
 * Optional viewport carried on open and edit, to save a separate message. An empty one (vpTo <= vpFrom) is a
 * document nobody looks at: no visible work, and background work only after every document that has a viewport.
 */
export interface ViewportHint {
  /** First visible line (0-based, inclusive). */
  readonly vpFrom?: number;
  /** End of the visible range (exclusive). */
  readonly vpTo?: number;
}

export interface OpenRequest extends ViewportHint {
  readonly t: "open";
  readonly docId: number;
  readonly version: number;
  readonly text: string;
  /** Send `states` tables so a page-side engine can adopt end states (state diffs). */
  readonly wantStates?: boolean;
  /** Guessed colours for this document (default true); a run-time switch, so no rebuild is needed to turn them off. */
  readonly guess?: boolean;
  /** Which grammar, for a host that serves several (hostDocumentEngines); the engine itself ignores it. */
  readonly target?: string;
}

export interface EditRequest extends ViewportHint {
  readonly t: "edit";
  readonly docId: number;
  /** Strictly greater than every earlier version of this document. */
  readonly version: number;
  readonly changes: readonly LineSplice[];
  /** The guess switch, when it changed since the last message (a view shown again folds it in rather than send `guess`). */
  readonly guess?: boolean;
}

export interface ViewportRequest {
  readonly t: "viewport";
  readonly docId: number;
  /** The page's current version (informational; the engine uses its own). */
  readonly version: number;
  readonly vpFrom: number;
  readonly vpTo: number;
  /** The guess switch, when it changed since the last message (a view shown again folds it in rather than send `guess`). */
  readonly guess?: boolean;
}

/** Ask for lines [fromLine, toLine) again, exact, whether or not they were sent. */
export interface PullRequest {
  readonly t: "pull";
  readonly docId: number;
  readonly version: number;
  readonly fromLine: number;
  readonly toLine: number;
}

export interface CloseRequest {
  readonly t: "close";
  readonly docId: number;
}

/** Turns guessed colours on or off for one open document. */
export interface GuessRequest {
  readonly t: "guess";
  readonly docId: number;
  readonly on: boolean;
}

export type EngineRequest = OpenRequest | EditRequest | ViewportRequest | PullRequest | CloseRequest | GuessRequest;

/** Why a batch was sent; urgent kinds are posted before any background batch. */
export type BatchKind = "visible" | "pull" | "background" | "provisional";

/**
 * Spans and end states for lines [firstLine, firstLine + lineCount), computed
 * at `version`. Contract C2: per line, pairs of [UTF-16 start in the line,
 * (UTF-16 length << 8) | roleId], non-default spans only; prefix has
 * lineCount + 1 entries and indexes `pairs` in 32-bit words, so line k's pairs
 * are pairs.subarray(prefix[k], prefix[k + 1]). With layout "wide" (a line of
 * 2^24 code units or more in the batch) every span is a triple
 * [start, length, roleId] instead.
 */
export interface SpanBatch {
  readonly t: "batch";
  readonly docId: number;
  readonly version: number;
  readonly kind: BatchKind;
  readonly firstLine: number;
  readonly lineCount: number;
  readonly pairs: Uint32Array;
  readonly prefix: Uint32Array;
  /** State id entering firstLine (0 is INITIAL); ids are the sender's, resolved through `states` tables. */
  readonly startState: number;
  /** State id at the end of each line (lineCount entries). */
  readonly endStates: Uint32Array;
  /** False only for provisional batches (guessed entering state). */
  readonly exact: boolean;
  /** Spans omitted (pairs empty, prefix all zero): end states only. */
  readonly statesOnly: boolean;
  readonly layout: "pairs" | "wide";
  /** Lines [0, exactTo) of the document are exact at `version`. */
  readonly exactTo: number;
  readonly lineTotal: number;
}

/**
 * One serialized end state. data is opaque: C3's serializeState(state) in the
 * sender, decoded with deserializeState(data) by the same grammar in the
 * receiving realm (TM: bottom-up public frames; the decoded state is === to
 * the receiver's own). Id 0 is INITIAL and is never sent. The sender may
 * reset its table and send an id again; the receiver overwrites.
 */
export interface StateEntry {
  readonly id: number;
  readonly data: unknown;
}

/** New state ids, always posted before the first batch that references them. */
export interface StatesReply {
  readonly t: "states";
  readonly entries: readonly StateEntry[];
  /** Set by a host that serves several grammars: the target of the engine that sent them. */
  readonly target?: string;
}

/**
 * Posted once per version, after every batch it covers: every line of the
 * document at `version` is exact, and its spans and end state have been posted.
 * A receiver whose current version is `version` and that applied every earlier
 * reply under the C5 rule holds the exact value with spans for every line. A
 * receiver that has edited past `version` ignores it.
 */
export interface SettledReply {
  readonly t: "settled";
  readonly docId: number;
  readonly version: number;
  readonly lineTotal: number;
}

export interface ErrorReply {
  readonly t: "error";
  readonly docId: number | null;
  readonly code: string;
  readonly message: string;
}

export interface ReadyReply {
  readonly t: "ready";
  readonly protocol: number;
  /** Grammar/provider identity, as reported by the grammar adapter. */
  readonly identity: string;
}

export type EngineReply = SpanBatch | StatesReply | SettledReply | ErrorReply | ReadyReply;

/** Where an engine posts replies: a worker scope, or a page-side store. */
export type ReplySink = (reply: EngineReply, transfer: Transferable[]) => void;
