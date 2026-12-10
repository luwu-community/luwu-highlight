// Test environment on the target LUWU_HL_TARGET names: its corpora (conformance, full, long; never the held-out
// sets), the pinned (?WDS) Oniguruma oracle, and engine grammars.
import { toTextMateOnigLib } from "@luwu/highlight-provider/textmate-adapter";
import type { EngineGrammar, LineJob, State } from "../src/grammar.ts";
import { packTokens, type ScopedToken } from "../src/pack.ts";
import { loadStockGrammar, type StockModule, type StockShim } from "../src/shim/loadStock.ts";
import { classify } from "@luwu/highlight-textmate/roles";
import { supplyGrammars } from "@luwu/highlight-textmate/supply";
import { splitLines, type CorpusFile } from "../../../tools/shared/corpus.ts";
import { TM as RELEASE, onigLib, oracleGrammar } from "../../../tools/shared/oracle.ts";
import { TARGET } from "../../../tools/shared/targets.ts";

export { onigLib, splitLines, TARGET, type CorpusFile };
export const TM = RELEASE as StockModule & { INITIAL: State };
export const loadCorpus = (name: "conformance" | "full" | "long"): CorpusFile[] => TARGET.corpus(name);

/** The provider on the target's asset G: the provider the stack ships. */
let hlProvider: any = null;
async function ourProvider() {
  if (hlProvider === null) {
    const prov: any = await import("@luwu/highlight-provider");
    hlProvider = await prov.createSealedJsProviderFactory(TARGET.pin()).create({ artifactBytes: TARGET.assetBytes() });
  }
  return hlProvider;
}
export async function jsLib() {
  return toTextMateOnigLib(await ourProvider());
}
/** The raw grammars the provider verified inside asset G, main first. */
export async function assetGrammars(): Promise<readonly unknown[]> {
  const prov: any = await import("@luwu/highlight-provider");
  return prov.providerGrammars(await ourProvider());
}

export async function stockGrammar(engine: "onig" | "js"): Promise<StockShim> {
  return loadStockGrammar(TM, TARGET.grammarTexts(), engine === "onig" ? await onigLib() : await jsLib(), engine);
}

/** Raw stock grammar for the oracle (no engine code involved). */
export const oracleRaw = (): Promise<any> => oracleGrammar();

/** report 16's full projection, comparable across registries of the same grammar. */
const keyMemo = new WeakMap<object, string>();
export const stateKey = (s: unknown): string => {
  let k = keyMemo.get(s as object);
  if (k === undefined) { k = JSON.stringify(TM.diffStateStacksRefEq(TM.INITIAL, s)); keyMemo.set(s as object, k); }
  return k;
};

export interface OracleLine { readonly pairs: Uint32Array; readonly key: string; readonly exit: unknown }

/** Oracle tokenization of lines [from, end) from `state`, appended to out. */
export function oracleLines(g: any, lines: readonly string[], from: number, state: unknown, out: OracleLine[]): void {
  let s = state;
  for (let i = from; i < lines.length; i++) {
    const r = g.tokenizeLine(lines[i], s, 0);
    if (r.stoppedEarly) throw new Error("oracle stoppedEarly");
    s = r.ruleStack;
    out[i] = { pairs: packTokens(r.tokens as ScopedToken[], lines[i]!.length, classify), key: stateKey(s), exit: s };
  }
  out.length = lines.length;
}

/** bench/pure.ts token hash over (startIndex, scopes). */
export function tokenHash(tokenize: (line: string, s: any) => { tokens: ScopedToken[]; endState: any }, initial: any, files: readonly CorpusFile[]): string {
  let h = 2166136261;
  const fnv = (s: string) => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } };
  for (const { text } of files) {
    let st = initial;
    for (const line of text.split(/\r?\n/)) {
      const r = tokenize(line, st);
      st = r.endState;
      for (const t of r.tokens) fnv(`${t.startIndex}:${t.scopes.join(" ")};`);
      fnv("\n");
    }
  }
  return h.toString(16);
}

// Instrumented grammar: a stand-in for TM's fast-forward, sliced lines and
// intra-line records, so the engine's paths for them run before TM ships.

const SIGS: Record<string, "longString" | "blockComment" | "dq" | "sq" | "interp"> = {
  ["\\[(=*)\\[\u0001\\]\\1\\]\u00010"]: "longString",
  ["--\\[(=*)\\[\u0001\\]\\1\\]\u00013"]: "blockComment",
  ['"\u0001"\u00011']: "dq",
  ["'\u0001'\u00011"]: "sq",
  ["`\u0001`\u00012"]: "interp",
};
const TRIGGERS: Record<string, string> = { longString: "]", blockComment: "]`@\\", dq: '"\\', sq: "'\\", interp: "`{\\" };

export interface InstrumentOptions { fastForward?: boolean; sliceSteps?: number; checkEdits?: boolean }

/**
 * Wraps the stock shim: fastForwardTriggers from N1's hand-derived table (by
 * compiled rule source, nested copies included, null under any while frame),
 * tokenizeLineSliced as a job of `sliceSteps` steps, and retokenizeLineEdited
 * that asserts the edit description turns the record's line into the new line.
 */
export function instrument(base: StockShim, rawGrammar: any, opts: InstrumentOptions): EngineGrammar & { editChecks: number } {
  const kinds = new Map<number, string>();
  const kindOf = (id: number) => {
    let k = kinds.get(id);
    if (k !== undefined) return k;
    const r = rawGrammar.getRule(id);
    k = "";
    if (r?._while) k = "while";
    else if (r?._begin && r._end) k = SIGS[`${r._begin.source}\u0001${r._end.source}\u0001${r.patterns?.length}`] ?? "";
    kinds.set(id, k);
    return k;
  };
  const out: EngineGrammar & { editChecks: number } = {
    ...base,
    editChecks: 0,
    tokenizeLinePacked: base.tokenizeLinePacked,
    fastForwardTriggers(state: any) {
      if (!opts.fastForward || state === base.INITIAL) return null;
      const kind = kindOf(state.ruleId);
      if (kind === "" || kind === "while") return null;
      for (let f = state; f; f = f.parent) if (kindOf(f.ruleId) === "while") return null;
      return { triggers: new Set([...TRIGGERS[kind]!].map(c => c.charCodeAt(0))) };
    },
    retokenizeLineEdited(record: unknown, newLine: string, edit) {
      if (opts.checkEdits) {
        const rec = record as { line?: string };
        if (rec.line !== undefined) {
          const rebuilt = rec.line.slice(0, edit.start) + newLine.slice(edit.start, edit.newEnd) + rec.line.slice(edit.oldEnd);
          if (rebuilt !== newLine) throw new Error(`ENG_TEST_BAD_EDIT ${JSON.stringify(edit)}`);
          out.editChecks++;
        }
      }
      return base.retokenizeLineEdited(record, newLine, edit);
    },
    tokenizeLineRecorded(line: string, state: State) {
      const r = base.tokenizeLineRecorded(line, state);
      return { ...r, record: { ...(r.record as object), line } };
    },
  };
  if (opts.sliceSteps && opts.sliceSteps > 0) {
    const steps = opts.sliceSteps;
    out.tokenizeLineSliced = (line: string, state: State): LineJob => {
      let left = steps;
      let res: ReturnType<typeof base.tokenizeLinePacked> | null = null;
      return {
        step() { if (--left > 0) return false; res = base.tokenizeLineRecorded(line, state); return true; },
        result() { if (res === null) throw new Error("job not done"); return { ...res, record: { ...((res as any).record as object), line } }; },
      };
    };
  }
  return out;
}

// TM's packages/textmate (contract C3), when it works: the engine's real grammar.
export async function tmGrammar(engine: "onig" | "js", page = false): Promise<EngineGrammar & { raw: any }> {
  const tmPkg: any = await import("@luwu/highlight-textmate/index");
  const { adaptTextmateGrammar } = await import("../src/textmateAdapter.ts");
  const raws = engine === "onig" ? TARGET.grammarTexts().map(text => JSON.parse(text)) : await assetGrammars();
  const reg = new tmPkg.Registry({ onigLib: Promise.resolve(engine === "onig" ? await onigLib() : await jsLib()), loadGrammar: supplyGrammars(raws) });
  const g = await reg.loadGrammar(TARGET.scope);
  if (g === null) throw new Error("tm grammar");
  void page;
  return Object.assign(adaptTextmateGrammar(g, tmPkg.INITIAL), { raw: g });
}

/** Test hooks on any grammar: a fake resumable tokenizeLineSliced (when the grammar has none) and edit-description checks. */
export function testHooks(g: EngineGrammar, opts: { sliceSteps?: number; checkEdits?: boolean; smallSteps?: boolean }): EngineGrammar & { editChecks: number } {
  const out: EngineGrammar & { editChecks: number } = Object.assign(Object.create(null), g, { editChecks: 0 });
  for (const k of ["tokenizeLinePacked", "tokenizeLineStateOnly", "tokenizeLineRecorded", "retokenizeLineEdited", "fastForwardTriggers", "stateId", "serializeState", "deserializeState", "tokenizeLineSliced"] as const) {
    const f = (g as any)[k];
    if (typeof f === "function") (out as any)[k] = f.bind(g);
  }
  if (opts.checkEdits) {
    const inner = out.retokenizeLineEdited;
    out.retokenizeLineEdited = (record, newLine, edit) => {
      const line = (record as { line?: string }).line;
      if (line !== undefined) {
        const rebuilt = line.slice(0, edit.start) + newLine.slice(edit.start, edit.newEnd) + line.slice(edit.oldEnd);
        if (rebuilt !== newLine) throw new Error(`ENG_TEST_BAD_EDIT ${JSON.stringify(edit)}`);
        out.editChecks++;
      }
      return inner(record, newLine, edit);
    };
  }
  if (opts.smallSteps && out.tokenizeLineSliced) {
    // TM's step(0) runs 32 iterations, so a job really resumes across slices.
    const native = out.tokenizeLineSliced;
    out.tokenizeLineSliced = (line, state) => { const job = native(line, state); return { step: () => job.step(0), result: () => job.result(), cancel: () => job.cancel?.() }; };
  }
  if (opts.sliceSteps && !out.tokenizeLineSliced) {
    const steps = opts.sliceSteps, rec = out.tokenizeLineRecorded;
    out.tokenizeLineSliced = (line, state) => {
      let left = steps;
      let res: ReturnType<typeof rec> | null = null;
      return {
        step() { if (--left > 0) return false; res = rec(line, state); return true; },
        result() { if (res === null) throw new Error("job not done"); return res; },
      };
    };
  }
  return out;
}

export type GrammarKind = "shim" | "tm";
/** The grammar every harness drives: TM's package, or the instrumented stock shim. */
export async function engineGrammar(kind: GrammarKind, page = false): Promise<EngineGrammar & { editChecks: number }> {
  if (kind === "tm") return testHooks(await tmGrammar("js", page), { sliceSteps: 3, checkEdits: true, smallSteps: true });
  const base = await stockGrammar("js");
  return instrument(base, base.raw, { fastForward: true, sliceSteps: 3, checkEdits: true });
}
