// Demo worker entry: ENG's DocumentEngine on the combined stack (TM's grammar,
// PROV's provider on asset G) behind the editor's worker host, which adds the
// SharedArrayBuffer reply path.
import { DocumentEngine } from "@luwu/highlight-engine/engine";
import { adaptTextmateGrammar } from "@luwu/highlight-engine/textmateAdapter";
import { hostDocumentEngine } from "../src/engineHost.ts";
import { startWorkerHost, type HostScope } from "../src/workerHost.ts";
import { loadCombinedGrammar } from "./providerGrammar.ts";

const base = new URL("./", self.location.href).href;
startWorkerHost(self as unknown as HostScope, async (sink, opts) => {
  const { grammar, INITIAL, roles } = await loadCombinedGrammar(base);
  const g = adaptTextmateGrammar(grammar as never, INITIAL, { identity: `luwu-tm+provider-asset-g/${roles}` });
  const engine = new DocumentEngine(g, { sink, postTask: null, features: { provisional: opts.provisional } });
  return { engine: hostDocumentEngine(engine), identity: g.identity };
});
