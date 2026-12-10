// The page's store: one per document, the single implementation of the C5 rule
// (protocol.ts). Per line it holds spans, the sender's end-state id, the
// version of its last value that is not a guess, and a guess's own version.
// On top of the rule it tracks which lines are weak (no exact value with spans
// yet) and the trust prefix (end states exact at the current version), which
// is where the PageEngine may start.
import type { LineSplice, SpanBatch } from "./protocol.ts";
import { spliceArray } from "./document.ts";

const UNKNOWN = -1;
const NO_GUESS = -1;
/** Version of a paint seed (prerender, persisted cache): older than any batch, and dropped by any edit. */
export const SEED_VERSION = -1;

interface Splice { readonly version: number; readonly from: number; readonly oldTo: number; readonly n: number }

/** `a` with [from, oldTo) replaced by n entries of `fill`. */
function spliceFilled<T extends Uint8Array | Int32Array>(a: T, from: number, oldTo: number, n: number, fill: number): T {
  const out = new (a.constructor as new (length: number) => T)(a.length + n - (oldTo - from));
  out.set(a.subarray(0, from), 0);
  out.fill(fill, from, from + n);
  out.set(a.subarray(oldTo), from + n);
  return out;
}

export interface ApplyResult {
  /** Lines [from, to) in current coordinates whose value changed; from >= to when none. */
  from: number;
  to: number;
}

export class SpanStore {
  version = 0;
  pairs: (Uint32Array | null)[] = [];
  ends: number[] = [];
  vers: number[] = [];
  /** 1 until the line holds an exact value with spans (none yet, seed, stale mapping, provisional, states-only). */
  weak: Uint8Array = new Uint8Array(0);
  /** Version of the provisional value a line holds, or NO_GUESS. `vers` does not count it, so an older exact value still lands. */
  guess: Int32Array = new Int32Array(0);
  /** End states of lines [0, trustTo) are exact at `version`. */
  trustTo = 0;
  /** trustTo before the latest edit, mapped through it; the page engine's convergence bound. */
  preEditTrust = 0;
  settledVersion = -1;
  readonly stats = { applied: 0, dead: 0, older: 0, provisionalBlocked: 0 };
  private history: Splice[] = [];

  constructor(lineCount = 0, version = 0) { this.reset(lineCount, version); }

  get lineCount(): number { return this.pairs.length; }

  reset(lineCount: number, version: number): void {
    this.version = version;
    this.pairs = new Array<Uint32Array | null>(lineCount).fill(null);
    this.ends = new Array<number>(lineCount).fill(UNKNOWN);
    this.vers = new Array<number>(lineCount).fill(version);
    this.weak = new Uint8Array(lineCount).fill(1);
    this.guess = new Int32Array(lineCount).fill(NO_GUESS);
    this.trustTo = 0;
    this.preEditTrust = 0;
    this.settledVersion = -1;
    this.history = [];
  }

  /** Line i holds an exact value with spans. */
  isExact(i: number): boolean { return this.weak[i] === 0; }

  /**
   * The page's own edit, applied before it is sent. Splices are in coordinates left by the previous splice;
   * `stale[k]` optionally holds old spans mapped through the change for the k-th splice's new lines.
   */
  edit(version: number, splices: readonly LineSplice[], stale?: readonly (Uint32Array | null)[][]): void {
    this.version = version;
    let trust = this.trustTo, pre = this.trustTo;
    splices.forEach((s, si) => {
      const n = s.lines.length, delta = n - (s.oldTo - s.from);
      const keptEnd = s.oldTo > s.from ? this.ends[s.oldTo - 1]! : UNKNOWN;
      const fresh = stale?.[si];
      this.pairs = spliceArray(this.pairs, s.from, s.oldTo - s.from, Array.from({ length: n }, (_, k) => fresh?.[k] ?? null));
      const ends = new Array<number>(n).fill(UNKNOWN);
      // The last replaced line keeps the old last line's end: the convergence point below the splice.
      if (n > 0) ends[n - 1] = keptEnd;
      this.ends = spliceArray(this.ends, s.from, s.oldTo - s.from, ends);
      this.vers = spliceArray(this.vers, s.from, s.oldTo - s.from, new Array<number>(n).fill(version));
      this.weak = spliceFilled(this.weak, s.from, s.oldTo, n, 1);
      this.guess = spliceFilled(this.guess, s.from, s.oldTo, n, NO_GUESS);
      trust = Math.min(trust, s.from);
      pre = pre <= s.from ? pre : pre >= s.oldTo ? pre + delta : s.from;
      this.history.push({ version, from: s.from, oldTo: s.oldTo, n });
    });
    this.trustTo = trust;
    this.preEditTrust = pre;
  }

  /** Current index of a line of a batch at `version`, or -1 when a newer edit replaced it. */
  map(line: number, version: number): number {
    for (const h of this.history) {
      if (h.version <= version) continue;
      if (line < h.from) continue;
      if (line >= h.oldTo) line += h.n - (h.oldTo - h.from);
      else return -1;
    }
    return line;
  }

  /**
   * Applies a worker batch line by line under the C5 rule. `ordered`: the batch came through the worker's message
   * stream, so no older batch can follow it and history up to its version is dropped. Replies read from the
   * SharedArrayBuffer overtake messages still queued, so they pass false and keep the history those need.
   */
  applyBatch(b: SpanBatch, ordered = true): ApplyResult {
    if (ordered) {
      let drop = 0;
      while (drop < this.history.length && this.history[drop]!.version <= b.version) drop++;
      if (drop) this.history.splice(0, drop);
    }
    const res: ApplyResult = { from: Infinity, to: -1 };
    const wide = b.layout === "wide";
    for (let k = 0; k < b.lineCount; k++) {
      const idx = this.map(b.firstLine + k, b.version);
      if (idx < 0 || idx >= this.pairs.length) { this.stats.dead++; continue; }
      if (b.version < this.vers[idx]!) { this.stats.older++; continue; }
      if (!b.exact && this.weak[idx] === 0) { this.stats.provisionalBlocked++; continue; }
      if (!b.exact && b.version < this.guess[idx]!) { this.stats.older++; continue; }
      const a = b.prefix[k]!, z = b.prefix[k + 1]!;
      // Older exact states under a newer guess leave the guess's spans in place.
      const keepGuess = b.exact && b.statesOnly && this.guess[idx]! > b.version;
      // States-only lines (above the viewport) lose their spans until the pairs batch comes.
      if (!keepGuess) this.pairs[idx] = b.statesOnly ? null : wide ? fromWide(b.pairs.subarray(a, z)) : b.pairs.subarray(a, z);
      if (b.exact) {
        this.ends[idx] = b.endStates[k]!;
        this.vers[idx] = b.version;
        if (!keepGuess) this.guess[idx] = NO_GUESS;
      } else {
        this.guess[idx] = b.version;
      }
      this.weak[idx] = b.exact && !b.statesOnly ? 0 : 1;
      this.stats.applied++;
      if (idx < res.from) res.from = idx;
      if (idx + 1 > res.to) res.to = idx + 1;
    }
    if (b.exact && b.version === this.version && b.firstLine <= this.trustTo) {
      this.trustTo = Math.max(this.trustTo, Math.min(b.firstLine + b.lineCount, this.pairs.length));
    }
    return res;
  }

  /** Lines still waiting for an exact value with spans. */
  weakLines(): number {
    let n = 0;
    for (let i = 0; i < this.weak.length; i++) n += this.weak[i]!;
    return n;
  }

  /** C5 `settled` at the current version: every line is exact (see SettledReply). */
  settle(version: number): void {
    if (version !== this.version) return;
    this.settledVersion = version;
    this.trustTo = this.pairs.length;
  }

  /** A page-side exact result at the current version. */
  setLine(line: number, pairs: Uint32Array, end: number): void {
    this.pairs[line] = pairs;
    this.ends[line] = end;
    this.vers[line] = this.version;
    this.weak[line] = 0;
    this.guess[line] = NO_GUESS;
  }

  /** End state id entering `line`, if exact at the current version. */
  enteringState(line: number): number | null {
    if (line === 0) return 0;
    if (line - 1 >= this.trustTo) return null;
    const id = this.ends[line - 1]!;
    return id === UNKNOWN ? null : id;
  }

  /** Paints known-exact colours from a seed into lines that hold nothing yet; returns the lines seeded. */
  seed(lines: readonly Uint32Array[]): number {
    if (lines.length !== this.pairs.length) return 0;
    let n = 0;
    for (let i = 0; i < lines.length; i++) {
      if (this.pairs[i] !== null || this.weak[i] === 0 || this.vers[i] !== this.version) continue;
      this.pairs[i] = lines[i]!;
      this.vers[i] = SEED_VERSION;
      n++;
    }
    return n;
  }

  /** A guess painted over a seed leaves the seed's version in `vers`, so the guess is checked too. */
  isSeed(i: number): boolean { return this.vers[i] === SEED_VERSION && this.guess[i] === NO_GUESS; }

  /** Removes every seed (identity mismatch); returns the lines dropped. */
  dropSeeds(): number {
    let n = 0;
    for (let i = 0; i < this.pairs.length; i++) if (this.isSeed(i)) { this.pairs[i] = null; this.vers[i] = this.version; n++; }
    return n;
  }
}

/** Wide layout triples [start, length, role] to C2 pairs, splitting spans longer than 2^24 - 1. */
export function fromWide(t: Uint32Array): Uint32Array {
  const out: number[] = [];
  for (let i = 0; i < t.length; i += 3) {
    let start = t[i]!, len = t[i + 1]!;
    const role = t[i + 2]!;
    while (len > 0) {
      const part = Math.min(len, 0xffffff);
      out.push(start, ((part << 8) | role) >>> 0);
      start += part; len -= part;
    }
  }
  return Uint32Array.from(out);
}
