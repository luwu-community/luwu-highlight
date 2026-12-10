// Stock vscode-textmate 9.3.2 wrapped into the grammar surfaces the oracle and the simulator use.
// @ts-ignore: the pinned UMD build has no declaration file beside it; typed through Vtm below.
import * as vtm from "vscode-textmate/release/main.js";
import type { PageGrammar } from "@luwu/highlight-engine/page";
import { classify } from "@luwu/highlight-textmate/roles";
import { supplyGrammars } from "@luwu/highlight-textmate/supply";

export type Stack = object;
export interface ShimGrammar {
  readonly initial: Stack;
  tokenizeLine(line: string, state: Stack): { tokens: readonly { startIndex: number; endIndex: number; scopes: string[] }[]; ruleStack: Stack };
  /** Full public projection of a state, structured-clone safe (C5 StateEntry.data). */
  project(state: Stack): unknown;
  classify(scopes: readonly string[]): number;
}

interface Vtm {
  INITIAL: Stack;
  Registry: new (opts: unknown) => { loadGrammar(scope: string): Promise<RawGrammar | null> };
  parseRawGrammar(text: string, path: string): { scopeName: string };
  diffStateStacksRefEq(a: Stack, b: Stack): { pops: number; newFrames: unknown[] };
  applyStateStackDiff(a: Stack, d: unknown): Stack;
}
interface RawGrammar { tokenizeLine(line: string, state: Stack, timeLimit?: number): { tokens: { startIndex: number; endIndex: number; scopes: string[] }[]; ruleStack: Stack } }
const tm = ((vtm as unknown as { default?: Vtm }).default ?? vtm) as unknown as Vtm;

export interface OnigLib { createOnigScanner(sources: string[]): unknown; createOnigString(s: string): unknown }

/** The grammars' texts, the main one first; the registry asks for the others when the main grammar includes them. */
export async function loadGrammar(grammarTexts: readonly string[], onigLib: OnigLib): Promise<RawGrammar> {
  const raws = grammarTexts.map(text => tm.parseRawGrammar(text, "grammar.json"));
  const reg = new tm.Registry({ onigLib: Promise.resolve(onigLib), loadGrammar: supplyGrammars(raws) });
  const g = await reg.loadGrammar(raws[0]!.scopeName);
  if (!g) throw new Error("ED_SHIM_GRAMMAR: grammar did not load");
  return g;
}

const scratch: number[] = [];
export function packTokens(tokens: readonly { startIndex: number; endIndex: number; scopes: string[] }[], lineLength: number): Uint32Array {
  scratch.length = 0;
  let role = 0, start = 0, end = 0;
  for (const t of tokens) {
    const r = classify(t.scopes), e = Math.min(t.endIndex, lineLength);
    if (e <= t.startIndex) continue;
    if (r === role && t.startIndex === end) { end = e; continue; }
    if (role !== 0 && end > start) scratch.push(start, ((end - start) << 8) | role);
    role = r; start = t.startIndex; end = e;
  }
  if (role !== 0 && end > start) scratch.push(start, ((end - start) << 8) | role);
  return Uint32Array.from(scratch);
}

const keys = new WeakMap<Stack, string>();
function stateKey(s: Stack): string {
  let k = keys.get(s);
  if (k === undefined) { k = JSON.stringify(tm.diffStateStacksRefEq(tm.INITIAL, s).newFrames); keys.set(s, k); }
  return k;
}

export function workerGrammar(g: RawGrammar): ShimGrammar {
  return {
    initial: tm.INITIAL,
    tokenizeLine: (line, state) => g.tokenizeLine(line, state, 0),
    project: (s) => tm.diffStateStacksRefEq(tm.INITIAL, s),
    classify,
  };
}

export function pageGrammar(g: RawGrammar): PageGrammar {
  return {
    initial: tm.INITIAL,
    tokenizeLinePacked(line, state) {
      const r = g.tokenizeLine(line, state, 0);
      return { pairs: packTokens(r.tokens, line.length), endState: r.ruleStack };
    },
    stateFromData: (data) => tm.applyStateStackDiff(tm.INITIAL, data),
    stateKey,
  };
}
