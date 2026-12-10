// The exact colours of a text through an asset's own core tier and registry, line by line as packed pairs: what the
// worker and the page grammar must give for a target of that asset.
import { assetTarget } from "../../provider/build/targets.ts";
import { createCoreLib, INITIAL, Registry, supplyGrammars } from "../src/assembly";

export async function referenceLines(asset: string, scope: string, text: string): Promise<string[]> {
  const a = assetTarget(asset);
  const core = await createCoreLib(a.assetBytes(), false, a.pin());
  const registry = new Registry({ onigLib: Promise.resolve(core.lib), loadGrammar: supplyGrammars(core.grammars) } as never);
  const grammar = await registry.loadGrammar(scope) as unknown as { tokenizeLinePacked(l: string, s: unknown): { pairs: Uint32Array; endState: unknown } };
  let state: unknown = INITIAL;
  return text.split("\n").map(line => { const r = grammar.tokenizeLinePacked(line, state); state = r.endState; return Array.from(r.pairs).join(","); });
}
