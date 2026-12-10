// Lazy page chunk: the page engine's grammar for the split topology, TM's core interpreter on PROV's provider over
// asset G (an HTTP cache hit after the worker's fetch). The product canary runs first; a failure leaves the worker
// answering alone. One provider and registry per asset serve its targets; a target's grammar loads on first use. A
// lazy target's grammar comes from the lazy file, read after the first asset's canary passed, since the canary's
// sources are Luau. A failed load is forgotten, so the next call loads again.
import { INITIAL, Registry, supplyGrammars } from "@luwu/highlight-textmate/core";
import { createSealedJsProviderFactory, providerGrammars } from "@luwu/highlight-provider/index";
import type { AssetPin } from "@luwu/highlight-provider/artifact";
import { toTextMateOnigLib } from "@luwu/highlight-provider/textMateAdapter";
import { pageGrammarFromTm } from "@luwu/highlight-codemirror/tmPageGrammar";
import type { PageGrammar } from "@luwu/highlight-engine/page";
import { currentLuwuCanary, probeLexicalProvider } from "../worker/canary";
import { readLazyFile } from "../lazyFile";

interface Loaded { readonly main: string; readonly byScope: ReadonlyMap<string, Registry> }
const loaded = new Map<string, Promise<Loaded>>();

/** One load per URL while it is pending or after it succeeded; a failure is forgotten. */
function once(url: string, make: () => Promise<Loaded>): Promise<Loaded> {
  let p = loaded.get(url);
  if (p === undefined) {
    const loading = make();
    loaded.set(url, loading);
    loading.catch(() => { if (loaded.get(url) === loading) loaded.delete(url); });
    p = loading;
  }
  return p;
}

/** An asset's provider and registry, its grammars by scope, the main one first. */
async function serve(bytes: Uint8Array, pin: AssetPin, byScope: Map<string, Registry>, canary: boolean): Promise<string> {
  const provider = await createSealedJsProviderFactory(pin).create({ artifactBytes: bytes });
  if (canary && probeLexicalProvider(provider as never, currentLuwuCanary) !== "passed") throw new Error("S4_CANARY_MISMATCH");
  const raws = providerGrammars(provider as never) as readonly { scopeName: string }[];
  const registry = new Registry({ onigLib: Promise.resolve(toTextMateOnigLib(provider as never)), loadGrammar: supplyGrammars(raws) } as never);
  for (const r of raws) byScope.set(r.scopeName, registry);
  return raws[0]!.scopeName;
}

async function fetchBytes(url: string, code: string): Promise<Uint8Array> {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) throw new Error(`${code} ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

const loadAsset = (assetUrl: string, pin: AssetPin): Promise<Loaded> => once(assetUrl, async () => {
  const byScope = new Map<string, Registry>();
  return { main: await serve(await fetchBytes(assetUrl, "HL_PAGE_ASSET"), pin, byScope, true), byScope };
});

async function grammarOf({ main, byScope }: Loaded, target: string, from: string): Promise<PageGrammar> {
  const scope = target === "" ? main : `source.${target}`;
  const registry = byScope.get(scope);
  if (registry === undefined) throw new Error(`ENG_NO_TARGET ${from} has no grammar ${scope}`);
  const grammar = await registry.loadGrammar(scope);
  if (grammar === null) throw new Error("HL_PAGE_GRAMMAR");
  return pageGrammarFromTm(grammar as never, INITIAL as object);
}

/** The page grammar of a target of the asset at assetUrl ("" for its main grammar), named as the worker names it: "luau" is source.luau. */
export async function loadPageGrammar(assetUrl: string, pin: AssetPin, target = ""): Promise<PageGrammar> {
  return grammarOf(await loadAsset(assetUrl, pin), target, "asset G");
}

/** The page grammar of a lazy target, from the lazy file at lazyUrl, once the first asset at assetUrl passed the canary. */
export async function loadLazyPageGrammar(assetUrl: string, pin: AssetPin, lazyUrl: string, sha256: string, target: string): Promise<PageGrammar> {
  await loadAsset(assetUrl, pin);
  const lazy = await once(lazyUrl, async () => {
    const byScope = new Map<string, Registry>();
    for (const e of await readLazyFile(await fetchBytes(lazyUrl, "HL_LAZY_FETCH"), sha256)) await serve(e.bytes, e.pin, byScope, false);
    return { main: "", byScope };
  });
  return grammarOf(lazy, target, "the lazy file");
}
