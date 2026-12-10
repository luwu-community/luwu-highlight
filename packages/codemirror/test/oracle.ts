// The Oniguruma oracle: vscode-textmate 9.3.2 with vscode-oniguruma 2.0.1 under
// (?WDS) (bench/pure.ts configuration), packed with TM's C1 classifier.
import { loadGrammar, workerGrammar } from "../src/shim/textmate.ts";
import { classify } from "@luwu/highlight-textmate/roles";
import { onigLib } from "../../../tools/shared/oracle.ts";
import { TARGET } from "../../../tools/shared/targets.ts";

export const oracleGrammar = await loadGrammar(TARGET.grammarTexts(), await onigLib());
const initial = workerGrammar(oracleGrammar).initial;

/** Packed C2 pairs per line of `text`, from a fresh tokenization (no incremental shortcut). */
/** C2 pairs from full tokens, equal neighbours merged (the packing TM's tokenizeLinePacked specifies). */
function pack(tokens: readonly { startIndex: number; endIndex: number; scopes: string[] }[], lineLength: number): Uint32Array {
  const out: number[] = [];
  let role = 0, start = 0, end = 0;
  for (const t of tokens) {
    const r = classify(t.scopes), e = Math.min(t.endIndex, lineLength);
    if (e <= t.startIndex) continue;
    if (r === role && t.startIndex === end) { end = e; continue; }
    if (role !== 0 && end > start) out.push(start, ((end - start) << 8) | role);
    role = r; start = t.startIndex; end = e;
  }
  if (role !== 0 && end > start) out.push(start, ((end - start) << 8) | role);
  return Uint32Array.from(out);
}

export function oracleLines(text: string, upTo = Infinity): Uint32Array[] {
  const lines = text.split("\n");
  const n = Math.min(lines.length, upTo);
  let st = initial; const out: Uint32Array[] = [];
  for (let i = 0; i < n; i++) { const l = lines[i]!; const r = oracleGrammar.tokenizeLine(l, st, 0); out.push(pack(r.tokens, l.length)); st = r.ruleStack; }
  return out;
}

/** Pairs to the [start, length, role] runs the DOM reader produces. */
export function runsOfPairs(p: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let k = 0; k < p.length; k += 2) out.push(p[k]!, p[k + 1]! >>> 8, p[k + 1]! & 255);
  return out;
}
