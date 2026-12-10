import type { LexicalProvider, ProviderIdentity } from "@luwu/lexical-contract";
import { Registry, type IRawTheme } from "vscode-textmate";
import { probeLexicalProvider, type LexicalCanaryAuthority } from "./canary";
import { LexicalStartupFailure } from "./failure";
import { toTextMateOnigLib } from "./textMateAdapter";

export interface RegistryEpochOptions {
  readonly canary: LexicalCanaryAuthority;
  readonly theme?: IRawTheme;
}
export interface RegistryEpoch {
  readonly identity: ProviderIdentity;
  readonly status: "ready" | "disposed";
  dispose(): void;
}
/** Only a clean semantic canary mismatch reports S4_CANARY_MISMATCH. Any failed
 * cleanup, including canary temporaries, reports S4_REGISTRY_CLEANUP instead. */
export type RegistryEpochFailureCode = "S4_CANARY_MISMATCH" | "S4_REGISTRY_INIT" | "S4_REGISTRY_CLEANUP";
interface OwnedState {
  disposed: boolean;
  registry: Registry | null;
  provider: LexicalProvider | null;
}

/** Number of failed top-level cleanup attempts (registry, provider). */
function release(state: OwnedState): number {
  if (state.disposed) return 0;
  state.disposed = true;
  const registry = state.registry, provider = state.provider;
  state.registry = null;
  state.provider = null;
  let failures = 0;
  try {
    try { registry?.dispose(); } catch { failures++; }
  } finally {
    try { provider?.dispose(); } catch { failures++; }
  }
  return failures;
}

// Separate scope: retained facade closures cannot retain constructor options or
// its original provider argument after the owned references have been cleared.
function facade(identity: ProviderIdentity, state: OwnedState): RegistryEpoch {
  return Object.freeze({
    identity,
    get status(): RegistryEpoch["status"] { return state.disposed ? "disposed" : "ready"; },
    dispose() {
      if (release(state) !== 0) throw new LexicalStartupFailure("S4_REGISTRY_CLEANUP");
    },
  });
}

/** Package-internal. Takes exclusive provider ownership on entry and never throws:
 * the result is a ready epoch or a code chosen by the phase that failed, so no
 * thrown value (forged, owned, or hostile) can choose the classification. */
export function openRegistryEpoch(provider: LexicalProvider, options: RegistryEpochOptions): RegistryEpoch | RegistryEpochFailureCode {
  const state: OwnedState = { disposed: false, registry: null, provider };
  let code: RegistryEpochFailureCode = "S4_REGISTRY_INIT";
  try {
    const outcome = probeLexicalProvider(provider, options.canary);
    if (outcome === "passed") {
      const identity = provider.identity;
      const theme = options.theme;
      state.registry = new Registry({
        onigLib: Promise.resolve(toTextMateOnigLib(provider)),
        loadGrammar: async () => null,
        ...(theme === undefined ? {} : { theme }),
      });
      return facade(identity, state);
    }
    code = outcome === "mismatch" ? "S4_CANARY_MISMATCH" : "S4_REGISTRY_CLEANUP";
  } catch { /* Options or Registry construction: remains S4_REGISTRY_INIT. */ }
  return release(state) === 0 ? code : "S4_REGISTRY_CLEANUP";
}

/** Takes exclusive provider ownership immediately, including all failure paths. */
export function createRegistryEpoch(provider: LexicalProvider, options: RegistryEpochOptions): RegistryEpoch {
  const result = openRegistryEpoch(provider, options);
  if (typeof result === "string") throw new LexicalStartupFailure(result);
  return result;
}
