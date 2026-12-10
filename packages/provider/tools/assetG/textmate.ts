// Release vscode-textmate 9.3.2 and pinned vscode-oniguruma 2.0.1: the oracle
// and the authority on which sources a grammar set can hand a scanner.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";

const require = createRequire(import.meta.url);

/** The oracle's onig.wasm, as pinned by the exactness checks. */
export const ONIG_WASM_SHA256 = "76ebc1f0d87b2e7449a45ff3cd1a1546a9f05f54bdac44ee03e8a2b8348897be";
/** vscode-textmate's scanner prefix for the Luwu lexical policy: ASCII \w, \d, \s and word boundaries. */
export const ONIG_PREFIX = "(?WDS)";

export interface OnigCapture { readonly start: number; readonly end: number; readonly length: number }
export interface OnigMatch { readonly index: number; readonly captureIndices: readonly OnigCapture[] }
export interface OnigScanner { findNextMatchSync(string: OnigString, start: number, options?: number): OnigMatch | null; dispose(): void }
export interface OnigString { readonly content: string; dispose(): void }
export interface OnigLib { createOnigScanner(sources: string[]): OnigScanner; createOnigString(text: string): OnigString }

interface RegExpSourceLike {
  readonly source: string;
  readonly hasAnchor: boolean;
  readonly hasBackReferences: boolean;
  resolveAnchors(allowA: boolean, allowG: boolean): string;
}
interface RuleLike {
  readonly _match?: RegExpSourceLike;
  readonly _begin?: RegExpSourceLike;
  readonly _end?: RegExpSourceLike;
  readonly _while?: RegExpSourceLike;
  readonly endHasBackReferences?: boolean;
  readonly whileHasBackReferences?: boolean;
}
interface GrammarLike {
  tokenizeLine(line: string, state: unknown): unknown;
  readonly _ruleId2desc: readonly (RuleLike | null)[];
}
interface Vtm {
  parseRawGrammar(content: string, filePath: string): unknown;
  Registry: new (options: { onigLib: Promise<OnigLib>; loadGrammar(scope: string): Promise<unknown> }) => {
    loadGrammar(scope: string): Promise<GrammarLike | null>;
    dispose(): void;
  };
}
interface Onig {
  loadWASM(data: ArrayBuffer): Promise<void>;
  createOnigScanner(sources: string[]): OnigScanner;
  createOnigString(text: string): OnigString;
}

const vtm = require("vscode-textmate") as Vtm;
const onig = require("vscode-oniguruma") as Onig;

export const parseRawGrammar = (content: string, path: string): unknown => vtm.parseRawGrammar(content, path);

/** Installed version of a dependency, read from its own package.json. */
export function packageVersion(name: string): string {
  let dir = dirname(require.resolve(name));
  for (;;) {
    try {
      const json = JSON.parse(readFileSync(`${dir}/package.json`, "utf8")) as { name?: string; version?: string };
      if (json.name === name && typeof json.version === "string") return json.version;
    } catch { /* Keep walking up. */ }
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`no package.json for ${name}`);
    dir = parent;
  }
}

let loaded: Promise<OnigLib> | null = null;

/** vscode-oniguruma with the pinned wasm; sources get the policy prefix, as the oracle does. */
export function onigLib(): Promise<OnigLib> {
  loaded ??= (async () => {
    const wasm = readFileSync(`${dirname(require.resolve("vscode-oniguruma"))}/onig.wasm`);
    const digest = createHash("sha256").update(wasm).digest("hex");
    if (digest !== ONIG_WASM_SHA256) throw new Error(`onig.wasm ${digest}, expected ${ONIG_WASM_SHA256}`);
    await onig.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer);
    return {
      createOnigScanner: (sources: string[]) => onig.createOnigScanner(sources.map((source) => `${ONIG_PREFIX}${source}`)),
      createOnigString: (text: string) => onig.createOnigString(text),
    };
  })();
  return loaded;
}

/** A begin/end or begin/while rule whose end source refers to the begin's captures. */
export interface DynamicRule {
  readonly begin: string;
  readonly end: string;
  readonly component: "end" | "while";
}

export interface SourceInventory {
  /** Every source a scanner can receive verbatim, anchor variants included. */
  readonly static: ReadonlySet<string>;
  /** Raw back-referencing end and while sources (with anchor variants), resolved per line at run time. */
  readonly dynamic: ReadonlyMap<string, readonly DynamicRule[]>;
  readonly rules: number;
}

function variants(source: RegExpSourceLike): string[] {
  if (!source.hasAnchor) return [source.source];
  return [
    source.resolveAnchors(false, false), source.resolveAnchors(false, true),
    source.resolveAnchors(true, false), source.resolveAnchors(true, true),
  ];
}

/**
 * Loads the set into release vscode-textmate and lists the sources of every
 * rule it creates. Compiling a grammar's root rule creates every rule reachable
 * from it, across included grammars, so loading each grammar a page starts
 * from gives the closure vscode-textmate can ever scan, read from its own
 * RegExpSource objects (the \z rewrite, the ￿ stand-in for a missing end,
 * anchors). Internal fields of 9.3.2.
 */
export async function sourceInventory(grammars: readonly Record<string, unknown>[], roots: readonly string[]): Promise<SourceInventory> {
  const byScope = new Map(grammars.map((g) => [g.scopeName as string, g]));
  const registry = new vtm.Registry({ onigLib: onigLib(), loadGrammar: async (scope) => byScope.get(scope) ?? null });
  try {
    const staticSources = new Set<string>();
    const dynamic = new Map<string, DynamicRule[]>();
    let rules = 0;
    for (const scope of roots) {
      const grammar = await registry.loadGrammar(scope);
      if (grammar === null) throw new Error(`${scope} did not load`);
      grammar.tokenizeLine("", null);
      for (const rule of grammar._ruleId2desc) {
        if (rule === null || rule === undefined) continue;
        rules += 1;
        if (rule._match !== undefined) for (const s of variants(rule._match)) staticSources.add(s);
        if (rule._begin !== undefined) for (const s of variants(rule._begin)) staticSources.add(s);
        for (const component of ["end", "while"] as const) {
          const source = component === "end" ? rule._end : rule._while;
          if (source === undefined) continue;
          const resolvedPerLine = component === "end" ? rule.endHasBackReferences === true : rule.whileHasBackReferences === true;
          for (const s of variants(source)) {
            if (!resolvedPerLine) { staticSources.add(s); continue; }
            const list = dynamic.get(s) ?? [];
            list.push({ begin: rule._begin!.source, end: source.source, component });
            dynamic.set(s, list);
          }
        }
      }
    }
    if (rules === 0) throw new Error("no rules were created");
    return { static: staticSources, dynamic, rules };
  } finally {
    registry.dispose();
  }
}
