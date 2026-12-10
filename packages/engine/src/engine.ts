// DocumentEngine: documents, visible-first replies, background catch-up and
// streaming, state tables, provisional paint, warm-up. It runs in the worker;
// the page colours edited lines with the PageEngine (page.ts) from the state
// tables this engine posts, and never runs a DocumentEngine of its own.
import { DocumentModel, EngineContext, PAGE_HAS, SPANS_UNSENT, STATE_UNSENT } from "./document.ts";
import { resolveFeatures, type Features, type Tuning } from "./features.ts";
import type { EngineGrammar, State } from "./grammar.ts";
import { WIDE_LINE_LENGTH, widen } from "./pack.ts";
import { guessStart } from "./provisional.ts";
import type { BatchKind, EngineRequest, LineSplice, ReplySink, SpanBatch, StateEntry, StatesReply } from "./protocol.ts";
import type { PostTask } from "./schedule.ts";
import { warmText } from "./warmText.ts";

// Tested at the use sites so any bundler folds them after define substitution and drops the guarded code.
declare const __LUWU_HL_ENGINE_PROVISIONAL__: boolean | undefined;
declare const __LUWU_HL_ENGINE_WARMUP__: boolean | undefined;
declare const __LUWU_HL_ENGINE_STATE_DIFFS__: boolean | undefined;

export interface EngineOptions {
  readonly sink: ReplySink;
  readonly features?: Partial<Features>;
  /** Background slices are posted here; null leaves scheduling to the host (runSlice). */
  readonly postTask?: PostTask | null;
  /** Most lines one visible request may tokenize (default unbounded; the time budget applies). */
  readonly syncLineBudget?: number;
  /** Deadline for the visible part of a request, ms. */
  readonly visibleBudgetMs?: number;
  readonly sliceMs?: number;
  /** Tuning overrides (tests lower the long-line thresholds to exercise those paths on short lines). */
  readonly tuning?: Partial<Tuning>;
  /**
   * Line gate: a line it refuses is not tokenized yet. The repair stops before it as at a deadline, runSlice
   * reports no work, and the host calls wake() (its own) once the gate would pass. LOAD routes long lines with it.
   */
  readonly lineGate?: (text: string) => boolean;
}

interface Doc {
  readonly id: number;
  readonly model: DocumentModel;
  wantStates: boolean;
  guess: boolean;
  settledVersion: number;
}

interface Warm {
  readonly lines: string[];
  i: number;
  state: State;
}

const now = () => performance.now();
const STREAM_GAP = 8;
/** Grammars already warmed: the gain is JIT and provider state, so once per grammar is enough. */
const warmed = new WeakSet<object>();

export class DocumentEngine {
  readonly ctx: EngineContext;
  readonly features: Features;
  private readonly docs = new Map<number, Doc>();
  private order: number[] = [];
  private readonly sink: ReplySink;
  private readonly postTask: PostTask | null;
  private readonly syncLineBudget: number;
  private readonly visibleBudgetMs: number;
  private readonly sliceMs: number;
  private scheduled = false;
  /** State ids whose serialized form the peer already has. */
  private readonly sentStates = new Set<number>([0]);
  private readonly stateById = new Map<number, State>();
  private rootState: State | null = null;
  /** Stop test of the current runSlice: its deadline or the host's interrupt. */
  private over: () => boolean = () => false;
  private firstReply = false;
  private warm: Warm | null | "done" = null;
  readonly counters = { batches: 0, provisional: 0, warmLines: 0 };

  constructor(readonly grammar: EngineGrammar, opts: EngineOptions) {
    this.features = resolveFeatures(opts.features);
    this.ctx = new EngineContext(grammar, this.features, opts.tuning);
    const T = this.ctx.tuning;
    this.sink = opts.sink;
    this.postTask = opts.postTask ?? null;
    this.ctx.gate = opts.lineGate ?? null;
    this.syncLineBudget = opts.syncLineBudget ?? Infinity;
    this.visibleBudgetMs = opts.visibleBudgetMs ?? 50;
    this.sliceMs = opts.sliceMs ?? T.sliceMs;
    if (!this.features.warmup || warmed.has(grammar)) this.warm = "done";
  }

  handle(req: EngineRequest): void {
    try {
      switch (req.t) {
        case "open": this.open(req.docId, req.version, req.text, req.vpFrom, req.vpTo, req.wantStates, req.guess); break;
        case "edit": this.edit(req.docId, req.version, req.changes, req.vpFrom, req.vpTo, req.guess); break;
        case "viewport": this.viewport(req.docId, req.vpFrom, req.vpTo, req.guess); break;
        case "pull": this.pull(req.docId, req.fromLine, req.toLine); break;
        case "close": this.close(req.docId); break;
        case "guess": this.need(req.docId).guess = req.on; break;
      }
    } catch (e) {
      const err = e as Error;
      this.sink({ t: "error", docId: "docId" in req ? req.docId : null, code: err.message.split(" ")[0] ?? "ENG_ERROR", message: err.message }, []);
    }
  }

  doc(docId: number): DocumentModel | undefined { return this.docs.get(docId)?.model; }

  open(docId: number, version: number, text: string, vpFrom = 0, vpTo = 64, wantStates = false, guess = true): void {
    this.docs.get(docId)?.model.dispose();
    const model = new DocumentModel(this.ctx, text, version);
    const doc: Doc = { id: docId, model, wantStates, guess, settledVersion: -1 };
    this.docs.set(docId, doc);
    this.setViewport(model, vpFrom, vpTo);
    this.rank(docId, model);
    this.visible(doc);
    this.schedule();
  }

  edit(docId: number, version: number, changes: readonly LineSplice[], vpFrom?: number, vpTo?: number, guess?: boolean): void {
    const doc = this.need(docId);
    const m = doc.model;
    if (!(version > m.version)) throw new Error(`ENG_STALE_VERSION ${version} <= ${m.version}`);
    if (guess !== undefined) doc.guess = guess;
    for (const sp of changes) m.applySplice(sp, version);
    m.version = version;
    this.setViewport(m, vpFrom ?? m.vpFrom, vpTo ?? m.vpTo);
    this.rank(docId, m);
    this.visible(doc);
    this.schedule();
  }

  viewport(docId: number, vpFrom: number, vpTo: number, guess?: boolean): void {
    const doc = this.need(docId);
    if (guess !== undefined) doc.guess = guess;
    this.setViewport(doc.model, vpFrom, vpTo);
    this.rank(docId, doc.model);
    this.visible(doc);
    this.schedule();
  }

  pull(docId: number, fromLine: number, toLine: number): void {
    const doc = this.need(docId);
    const m = doc.model;
    const to = Math.min(toLine, m.lineCount);
    m.work(to, now() + this.visibleBudgetMs, this.syncLineBudget);
    m.ensurePairs(fromLine, to);
    const end = Math.min(to, m.exactTo());
    if (end > fromLine) this.emit(doc, fromLine, end, "pull", false);
    this.schedule();
  }

  close(docId: number): void {
    this.docs.get(docId)?.model.dispose();
    this.docs.delete(docId);
    this.order = this.order.filter(d => d !== docId);
  }

  /**
   * One background slice; true while work remains. It ends at `deadline`, or as soon as `interrupt` returns true
   * (checked between lines, inside sliced huge lines and between batches), so a pending urgent request (the
   * SharedArrayBuffer call) never waits for a whole slice. maxLines bounds the lines repaired (deterministic tests).
   * False also when the line gate stopped the repair: the host wakes the engine when the gate would pass.
   */
  runSlice(deadline: number, maxLines = Infinity, interrupt?: () => boolean): boolean {
    this.over = interrupt === undefined ? () => now() > deadline : () => now() > deadline || interrupt();
    this.ctx.gateBlocked = false;
    for (const id of this.order) {
      const doc = this.docs.get(id)!;
      const m = doc.model;
      if (!m.settled()) m.work(Infinity, deadline, maxLines, interrupt);
      this.stream(doc);
      if (this.over()) return true;
      if (!m.settled()) return !this.ctx.gateBlocked;
    }
    if (this.features.statesOnly) {
      for (const id of this.order) {
        const doc = this.docs.get(id)!;
        if (!doc.model.fillPairs(this.over)) return true;
        this.stream(doc);
        if (this.over()) return true;
      }
    }
    // C5 `settled`: every line is exact at this version and its spans and end state have been posted.
    for (const id of this.order) {
      const doc = this.docs.get(id)!, m = doc.model;
      if (doc.settledVersion !== m.version && m.settled() && (!this.features.statesOnly || m.filled()) && m.low >= m.lineCount) {
        doc.settledVersion = m.version;
        this.sink({ t: "settled", docId: id, version: m.version, lineTotal: m.lineCount }, []);
      }
    }
    return this.warmStep();
  }

  /** Lines the gate refused in the last request or slice; the repair resumes after wake. */
  get gateBlocked(): boolean { return this.ctx.gateBlocked; }

  /** The grammar gained methods (TM's full interpreter loaded after first paint): re-derive per-state facts. */
  grammarChanged(): void { this.ctx.grammarChanged(); }

  /** Runs every document to its fixpoint and streams everything (tests and the page role's idle catch-up). */
  settleAll(): void {
    while (this.runSlice(Infinity)) { /* loop */ }
  }

  // Internals

  private need(docId: number): Doc {
    const doc = this.docs.get(docId);
    if (doc === undefined) throw new Error(`ENG_NO_DOC ${docId}`);
    return doc;
  }

  /** Background order: the latest document with a viewport first; one with an empty viewport after every other. */
  private rank(docId: number, m: DocumentModel): void {
    const rest = this.order.filter(d => d !== docId);
    this.order = m.vpTo > m.vpFrom ? [docId, ...rest] : [...rest, docId];
  }

  /** Background order, for tests and hosts. */
  get documentOrder(): readonly number[] { return this.order; }

  private setViewport(m: DocumentModel, vpFrom: number, vpTo: number): void {
    const n = m.lineCount;
    m.vpFrom = Math.max(0, Math.min(vpFrom, n));
    m.vpTo = Math.max(m.vpFrom, Math.min(vpTo, n));
  }

  /** Visible-first: exact through the viewport, then post the viewport's unsent lines before anything else. */
  private visible(doc: Doc): void {
    const m = doc.model;
    if ((typeof __LUWU_HL_ENGINE_PROVISIONAL__ === "undefined" || __LUWU_HL_ENGINE_PROVISIONAL__ !== false) && this.features.provisional && doc.guess && m.vpFrom - m.exactTo() >= this.ctx.tuning.provisionalMinGap) this.provisional(doc);
    this.ctx.gateBlocked = false;
    m.work(m.vpTo, now() + this.visibleBudgetMs, this.syncLineBudget);
    const end = Math.min(m.vpTo, m.exactTo());
    m.ensurePairs(m.vpFrom, end);
    let a = m.vpFrom, z = end;
    while (a < z && (m.flags[a]! & SPANS_UNSENT) === 0) a++;
    while (z > a && (m.flags[z - 1]! & SPANS_UNSENT) === 0) z--;
    if (z > a) this.emit(doc, a, z, "visible", false);
    this.firstReply = true;
  }

  private provisional(doc: Doc): void {
    if (typeof __LUWU_HL_ENGINE_PROVISIONAL__ !== "undefined" && __LUWU_HL_ENGINE_PROVISIONAL__ === false) return;
    const m = doc.model, G = this.grammar;
    const g = guessStart(m.text, m.vpFrom, m.exactTo());
    if (g < 0) return;
    this.rootState ??= G.tokenizeLineStateOnly("", G.INITIAL);
    let s = this.rootState;
    const from = m.vpFrom, to = m.vpTo, count = to - from;
    if (count <= 0) return;
    const parts: Uint32Array[] = [];
    const endStates = new Uint32Array(count);
    let startState = G.stateId(s);
    for (let i = g; i < to; i++) {
      const t = m.text[i]!;
      if (t.length >= WIDE_LINE_LENGTH || !this.ctx.passes(t)) return;
      const r = G.tokenizeLinePacked(t, s);
      if (i === from) startState = G.stateId(s);
      if (i >= from) { parts.push(r.pairs); endStates[i - from] = G.stateId(r.endState); }
      s = r.endState;
    }
    const prefix = new Uint32Array(count + 1);
    let total = 0;
    for (let k = 0; k < count; k++) { prefix[k] = total; total += parts[k]!.length; }
    prefix[count] = total;
    const pairs = new Uint32Array(total);
    for (let k = 0; k < count; k++) pairs.set(parts[k]!, prefix[k]!);
    this.counters.provisional++;
    const batch: SpanBatch = {
      t: "batch", docId: doc.id, version: m.version, kind: "provisional", firstLine: from, lineCount: count,
      pairs, prefix, startState, endStates, exact: false, statesOnly: false, layout: "pairs", exactTo: m.exactTo(), lineTotal: m.lineCount,
    };
    this.sink(batch, [pairs.buffer, prefix.buffer, endStates.buffer]);
  }

  /** Posts exact lines [from, to) as one batch and clears their unsent flags. */
  private emit(doc: Doc, from: number, to: number, kind: BatchKind, statesOnly: boolean): void {
    if (this.stateById.size > this.ctx.tuning.stateTableCap) {
      this.stateById.clear();
      this.sentStates.clear();
      this.sentStates.add(0);
    }
    const m = doc.model, G = this.grammar;
    const count = to - from;
    let wide = false;
    if (!statesOnly) for (let i = from; i < to; i++) if (m.text[i]!.length >= WIDE_LINE_LENGTH) { wide = true; break; }
    const prefix = new Uint32Array(count + 1);
    const endStates = new Uint32Array(count);
    const parts: Uint32Array[] = [];
    let total = 0;
    for (let k = 0; k < count; k++) {
      const i = from + k;
      const r = m.rec[i]!;
      prefix[k] = total;
      if (!statesOnly) {
        let p = r.pairs!;
        if (wide && m.text[i]!.length < WIDE_LINE_LENGTH) p = widen(p);
        parts.push(p);
        total += p.length;
      }
      const id = G.stateId(r.exit);
      endStates[k] = id;
      if (!this.stateById.has(id)) this.stateById.set(id, r.exit);
      let f = m.flags[i]! & ~STATE_UNSENT;
      if (!statesOnly) f = (f & ~SPANS_UNSENT) | PAGE_HAS;
      m.flags[i] = f;
    }
    prefix[count] = total;
    const pairs = new Uint32Array(total);
    if (!statesOnly) for (let k = 0; k < count; k++) pairs.set(parts[k]!, prefix[k]!);
    const enter = from === 0 ? G.INITIAL : m.rec[from - 1]!.exit;
    const startState = G.stateId(enter);
    if (!this.stateById.has(startState)) this.stateById.set(startState, enter);
    if ((typeof __LUWU_HL_ENGINE_STATE_DIFFS__ === "undefined" || __LUWU_HL_ENGINE_STATE_DIFFS__ !== false) && doc.wantStates && this.features.stateDiffs) this.postStates(startState, endStates);
    this.counters.batches++;
    const batch: SpanBatch = {
      t: "batch", docId: doc.id, version: m.version, kind, firstLine: from, lineCount: count, pairs, prefix,
      startState, endStates, exact: true, statesOnly, layout: wide ? "wide" : "pairs", exactTo: m.exactTo(), lineTotal: m.lineCount,
    };
    this.sink(batch, [pairs.buffer, prefix.buffer, endStates.buffer]);
  }

  private postStates(startState: number, endStates: Uint32Array): void {
    const ser = this.grammar.serializeState;
    if (ser === undefined) return;
    let entries: StateEntry[] | null = null;
    const add = (id: number) => {
      if (this.sentStates.has(id)) return;
      this.sentStates.add(id);
      (entries ??= []).push({ id, data: ser.call(this.grammar, this.stateById.get(id)!) });
    };
    add(startState);
    for (let k = 0; k < endStates.length; k++) add(endStates[k]!);
    if (entries !== null) {
      const reply: StatesReply = { t: "states", entries };
      this.sink(reply, []);
    }
  }

  /** Streams unsent exact lines: the viewport neighbourhood first, then top to bottom. */
  private stream(doc: Doc): void {
    const m = doc.model;
    const exact = m.exactTo();
    const near0 = Math.max(0, m.vpFrom - this.ctx.tuning.statesOnlyMargin), near1 = Math.min(exact, m.vpTo + this.ctx.tuning.statesOnlyMargin);
    if (near1 > near0) this.streamRange(doc, near0, near1);
    if (this.over()) return;
    this.streamRange(doc, m.low, exact);
  }

  private needsSend(doc: Doc, i: number): 0 | 1 | 2 {
    const f = doc.model.flags[i]!;
    const hasPairs = doc.model.rec[i]!.pairs !== null;
    if ((f & SPANS_UNSENT) !== 0 && hasPairs) return 1;
    if (doc.wantStates && (f & STATE_UNSENT) !== 0) return hasPairs ? 1 : 2;
    return 0;
  }

  private streamRange(doc: Doc, from: number, to: number): void {
    const m = doc.model;
    let i = from;
    const advanceLow = from <= m.low;
    while (i < to) {
      const kind = this.needsSend(doc, i);
      if (kind === 0) { i++; if (advanceLow && m.low < i) m.low = i; continue; }
      let j = i + 1, last = i + 1;
      while (j < to && j - i < this.ctx.tuning.batchLines && j - last <= STREAM_GAP) {
        const k = this.needsSend(doc, j);
        if (k !== 0 && k !== kind) break;
        if (kind === 2 && k === 0) break;
        if (kind === 1 && m.rec[j]!.pairs === null) break;
        j++;
        if (k !== 0) last = j;
      }
      this.emit(doc, i, last, "background", kind === 2);
      i = last;
      if (advanceLow && m.low < i) m.low = i;
      if (this.over()) return;
    }
  }

  private warmStep(): boolean {
    if ((typeof __LUWU_HL_ENGINE_WARMUP__ !== "undefined" && __LUWU_HL_ENGINE_WARMUP__ === false) || this.warm === "done" || !this.firstReply) return false;
    if (this.warm === null) {
      if (warmed.has(this.grammar)) { this.warm = "done"; return false; }
      // A host may supply the text lazily (LOAD ships it in a chunk loaded after first paint) and wake the engine.
      const text: string | null = warmText();
      if (text === null) return false;
      warmed.add(this.grammar);
      this.warm = { lines: text.split("\n"), i: 0, state: this.grammar.INITIAL };
    }
    const w = this.warm;
    while (w.i < w.lines.length) {
      w.state = this.grammar.tokenizeLinePacked(w.lines[w.i]!, w.state).endState;
      w.i++;
      this.counters.warmLines++;
      if ((w.i & 7) === 0 && this.over()) return true;
    }
    this.warm = "done";
    return false;
  }

  private schedule(): void {
    if (this.scheduled || this.postTask === null) return;
    this.scheduled = true;
    this.postTask(() => {
      this.scheduled = false;
      if (this.runSlice(now() + this.sliceMs)) this.schedule();
    }, "user-visible");
  }
}
