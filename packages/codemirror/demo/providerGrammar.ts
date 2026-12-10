// Demo grammar wiring for the worker and the page engine: the fork on the provider with asset G.
import type { OnigLib } from "../src/shim/textmate.ts";

interface Provider {
  createOnigString(s: string): unknown;
  createOnigScanner(sources: string[]): { findNextMatchSync(s: unknown, start: number, opts: number): unknown; dispose(): void };
}

/** The fork on the provider with asset G (the provider's verified grammars inside it). */
export async function loadCombinedGrammar(base: string) {
  const [prov, tm] = await Promise.all([import("@luwu/highlight-provider"), import("@luwu/highlight-textmate")]);
  const bytes = new Uint8Array(await fetch(`${base}data/asset-g.json`).then(r => r.arrayBuffer()));
  const provider = (await prov.createSealedJsProviderFactory().create({ artifactBytes: bytes })) as unknown as Provider;
  const raws = prov.providerGrammars(provider as never) as readonly { scopeName: string }[];
  const lib: OnigLib = {
    createOnigString: (s) => provider.createOnigString(s),
    createOnigScanner: (sources) => {
      const sc = provider.createOnigScanner(sources);
      return { findNextMatchSync: (s: unknown, start: number, opts: number) => sc.findNextMatchSync(s, start, opts), dispose: () => sc.dispose() };
    },
  };
  const reg = new tm.Registry({ onigLib: Promise.resolve(lib), loadGrammar: tm.supplyGrammars(raws) } as never);
  const grammar = await reg.loadGrammar(raws[0]!.scopeName);
  if (!grammar) throw new Error("ED_DEMO_TM_GRAMMAR");
  return { grammar, INITIAL: tm.INITIAL as object, roles: tm.ROLE_CLASSIFIER_VERSION as string };
}
