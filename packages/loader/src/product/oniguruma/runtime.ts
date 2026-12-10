import type { CompiledWasmProviderInput, LexicalProviderFactory } from "@luwu/lexical-contract";
import { loadWASM } from "vscode-oniguruma";
import { createOnigurumaProvider } from "./provider";

let realm: "unclaimed" | "initializing" | "ready" | "failed" = "unclaimed";

export function createOnigurumaProviderFactory(): LexicalProviderFactory<CompiledWasmProviderInput> {
  return Object.freeze({
    async create(input: CompiledWasmProviderInput | undefined) {
      if (realm !== "unclaimed") throw new Error("S4_ONIG_REALM_ALREADY_CLAIMED");
      realm = "initializing";
      let module: WebAssembly.Module | undefined;
      let calls = 0;
      try {
        module = input?.compiledModule;
        input = undefined;
        if (!(module instanceof WebAssembly.Module)) throw new Error("S4_ONIG_MODULE");
        // An empty/non-memory module otherwise hangs the pinned glue's success callback.
        // This is a shape guard, not byte verification; the loader owns exact identity.
        if (!WebAssembly.Module.exports(module).some(entry => entry.kind === "memory")) {
          throw new Error("S4_ONIG_MODULE");
        }
        await loadWASM({
          instantiator: async imports => {
            if (++calls !== 1 || module === undefined) throw new Error("S4_ONIG_INSTANTIATOR");
            return { module, instance: await WebAssembly.instantiate(module, imports) };
          },
        });
        if (calls !== 1) throw new Error("S4_ONIG_INSTANTIATOR");
        realm = "ready";
        return createOnigurumaProvider();
      } catch (error) {
        realm = "failed";
        throw error;
      } finally {
        input = undefined;
        module = undefined;
      }
    },
  });
}
