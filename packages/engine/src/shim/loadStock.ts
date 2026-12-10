// Builds the stock-vscode-textmate shim from a grammar text and an onig lib.
// The caller supplies the vscode-textmate module, so no path is baked in here.
import type { EngineGrammar } from "../grammar.ts";
import type { ScopedToken } from "../pack.ts";
import { classify, ROLE_CLASSIFIER_VERSION } from "@luwu/highlight-textmate/roles";
import { supplyGrammars } from "@luwu/highlight-textmate/supply";
import { createStockShim, type StockTextmate } from "./stockTextmate.ts";

export interface StockModule extends StockTextmate {
  parseRawGrammar(content: string, filePath?: string): { scopeName: string };
  Registry: new (opts: { onigLib: Promise<unknown>; loadGrammar(scope: string): Promise<unknown> }) => {
    loadGrammar(scope: string): Promise<unknown>;
  };
}

export type StockShim = EngineGrammar & {
  tokenizeLine(line: string, state: object): { tokens: ScopedToken[]; endState: object };
  readonly distinctStates: number;
  readonly raw: unknown;
};

/** The grammars' texts, the main one first; the registry asks for the others when the main grammar includes them. */
export async function loadStockGrammar(tm: StockModule, grammarTexts: readonly string[], onigLib: unknown, engineLabel: string): Promise<StockShim> {
  const raws = grammarTexts.map(text => tm.parseRawGrammar(text, "grammar.json"));
  const registry = new tm.Registry({ onigLib: Promise.resolve(onigLib), loadGrammar: supplyGrammars(raws) });
  const grammar = await registry.loadGrammar(raws[0]!.scopeName);
  if (grammar === null) throw new Error("ENG_GRAMMAR_LOAD");
  return createStockShim(tm, grammar as Parameters<typeof createStockShim>[1], {
    classify,
    identity: `stock-vscode-textmate-9.3.2/${engineLabel}/${ROLE_CLASSIFIER_VERSION}`,
  });
}
