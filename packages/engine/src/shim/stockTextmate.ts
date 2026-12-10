// C3 over stock vscode-textmate 9.3.2, until TM's package works. Shim limits:
// tokenizeLineRecorded and retokenizeLineEdited retokenize the whole line,
// fastForwardTriggers is always null and tokenizeLineSliced is absent. States
// are hash-consed here by the full public projection (report 16's key).
import type { EngineGrammar, IntraLineEdit, PackedLine, RecordedLine, State } from "../grammar.ts";
import { packTokens, WIDE_LINE_LENGTH, type ScopedToken } from "../pack.ts";

export interface StockTextmate {
  readonly INITIAL: unknown;
  diffStateStacksRefEq(a: unknown, b: unknown): { pops: number; newFrames: unknown[] };
  applyStateStackDiff(a: unknown, d: { pops: number; newFrames: unknown[] }): unknown;
}

export interface StockGrammar {
  tokenizeLine(line: string, state: unknown, timeLimit?: number): { tokens: ScopedToken[]; ruleStack: unknown; stoppedEarly: boolean };
}

interface ShimRecord { readonly state: State }

export interface StockShimOptions {
  readonly classify: (scopes: readonly string[]) => number;
  readonly identity: string;
}

export function createStockShim(tm: StockTextmate, grammar: StockGrammar, opts: StockShimOptions): EngineGrammar & {
  /** Full token output, for the oracle-side hash check. */
  tokenizeLine(line: string, state: State): { tokens: ScopedToken[]; endState: State };
  readonly distinctStates: number;
  readonly raw: StockGrammar;
} {
  const INITIAL = tm.INITIAL as State;
  const idOf = new WeakMap<object, number>();
  const canon: State[] = [INITIAL];
  const byKey = new Map<string, number>();
  idOf.set(INITIAL, 0);

  const keyOf = (s: State) => JSON.stringify(tm.diffStateStacksRefEq(INITIAL, s));
  function intern(s: State): State {
    let id = idOf.get(s);
    if (id !== undefined) return canon[id]!;
    const key = keyOf(s);
    id = byKey.get(key);
    if (id === undefined) { id = canon.length; canon.push(s); byKey.set(key, id); }
    idOf.set(s, id);
    return canon[id]!;
  }
  function run(line: string, state: State) {
    const r = grammar.tokenizeLine(line, state, 0);
    if (r.stoppedEarly) throw new Error("ENG_SHIM_STOPPED_EARLY");
    return r;
  }
  function packed(line: string, state: State): PackedLine {
    const r = run(line, state);
    return { pairs: packTokens(r.tokens, line.length, opts.classify, line.length >= WIDE_LINE_LENGTH), endState: intern(r.ruleStack as State) };
  }
  function recorded(line: string, state: State): RecordedLine {
    const p = packed(line, state);
    const record: ShimRecord = { state };
    return { pairs: p.pairs, endState: p.endState, record };
  }

  return {
    INITIAL,
    identity: opts.identity,
    tokenizeLinePacked: packed,
    tokenizeLineStateOnly: (line, state) => intern(run(line, state).ruleStack as State),
    tokenizeLineRecorded: recorded,
    retokenizeLineEdited: (record: unknown, newLine: string, _edit: IntraLineEdit) => recorded(newLine, (record as ShimRecord).state),
    fastForwardTriggers: () => null,
    stateId(state) {
      const id = idOf.get(state);
      if (id !== undefined) return id;
      intern(state);
      return idOf.get(state)!;
    },
    serializeState: (state) => tm.diffStateStacksRefEq(INITIAL, state),
    deserializeState: (data) => intern(tm.applyStateStackDiff(INITIAL, data as { pops: number; newFrames: unknown[] }) as State),
    tokenizeLine(line, state) {
      const r = run(line, state);
      return { tokens: r.tokens, endState: intern(r.ruleStack as State) };
    },
    get distinctStates() { return canon.length; },
    raw: grammar,
  };
}
