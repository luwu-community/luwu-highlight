// One document's exact line-state index.
//
// A line record is a pure function value: (text, entering state) -> (exit
// state, spans). Exactness comes from the chain invariant, not from history:
// a line k not in `breaks` with rec[k] and rec[k - 1] defined has
// rec[k].enter === rec[k - 1].exit (states are hash-consed), and every run of
// undefined records starts at a break. So lines [0, min(breaks)) are exact,
// and a repair is just "process the smallest break until a record's entering
// state matches". An edit adds a break; existing breaks are only remapped, so
// an unfinished repair below an edit is never dropped (RA2 new hazard 1).
import type { EngineGrammar, IntraLineEdit, LineJob, State } from "./grammar.ts";
import { TUNING, type Features, type Tuning } from "./features.ts";
import { LineCache } from "./lineCache.ts";
import { samePairs, uniformPairs, WIDE_LINE_LENGTH } from "./pack.ts";
import type { LineSplice } from "./protocol.ts";

export interface LineRecord {
  readonly text: string;
  readonly enter: State;
  readonly exit: State;
  /** null: states only. */
  readonly pairs: Uint32Array | null;
  /** Iteration record for intra-line retokenization (long lines only). */
  readonly tm: unknown;
}

export const SPANS_UNSENT = 1;
export const STATE_UNSENT = 2;
/** The page holds spans for this line, so any recomputation must produce spans. */
export const PAGE_HAS = 4;

export interface WorkStats {
  tokenized: number;
  statesOnly: number;
  adopted: number;
  fastForwarded: number;
  cacheHits: number;
  intraLine: number;
  slicedSteps: number;
  verified: number;
  /** Lines whose iteration records the byte budget evicted. */
  recordsEvicted: number;
  /** Lines the gate refused (each refusal stops a repair until the host wakes the engine). */
  gateRefusals: number;
}

interface FastForward {
  readonly re: RegExp;
  readonly role: number;
}

const now = () => performance.now();
const PROBES = [0x61, 0x20, 0x78, 0x30, 0x5f, 0x7a];

/** Shared by every document of one engine: grammar, features, line cache, fast-forward tables, record budget, counters. */
export class EngineContext {
  readonly cache: LineCache | null;
  readonly stats: WorkStats = { tokenized: 0, statesOnly: 0, adopted: 0, fastForwarded: 0, cacheHits: 0, intraLine: 0, slicedSteps: 0, verified: 0, recordsEvicted: 0, gateRefusals: 0 };
  private readonly ff = new Map<number, FastForward | null>();
  /** Every open document, for the engine-wide record budget. */
  readonly models = new Set<DocumentModel>();
  /** Edit sequence: a larger number means more recently edited (least-recently-edited eviction). */
  editSeq = 0;
  private readonly recordSizes = new WeakMap<object, number>();
  /**
   * Line gate (LOAD's long-line routing): a line the gate refuses is not tokenized; the repair stops before it,
   * exactly as at a deadline, and resumes when the host wakes the engine. Null: every line passes.
   */
  gate: ((text: string) => boolean) | null = null;
  /** Set when the gate refused a line during the current request or slice. */
  gateBlocked = false;

  readonly tuning: Tuning;

  constructor(readonly grammar: EngineGrammar, readonly features: Features, tuning?: Partial<Tuning>) {
    this.tuning = tuning ? Object.freeze({ ...TUNING, ...tuning }) : TUNING;
    this.cache = features.lineCache ? new LineCache(this.tuning.cacheMaxEntries, this.tuning.cacheMaxLineLength) : null;
  }

  /** The grammar gained C3 methods (LOAD loads TM's full interpreter after first paint): forget derived per-state facts. */
  grammarChanged(): void { this.ff.clear(); }

  /** True when the gate lets line text through; records a refusal otherwise. */
  passes(text: string): boolean {
    if (this.gate === null || this.gate(text)) return true;
    this.gateBlocked = true;
    this.stats.gateRefusals++;
    return false;
  }

  /** Bytes of one iteration record: the grammar's measured size when it reports one, never below units x recordBytesPerUnit. */
  recordSize(tm: object, units: number): number {
    let b = this.recordSizes.get(tm);
    if (b === undefined) {
      b = Math.max(this.grammar.recordBytes?.(tm) ?? 0, units * this.tuning.recordBytesPerUnit);
      this.recordSizes.set(tm, b);
    }
    return b;
  }

  /** Bytes held by every live iteration record of this engine. */
  liveRecordBytes(): number {
    let total = 0;
    for (const m of this.models) for (const i of m.editing) total += m.recordBytes(i, true);
    return total;
  }

  /**
   * Keeps live records within tuning.recordBudgetBytes: least-recently-edited lines lose their records first;
   * the most recently edited line loses its superseded record before its current one.
   */
  trimRecords(): void {
    const budget = this.tuning.recordBudgetBytes;
    let total = 0;
    const live: { m: DocumentModel; line: number; seq: number }[] = [];
    for (const m of this.models) {
      for (let k = 0; k < m.editing.length; k++) {
        const b = m.recordBytes(m.editing[k]!, true);
        if (b > 0) { total += b; live.push({ m, line: m.editing[k]!, seq: m.editingSeq[k]! }); }
      }
    }
    if (total <= budget) return;
    live.sort((a, b) => a.seq - b.seq);
    for (let k = 0; k < live.length && total > budget; k++) {
      const { m, line } = live[k]!;
      if (k === live.length - 1) {
        total -= m.dropRecord(line, "prev");
        if (total <= budget) break;
      }
      total -= m.dropRecord(line, "all");
      m.forgetEditing(line);
      this.stats.recordsEvicted++;
    }
  }

  /** Trigger regexp and the single token's role, or null; fails closed when the probe disagrees with the contract. */
  fastForward(state: State, sid: number): FastForward | null {
    let info = this.ff.get(sid);
    if (info !== undefined) return info;
    info = null;
    const t = this.grammar.fastForwardTriggers(state);
    if (t !== null) {
      const probe = PROBES.find(c => !t.triggers.has(c));
      if (probe !== undefined) {
        const r = this.grammar.tokenizeLinePacked(String.fromCharCode(probe), state);
        let role = -1;
        if (r.endState === state) {
          if (r.pairs.length === 0) role = 0;
          else if (r.pairs.length === 2 && r.pairs[0] === 0 && r.pairs[1]! >>> 8 === 1) role = r.pairs[1]! & 0xff;
        }
        if (t.role !== undefined && t.role !== role) role = -1;
        if (role >= 0) {
          let cls = "";
          for (const c of t.triggers) cls += `\\u${c.toString(16).padStart(4, "0")}`;
          info = { re: cls === "" ? /(?!)/ : new RegExp(`[${cls}]`), role };
        }
      }
    }
    this.ff.set(sid, info);
    return info;
  }
}

interface PendingJob {
  line: number;
  readonly enter: State;
  readonly text: string;
  readonly job: LineJob;
}

/** Smallest edit turning a into b, by common prefix and suffix. */
export function diffEdit(a: string, b: string): IntraLineEdit {
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  return { start: p, oldEnd: a.length - s, newEnd: b.length - s };
}

/** Splice without spreading big inserts into call arguments, which overflow the stack past ~100k items. */
export function spliceArray<T>(arr: T[], from: number, del: number, items: readonly T[]): T[] {
  if (items.length < 8192) { arr.splice(from, del, ...items); return arr; }
  return arr.slice(0, from).concat(items as T[], arr.slice(from + del));
}

export function splitLines(text: string): string[] {
  return text.split(/\r?\n/);
}

export class DocumentModel {
  text: string[];
  rec: (LineRecord | undefined)[];
  prev: (LineRecord | undefined)[];
  flags: Uint8Array;
  /** Sorted, unique line indices where the chain is unverified. */
  breaks: number[] = [0];
  vpFrom = 0;
  vpTo = 0;
  job: PendingJob | null = null;
  /** Lowest line whose flags may need sending. */
  low = 0;
  /** Lines recently edited, newest first; only these keep iteration records, within the engine's byte budget. */
  editing: number[] = [];
  /** EngineContext.editSeq of each `editing` entry's latest edit. */
  editingSeq: number[] = [];
  private fillCursor = 0;
  /** Set for the duration of one work() call: a pending urgent request (the SharedArrayBuffer call) ends it early. */
  private interrupt: (() => boolean) | undefined;

  constructor(readonly ctx: EngineContext, text: string, public version: number) {
    this.text = splitLines(text);
    const n = this.text.length;
    this.rec = new Array(n).fill(undefined);
    this.prev = new Array(n).fill(undefined);
    this.flags = new Uint8Array(n).fill(SPANS_UNSENT | STATE_UNSENT);
    ctx.models.add(this);
  }

  /** Detaches the document from the engine-wide record budget. */
  dispose(): void { this.ctx.models.delete(this); }

  get lineCount(): number { return this.text.length; }
  exactTo(): number { return this.breaks.length > 0 ? this.breaks[0]! : this.text.length; }
  settled(): boolean { return this.breaks.length === 0; }

  addBreak(x: number): void {
    if (x >= this.text.length) return;
    const b = this.breaks;
    let lo = 0, hi = b.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (b[mid]! < x) lo = mid + 1; else hi = mid; }
    if (b[lo] !== x) b.splice(lo, 0, x);
  }

  private needPairs(i: number): boolean {
    return !(this.ctx.features.statesOnly && i < this.vpFrom - this.ctx.tuning.statesOnlyMargin) || (this.flags[i]! & PAGE_HAS) !== 0;
  }

  /** Replaces lines [from, oldTo) with `lines`; positions refer to the document as left by earlier splices. */
  applySplice(sp: LineSplice, version: number): void {
    const n0 = this.text.length;
    const { from, oldTo } = sp;
    if (!(from >= 0 && from <= oldTo && oldTo <= n0)) throw new Error(`ENG_BAD_SPLICE ${from}-${oldTo} of ${n0}`);
    const lines = sp.lines;
    const n = lines.length, oldCount = oldTo - from, delta = n - oldCount;
    if (n0 + delta < 1) throw new Error("ENG_EMPTY_DOCUMENT");
    const newPrev: (LineRecord | undefined)[] = new Array(n);
    for (let k = 0; k < n; k++) newPrev[k] = k < oldCount ? (this.rec[from + k] ?? this.prev[from + k]) : undefined;
    this.text = spliceArray(this.text, from, oldCount, lines);
    this.rec = spliceArray(this.rec, from, oldCount, new Array<LineRecord | undefined>(n).fill(undefined));
    this.prev = spliceArray(this.prev, from, oldCount, newPrev);
    const flags = new Uint8Array(n0 + delta);
    flags.set(this.flags.subarray(0, from), 0);
    flags.fill(SPANS_UNSENT | STATE_UNSENT, from, from + n);
    flags.set(this.flags.subarray(oldTo), from + n);
    this.flags = flags;
    const mapped: number[] = [];
    for (const b of this.breaks) {
      const m = b < from ? b : b < oldTo ? from : b + delta;
      if (m < flags.length && mapped[mapped.length - 1] !== m) mapped.push(m);
    }
    this.breaks = mapped.sort((a, b) => a - b).filter((x, k, a) => k === 0 || a[k - 1] !== x);
    this.addBreak(from);
    const job = this.job;
    if (job) { if (job.line >= oldTo) job.line += delta; else if (job.line >= from) { job.job.cancel?.(); this.job = null; } }
    const seq = ++this.ctx.editSeq;
    const editing: number[] = [from], editingSeq: number[] = [seq];
    if (n > 1) { editing.push(from + n - 1); editingSeq.push(seq); }
    for (let k = 0; k < this.editing.length; k++) {
      const e = this.editing[k]!;
      const m = e < from ? e : e >= oldTo ? e + delta : -1;
      if (m >= 0 && !editing.includes(m)) { editing.push(m); editingSeq.push(this.editingSeq[k]!); }
    }
    const cap = this.ctx.tuning.maxEditingLines;
    for (let k = cap; k < editing.length; k++) this.dropRecord(editing[k]!, "all");
    this.editing = editing.slice(0, cap);
    this.editingSeq = editingSeq.slice(0, cap);
    if (this.fillCursor > from) this.fillCursor = from;
    if (this.low > from) this.low = from;
    this.version = version;
  }

  /**
   * Repairs from the smallest break until no break is below `target`, the
   * deadline passes or `interrupt` returns true (checked between lines and
   * inside sliced huge lines), maxLines lines were computed, or the gate
   * refuses a line. Returns the number of lines computed.
   */
  work(target: number, deadline = Infinity, maxLines = Infinity, interrupt?: () => boolean): number {
    this.interrupt = interrupt;
    try { return this.repair(target, deadline, maxLines, interrupt); } finally { this.interrupt = undefined; }
  }

  private repair(target: number, deadline: number, maxLines: number, interrupt: (() => boolean) | undefined): number {
    const n = this.text.length;
    if (target > n) target = n;
    const timed = deadline !== Infinity;
    const G = this.ctx.grammar, st = this.ctx.stats;
    let count = 0;
    while (this.breaks.length > 0 && this.breaks[0]! < target) {
      const b = this.breaks.shift()!;
      let s: State;
      if (b === 0) s = G.INITIAL;
      else {
        const above = this.rec[b - 1];
        if (above === undefined) throw new Error(`ENG_INVARIANT no record above break ${b}`);
        s = above.exit;
      }
      let i = b;
      while (i < n) {
        const r = this.rec[i];
        if (r !== undefined && r.enter === s) { st.verified++; break; }
        if (i >= target || count >= maxLines || (count > 0 && ((timed && now() > deadline) || (interrupt !== undefined && interrupt())))) { this.addBreak(i); return count; }
        const nr = this.computeLine(i, s, deadline);
        if (nr === null) { this.addBreak(i); return count; }
        this.install(i, nr);
        s = nr.exit;
        i++;
        count++;
        if (this.breaks.length > 0 && this.breaks[0] === i) this.breaks.shift();
      }
    }
    return count;
  }

  private computeLine(i: number, s: State, deadline: number): LineRecord | null {
    const ctx = this.ctx, F = ctx.features, G = ctx.grammar, st = ctx.stats;
    const t = this.text[i]!;
    const needPairs = this.needPairs(i);
    const p = this.prev[i];
    if (F.readopt && p !== undefined && p.enter === s && p.text === t && (p.pairs !== null || !needPairs)) { st.adopted++; return p; }
    const sid = G.stateId(s);
    if (F.fastForward && t.length < WIDE_LINE_LENGTH) {
      const ff = ctx.fastForward(s, sid);
      if (ff !== null && !ff.re.test(t)) {
        st.fastForwarded++;
        return { text: t, enter: s, exit: s, pairs: needPairs ? uniformPairs(ff.role, t.length) : null, tm: undefined };
      }
    }
    const cache = ctx.cache;
    if (cache !== null && t.length <= cache.maxLineLength) {
      const hit = cache.get(sid, t);
      if (hit !== undefined && (hit.pairs !== null || !needPairs)) { st.cacheHits++; return hit; }
    }
    // Below here the tokenizer runs: a line the gate refuses waits (null stops the repair before it).
    if (!ctx.passes(t)) return null;
    let rec: LineRecord;
    if (F.intraLine && t.length >= ctx.tuning.recordMinLength && t.length <= ctx.tuning.recordMaxLength && this.editing.includes(i)) {
      const base = p !== undefined && p.tm !== undefined && p.enter === s ? p : undefined;
      if (base !== undefined) {
        const r = G.retokenizeLineEdited(base.tm, t, diffEdit(base.text, t));
        st.intraLine++;
        rec = { text: t, enter: s, exit: r.endState, pairs: r.pairs, tm: r.record };
      } else {
        // A sliced result carries no record, so a line under edit pays one recorded tokenize instead.
        const r = G.tokenizeLineRecorded(t, s);
        st.tokenized++;
        rec = { text: t, enter: s, exit: r.endState, pairs: r.pairs, tm: r.record };
      }
    } else {
      const sliced = t.length >= ctx.tuning.sliceMinLength ? this.sliced(i, s, t, deadline) : undefined;
      if (sliced === null) return null;
      if (sliced !== undefined) rec = sliced;
      else if (needPairs) {
        const r = G.tokenizeLinePacked(t, s);
        st.tokenized++;
        rec = { text: t, enter: s, exit: r.endState, pairs: r.pairs, tm: undefined };
      } else {
        st.statesOnly++;
        rec = { text: t, enter: s, exit: G.tokenizeLineStateOnly(t, s), pairs: null, tm: undefined };
      }
    }
    if (cache !== null) cache.set(sid, rec);
    return rec;
  }

  /** Bytes of line i's iteration records (current and, with `withPrev`, superseded). */
  recordBytes(i: number, withPrev: boolean): number {
    const r = this.rec[i], p = this.prev[i];
    let b = 0;
    if (r !== undefined && r.tm !== undefined) b += this.ctx.recordSize(r.tm as object, r.text.length);
    if (withPrev && p !== undefined && p.tm !== undefined && p.tm !== r?.tm) b += this.ctx.recordSize(p.tm as object, p.text.length);
    return b;
  }

  /** Removes line i from the lines under edit, so it is not recorded again until edited. */
  forgetEditing(i: number): void {
    const k = this.editing.indexOf(i);
    if (k >= 0) { this.editing.splice(k, 1); this.editingSeq.splice(k, 1); }
  }

  /** undefined: slicing not applicable; null: the line's job is still running. */
  private sliced(i: number, s: State, t: string, deadline: number): LineRecord | null | undefined {
    const G = this.ctx.grammar;
    if (!this.ctx.features.lineSlicing || deadline === Infinity || G.tokenizeLineSliced === undefined || t.length < this.ctx.tuning.sliceMinLength) {
      if (this.job !== null && this.job.line === i) { this.job.job.cancel?.(); this.job = null; }
      return undefined;
    }
    let job = this.job;
    if (job === null || job.line !== i || job.enter !== s || job.text !== t) {
      job?.job.cancel?.();
      job = this.job = { line: i, enter: s, text: t, job: G.tokenizeLineSliced(t, s) };
    }
    this.ctx.stats.slicedSteps++;
    // With an interrupt, step in short pieces so a pending urgent request ends the slice within about 0.5 ms.
    const interrupt = this.interrupt;
    for (;;) {
      if (job.job.step(interrupt === undefined ? deadline : Math.min(deadline, now() + 0.5))) break;
      if (now() >= deadline || (interrupt !== undefined && interrupt())) return null;
    }
    this.job = null;
    const r = job.job.result() as { pairs: Uint32Array; endState: State; record?: unknown };
    this.ctx.stats.tokenized++;
    return { text: t, enter: s, exit: r.endState, pairs: r.pairs, tm: r.record };
  }

  /** Drops line i's iteration records (same function values without tm); returns the bytes released. */
  dropRecord(i: number, which: "prev" | "all"): number {
    const r = this.rec[i], p = this.prev[i];
    const before = this.recordBytes(i, true);
    if (which === "all" && r !== undefined && r.tm !== undefined) this.rec[i] = { text: r.text, enter: r.enter, exit: r.exit, pairs: r.pairs, tm: undefined };
    if (p !== undefined && p.tm !== undefined) this.prev[i] = { text: p.text, enter: p.enter, exit: p.exit, pairs: p.pairs, tm: undefined };
    return before - this.recordBytes(i, true);
  }

  install(i: number, rec: LineRecord): void {
    const old = this.rec[i];
    if (old === rec) return;
    this.rec[i] = rec;
    if (old !== undefined && this.ctx.features.readopt) this.prev[i] = old;
    let f = this.flags[i]!;
    if (rec.pairs !== null && (old === undefined || !samePairs(old.pairs, rec.pairs))) f |= SPANS_UNSENT;
    if (old === undefined || old.exit !== rec.exit || old.enter !== rec.enter) f |= STATE_UNSENT;
    this.flags[i] = f;
    if (i < this.low) this.low = i;
    if (rec.tm !== undefined) this.ctx.trimRecords();
  }

  /** Computes spans for exact states-only lines in [from, to); the exit state must not change. */
  ensurePairs(from: number, to: number): void {
    const end = Math.min(to, this.exactTo());
    const G = this.ctx.grammar;
    for (let i = Math.max(0, from); i < end; i++) {
      const r = this.rec[i]!;
      if (r.pairs !== null) continue;
      const long = this.ctx.features.intraLine && r.text.length >= this.ctx.tuning.recordMinLength && r.text.length <= this.ctx.tuning.recordMaxLength && this.editing.includes(i);
      const res: { pairs: Uint32Array; endState: State; record?: unknown } = long ? G.tokenizeLineRecorded(r.text, r.enter) : G.tokenizeLinePacked(r.text, r.enter);
      this.ctx.stats.tokenized++;
      if (res.endState !== r.exit) throw new Error(`ENG_PAIRS_STATE_MISMATCH line ${i}`);
      const rec: LineRecord = { text: r.text, enter: r.enter, exit: r.exit, pairs: res.pairs, tm: res.record };
      this.rec[i] = rec;
      this.flags[i] = this.flags[i]! | SPANS_UNSENT;
      if (i < this.low) this.low = i;
      if (this.ctx.cache) this.ctx.cache.set(G.stateId(r.enter), rec);
      if (rec.tm !== undefined) this.ctx.trimRecords();
    }
  }

  /** After settle: spans for states-only lines, resumable. True when nothing is left. */
  fillPairs(over: () => boolean): boolean {
    const n = this.text.length;
    if (!this.settled()) return false;
    while (this.fillCursor < n) {
      const i = this.fillCursor;
      if (this.rec[i]!.pairs === null) this.ensurePairs(i, i + 1);
      this.fillCursor++;
      if ((this.fillCursor & 15) === 0 && over()) return this.fillCursor >= n;
    }
    return true;
  }

  /** Every line holds spans (states-only lines have been filled). */
  filled(): boolean { return this.fillCursor >= this.text.length; }
}
