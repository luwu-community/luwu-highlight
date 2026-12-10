// The oracle of every check: release vscode-textmate 9.3.2 on the pinned onig.wasm, each scanner source
// prefixed (?WDS), grammars read with parseRawGrammar from the target's files.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
// @ts-ignore: the pinned UMD builds have no declaration file beside them.
import * as release from "vscode-textmate/release/main.js";
// @ts-ignore
import * as onig from "vscode-oniguruma/release/main.js";
import { supplyGrammars } from "../../packages/textmate/src/supply.ts";
import { splitLines, type CorpusFile } from "./corpus.ts";
import { ONIG_WASM, ONIG_WASM_SHA256 } from "./paths.ts";
import { TARGET, type Target } from "./targets.ts";

/** Release vscode-textmate; its INITIAL is the oracle's start state. */
export const TM: any = (release as any).default ?? release;
/** vscode-oniguruma itself, for callers that drive its scanner classes; load the wasm with onigLib first. */
export const ONIG: any = (onig as any).default ?? onig;

export interface OnigLib {
  createOnigScanner(sources: string[]): any;
  createOnigString(text: string): any;
}

let loaded: Promise<void> | null = null;
/** vscode-oniguruma on the pinned wasm, with the lexical policy prefix on every source. */
export async function onigLib(): Promise<OnigLib> {
  loaded ??= (async () => {
    const wasm = readFileSync(ONIG_WASM);
    if (createHash("sha256").update(wasm).digest("hex") !== ONIG_WASM_SHA256) throw new Error("HL_WASM_IDENTITY");
    await ONIG.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
  })();
  await loaded;
  return {
    createOnigScanner: (sources) => ONIG.createOnigScanner(sources.map((s) => `(?WDS)${s}`)),
    createOnigString: (text) => ONIG.createOnigString(text),
  };
}

/** The target's grammars as the release parses them, main first. */
export function releaseGrammars(target: Target = TARGET): any[] {
  return target.grammarTexts().map((text, i) => TM.parseRawGrammar(text, target.grammarPaths[i]));
}

/** A release registry with the target's grammars supplied, and its main grammar. */
export async function releaseGrammar(lib: OnigLib, target: Target = TARGET, theme: unknown = null): Promise<{ registry: any; grammar: any }> {
  const registry = new TM.Registry({ onigLib: Promise.resolve(lib), loadGrammar: supplyGrammars(releaseGrammars(target)) });
  if (theme) registry.setTheme(theme);
  const grammar = await registry.loadGrammar(target.scope);
  if (grammar === null) throw new Error("HL_ORACLE_GRAMMAR");
  return { registry, grammar };
}

/** The oracle grammar of the target: the release on Oniguruma. */
export async function oracleGrammar(target: Target = TARGET): Promise<any> {
  return (await releaseGrammar(await onigLib(), target)).grammar;
}

export interface TokenHash { readonly hash: string; readonly tokens: number; readonly lines: number }

/** FNV-1a over `${startIndex}:${scopes.join(" ")};` per token and "\n" per line, each file from the initial state. */
export function tokenHash(grammar: any, initial: unknown, files: readonly CorpusFile[]): TokenHash {
  let h = 2166136261, tokens = 0, lines = 0;
  const fnv = (s: string) => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } };
  for (const { text } of files) {
    let state = initial;
    for (const line of splitLines(text)) {
      const r = grammar.tokenizeLine(line, state, 0);
      state = r.ruleStack;
      tokens += r.tokens.length;
      lines++;
      for (const t of r.tokens) fnv(`${t.startIndex}:${t.scopes.join(" ")};`);
      fnv("\n");
    }
  }
  return { hash: h.toString(16), tokens, lines };
}
