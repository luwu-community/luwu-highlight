// The page half of the split (C6; G2 idea A with idea H's state diffs). Inside
// the editor's update it tokenizes the edited visible lines, starting only from
// an end state that is exact at the current version (the store's trust
// prefix). It never catches up on its own: anything it can't start or finish in
// its budget is left to the worker's answer, so no page-side catch-up ever runs
// between an input and its paint.
import type { EngineGrammar } from "./grammar.ts";
import type { StateEntry } from "./protocol.ts";
import type { SpanStore } from "./client.ts";
import { fromWide } from "./client.ts";

/** What the page engine needs from a grammar. */
export interface PageGrammar {
  readonly initial: object;
  tokenizeLinePacked(line: string, state: object): { pairs: Uint32Array; endState: object };
  /** Rebuilds a state from a worker StateEntry's data. */
  stateFromData(data: unknown): object;
  /** Equal for equal states. */
  stateKey(state: object): string;
}

/** A PageGrammar over the engine's grammar: TM hash-conses states, so the key is its state id. */
export function pageGrammarFromEngine(g: EngineGrammar): PageGrammar {
  const des = g.deserializeState;
  if (des === undefined) throw new Error("ENG_NO_STATE_CODEC");
  return {
    initial: g.INITIAL,
    tokenizeLinePacked(line, state) {
      const r = g.tokenizeLinePacked(line, state);
      return { pairs: r.wide ? fromWide(r.pairs) : r.pairs, endState: r.endState };
    },
    stateFromData: data => des.call(g, data),
    stateKey: s => String(g.stateId(s)),
  };
}

const LOCAL = 0x40000000;

/** Worker state ids mapped to page states; states the worker has not named get local ids. */
export class StateTable {
  private readonly raw = new Map<number, unknown>();
  private readonly stacks = new Map<number, object>();
  private readonly byStack = new WeakMap<object, number>();
  private readonly byKey = new Map<string, number>();
  private local = LOCAL;
  private grammar: PageGrammar | null = null;

  attach(g: PageGrammar): void {
    this.grammar = g;
    this.stacks.set(0, g.initial);
    this.byStack.set(g.initial, 0);
    this.byKey.set(g.stateKey(g.initial), 0);
    for (const [id, data] of this.raw) this.build(id, data);
    this.raw.clear();
  }

  add(entries: readonly StateEntry[]): void {
    for (const e of entries) {
      if (this.grammar) this.build(e.id, e.data);
      else this.raw.set(e.id, e.data);
    }
  }

  private build(id: number, data: unknown): void {
    const g = this.grammar!;
    const s = g.stateFromData(data);
    const key = g.stateKey(s);
    const prior = this.byKey.get(key);
    // A local id minted before the worker named this state stays valid as an alias.
    if (prior !== undefined && prior >= LOCAL) this.stacks.set(prior, s);
    this.byKey.set(key, id);
    this.stacks.set(id, s);
    this.byStack.set(s, id);
  }

  stack(id: number): object | null { return this.stacks.get(id) ?? null; }

  id(s: object): number {
    let id = this.byStack.get(s);
    if (id !== undefined) return id;
    const key = this.grammar!.stateKey(s);
    id = this.byKey.get(key);
    if (id === undefined) { id = this.local++; this.byKey.set(key, id); this.stacks.set(id, s); }
    this.byStack.set(s, id);
    return id;
  }

  /** Two ids name the same state (a local alias and a worker id can coincide). */
  same(a: number, b: number): boolean {
    if (a === b) return true;
    if (a < 0 || b < 0) return false;
    const sa = this.stacks.get(a), sb = this.stacks.get(b);
    return !!sa && !!sb && this.grammar!.stateKey(sa) === this.grammar!.stateKey(sb);
  }
}

export interface PageRun {
  /** Lines [from, to) were tokenized at the store's version. */
  from: number;
  to: number;
  /** The run reached a line whose old end state it reproduced, so the old trust below holds again. */
  converged: boolean;
  /** Why it stopped short of `target` without converging, if it did. */
  stop: "" | "budget" | "long-line" | "no-state";
}

export interface PageEngineOptions {
  /** Time budget of one run inside the editor update, ms (default 6). */
  readonly budgetMs?: number;
  /** Longer lines are left to the worker (default 4,096 units). */
  readonly maxLineLength?: number;
}

export class PageEngine {
  private readonly budgetMs: number;
  private readonly maxLineLength: number;

  constructor(readonly grammar: PageGrammar, readonly table: StateTable, opts: PageEngineOptions = {}) {
    this.budgetMs = opts.budgetMs ?? 6;
    this.maxLineLength = opts.maxLineLength ?? 4096;
  }

  /**
   * Tokenizes from `from` to `target` (exclusive) at the store's version, or to convergence. `lastTouched` is the
   * end of the last spliced range: below it, a reproduced end state means the rest of the old trusted prefix holds.
   */
  run(store: SpanStore, lineText: (i: number) => string, from: number, target: number, lastTouched: number): PageRun {
    const entering = store.enteringState(from);
    const out: PageRun = { from, to: from, converged: false, stop: "" };
    if (entering === null) { out.stop = "no-state"; return out; }
    let state = this.table.stack(entering);
    if (!state) { out.stop = "no-state"; return out; }
    const t0 = performance.now();
    const pre = store.preEditTrust;
    let i = from;
    for (; i < target; i++) {
      const text = lineText(i);
      if (text.length > this.maxLineLength) { out.stop = "long-line"; break; }
      if (i > from && performance.now() - t0 > this.budgetMs) { out.stop = "budget"; break; }
      const r = this.grammar.tokenizeLinePacked(text, state);
      const id = this.table.id(r.endState);
      const old = store.ends[i]!;
      store.setLine(i, r.pairs, id);
      state = r.endState;
      if (i + 1 >= lastTouched && i < pre && old >= 0 && this.table.same(old, id)) {
        out.converged = true;
        i++;
        break;
      }
    }
    out.to = i;
    store.trustTo = out.converged ? Math.max(store.trustTo, pre) : Math.max(store.trustTo, i);
    return out;
  }
}
