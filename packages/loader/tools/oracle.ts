// The Oniguruma oracle of the target (tools/shared/oracle.ts) and the core tier run in Bun, both reduced to packed
// role spans with the same classifier the page uses.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { ESBUILD, LOADER, SCRATCH } from "./paths";
import { packTokens as pack } from "@luwu/highlight-engine/pack";
import { classify } from "@luwu/highlight-textmate/roles";
import { TM, oracleGrammar } from "../../../tools/shared/oracle.ts";
import { pinPlugins } from "../../../tools/shared/pinPlugin.ts";
import { TARGET } from "../../../tools/shared/targets.ts";

export interface DocResult { tokens: string[]; spans: Uint32Array[] }

/** The demo's default buffer, prerendered into the page: the target's own sample. */
export const DEFAULT_CODE = TARGET.docs().initial.text;

export async function loadOracle(): Promise<{ tokenize(text: string): DocResult }> {
  const grammar = await oracleGrammar();
  return { tokenize: (text) => tokenizeWith(grammar, TM.INITIAL, text) };
}

export function tokenizeWith(grammar: any, initial: any, text: string): DocResult {
  const tokens: string[] = [], spans: Uint32Array[] = [];
  let state = initial;
  for (const line of text.split(/\r?\n/)) {
    const r = grammar.tokenizeLine(line, state, 0);
    tokens.push(JSON.stringify(r.tokens.map((t: any) => [t.startIndex, t.scopes])));
    spans.push(pack(r.tokens, line.length, classify));
    state = r.ruleStack;
  }
  return { tokens, spans };
}

/** The target's asset G as the build ships it. */
export function assetFacts(): { bytes: Buffer; sha256: string } {
  const bytes = readFileSync(TARGET.asset);
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** The core tier exactly as the worker builds it (core lib + lean Registry). */
export async function loadCore(): Promise<{ tokenize(text: string): DocResult }> {
  // Bundled first: the lean vscode-textmate re-exports types without `type`, which only a bundler accepts.
  const esbuild: any = await import(ESBUILD);
  const out = `${SCRATCH}/tools/assembly.mjs`;
  await esbuild.build({ entryPoints: [`${LOADER}/src/assembly.ts`], bundle: true, format: "esm", platform: "neutral", target: "es2022", outfile: out, logLevel: "error", plugins: pinPlugins(TARGET), tsconfigRaw: { compilerOptions: { useDefineForClassFields: false } } });
  const asm: any = await import(`file:///${out}?t=${Date.now()}`);
  const core = await asm.createCoreLib(new Uint8Array(assetFacts().bytes), true);
  const registry = new asm.Registry({ onigLib: Promise.resolve(core.lib), loadGrammar: asm.supplyGrammars(core.grammars) });
  const grammar = await registry.loadGrammar(TARGET.scope);
  return { tokenize: (text) => tokenizeWith(grammar, asm.INITIAL, text) };
}

export const sameSpans = (a: Uint32Array, b: Uint32Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
