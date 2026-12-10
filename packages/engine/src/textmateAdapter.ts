// EngineGrammar over TM's packages/textmate grammar. TM provides the C3
// extensions natively: serializeState/deserializeState (decoded states are ===
// to the receiving realm's own; both compile the rule graph on demand) and
// tokenizeLineSliced. INITIAL maps to 0.
//
// TM's `core` entry has no recorded/edited tokenize and no fast-forward. The
// adapter looks those methods up on every call, so a grammar object that gains
// them later (LOAD loads TM's full interpreter after first paint) is used fully
// from then on; until then lines are tokenized plainly and nothing fast-forwards.
// Call DocumentEngine.grammarChanged() after such an upgrade.
//
// Fallback for a grammar without a native codec: pass `codec`, and `intern`
// for an engine that adopts foreign states, so every returned state is
// canonicalized by its serialized form, memoized per object.
import type { EngineGrammar, FastForwardInfo, IntraLineEdit, LineJob, PackedLine, RecordedLine, State } from "./grammar.ts";

export interface TmGrammarLike {
  tokenizeLinePacked(line: string, state: never): PackedLine;
  tokenizeLineStateOnly(line: string, state: never): State;
  stateId(state: never): number;
  readonly roleClassifierVersion: string;
  /** Full entry only (or after an upgrade). */
  tokenizeLineRecorded?(line: string, state: never): RecordedLine;
  retokenizeLineEdited?(record: never, newLine: string, edit: IntraLineEdit): RecordedLine;
  fastForwardTriggers?(state: never): FastForwardInfo | null;
  tokenizeLineSliced?(line: string, state: never): LineJob;
  serializeState?(state: never): unknown;
  deserializeState?(data: unknown): State;
}

export interface StateCodec {
  serialize(state: State): unknown;
  deserialize(data: unknown): State;
}

export interface AdaptOptions {
  readonly identity?: string;
  /** Only for a grammar without serializeState/deserializeState. */
  readonly codec?: StateCodec;
  /** With `codec`: canonicalize every returned state by its serialized form. */
  readonly intern?: boolean;
}

/** Typed-array fields of TM's iteration record (LineRecordImpl.toks and its Iters). */
const ITER_ARRAYS = ["linePos", "anchor", "first", "tok", "lastEnd", "read", "base", "back", "posOff", "pos"] as const;

/**
 * Measured size of one TM iteration record: its typed arrays' byte lengths plus 8 bytes per state reference.
 * TM exposes no size, so this reads the record's shape; a shape it doesn't know measures near zero and the
 * engine's per-unit floor (TUNING.recordBytesPerUnit) applies instead.
 */
export function tmRecordBytes(record: unknown): number {
  const r = record as { toks?: ArrayBufferView; iters?: Record<string, unknown> | null } | null;
  if (r === null || typeof r !== "object") return 0;
  let b = 64 + (r.toks?.byteLength ?? 0);
  const it = r.iters;
  if (it) {
    for (const k of ITER_ARRAYS) b += (it[k] as ArrayBufferView | undefined)?.byteLength ?? 0;
    b += ((it["stack"] as unknown[] | undefined)?.length ?? 0) * 8;
  }
  return b;
}

export function adaptTextmateGrammar(g: TmGrammarLike, INITIAL: State, opts: AdaptOptions = {}): EngineGrammar {
  type Any = never;
  const native = typeof g.serializeState === "function" && typeof g.deserializeState === "function";
  const codec: StateCodec | undefined = native
    ? { serialize: s => g.serializeState!(s as Any), deserialize: d => g.deserializeState!(d) }
    : opts.codec;
  let canon: (s: State) => State = s => s;
  if (!native && opts.intern && codec) {
    const byKey = new Map<string, State>();
    const memo = new WeakMap<object, State>();
    canon = s => {
      if (s === INITIAL) return s;
      let c = memo.get(s);
      if (c !== undefined) return c;
      const key = JSON.stringify(codec.serialize(s));
      c = byKey.get(key);
      if (c === undefined) { c = s; byKey.set(key, s); }
      memo.set(s, c);
      return c;
    };
  }
  const packed = <T extends PackedLine>(r: T): T => {
    const e = canon(r.endState);
    return e === r.endState ? r : { ...r, endState: e };
  };
  const sliced = g.tokenizeLineSliced;
  return {
    INITIAL,
    identity: opts.identity ?? `luwu-textmate/${g.roleClassifierVersion}`,
    tokenizeLinePacked: (line, state) => packed(g.tokenizeLinePacked(line, state as Any)),
    tokenizeLineStateOnly: (line, state) => canon(g.tokenizeLineStateOnly(line, state as Any)),
    tokenizeLineRecorded: (line, state) => g.tokenizeLineRecorded
      ? packed(g.tokenizeLineRecorded(line, state as Any))
      : { ...packed(g.tokenizeLinePacked(line, state as Any)), record: undefined },
    retokenizeLineEdited: (record, newLine, edit) => {
      if (!g.retokenizeLineEdited) throw new Error("ENG_NO_INTRA_LINE");
      return packed(g.retokenizeLineEdited(record as Any, newLine, edit));
    },
    fastForwardTriggers: state => (g.fastForwardTriggers ? g.fastForwardTriggers(state as Any) : null),
    stateId: state => (state === INITIAL ? 0 : g.stateId(state as Any)),
    serializeState: codec ? s => codec.serialize(s) : undefined,
    deserializeState: codec ? d => canon(codec.deserialize(d)) : undefined,
    tokenizeLineSliced: sliced
      ? (line, state) => {
        const job = sliced.call(g, line, state as Any);
        return { step: d => job.step(d), result: () => packed(job.result()), cancel: () => job.cancel?.() };
      }
      : undefined,
    recordBytes: tmRecordBytes,
  };
}
