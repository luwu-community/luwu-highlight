// LOAD's own worker messages, beside ENG's C5 replies, ED's host envelope and the S4 handshake. Field names never
// start with "_": the worker chunk is property-mangled (/^_[A-Za-z]/) and the page bundle is not.

export type Tier = "core" | "full";
export type ProviderKind = "javascript" | "oniguruma";

export interface Knobs {
  /** staged: core first, full after first paint. core: never accelerate. full: full engine before the first batch. */
  readonly tier: "staged" | "core" | "full";
  /** Switch every scanner to the full tier after this many scanner calls (-1: on install). */
  readonly switchAtCall: number;
}

/** Page to worker: `{ t: "config", knobs }` (bench knobs, before the document opens) and `{ t: "stats" }`. */
export type ToWorker = { readonly t: "config"; readonly knobs: Knobs } | { readonly t: "stats" };

export interface WorkerStats {
  readonly tier: Tier;
  readonly provider: ProviderKind;
  readonly coreCalls: number;
  readonly fullCalls: number;
  readonly longStrings: number;
  readonly firstFullCall: number;
  readonly coreCanary: string;
  readonly acceleratorCanary: string;
  /** Lines the engine's gate held back for the full tier. */
  readonly longLineWaits: number;
  readonly timings: Readonly<Record<string, number>>;
  /** The selector's fallback code when the Oniguruma leaf serves, else null. */
  readonly fallback: string | null;
  /** TM's full interpreter (lazy chunk) state. */
  readonly tmFull: string;
  readonly intraLine: number;
  readonly fastForwarded: number;
  /** Targets with an engine, the one looked at last first. */
  readonly targets: readonly string[];
  /** Grammars loaded, by scope name. */
  readonly grammars: readonly string[];
  /** Each served asset's full tier, the worker's own first, then the lazy file's assets once loaded. */
  readonly fullTiers: readonly ("idle" | "loading" | "ready" | "failed")[];
}

/** Worker to page, after the S4 response: `tier` when the full tier takes over, `stats` on request. */
export type FromWorker =
  | { readonly t: "tier"; readonly tier: Tier; readonly canary: string; readonly at: number }
  | { readonly t: "stats"; readonly stats: WorkerStats };
