// LOAD feature options (plan "Feature options"): named build-time options with
// production defaults. Bench and debug builds override each with a bundler
// define `__LUWU_HL_LOADER_<NAME>__`; tools/build.ts defines every one, so the
// minifier folds each to a literal and drops the code a disabled option guards.
// Each option is its own top-level const (import * as features): the minifier inlines
// those, while reads of an object property survive (measured: terser kept them).
// URL knobs (src/page/knobs.ts) exist only because the scoreboard must run the
// production artifact with the cached rows on and off (amendment 1 A11).

declare const __LUWU_HL_LOADER_STAGED_CORE__: unknown;
declare const __LUWU_HL_LOADER_ACCELERATE__: unknown;
declare const __LUWU_HL_LOADER_LONG_LINE_CHARS__: unknown;
declare const __LUWU_HL_LOADER_ACCELERATOR_CANARY__: unknown;
declare const __LUWU_HL_LOADER_PRERENDER__: unknown;
declare const __LUWU_HL_LOADER_PERSISTED_CACHE__: unknown;
declare const __LUWU_HL_LOADER_MODULEPRELOAD__: unknown;
declare const __LUWU_HL_LOADER_COMPILE_HINTS__: unknown;
declare const __LUWU_HL_LOADER_OVERLAP_DIGEST__: unknown;
declare const __LUWU_HL_LOADER_BENCH_KNOBS__: unknown;

/** Production defaults; tools/build.ts turns these into the defines. */
export const featureDefaults = {
  /** Paint first with the minimal exact core, hand over to the full engine later (G1-b). */
  stagedCore: true,
  /** Load the accelerator tier (full engine) after the first batch is posted. */
  accelerate: true,
  /** Lines this long go to the full engine; the worker waits for it (RD2 claim 2). 2,000 is where the harness corpora stop, so the core was never gated past it. */
  longLineChars: 2000,
  /** Run the product canary on the accelerator before it serves (RD2 claim 2). */
  acceleratorCanary: true,
  /** Paint the build-time highlighted default buffer before the engine is ready (G1-f). */
  prerender: true,
  /** Persisted exact paint cache in IndexedDB (N5); a labelled cached row (A11). */
  persistedCache: true,
  /** `<link rel=modulepreload>` for the worker chunk next to the inline head script (S2 I1). */
  modulepreload: true,
  /** `//# allFunctionsCalledOnLoad` post-minify banner on the worker chunk (S2 I3; V8 only). */
  compileHints: true,
  /** Digest asset G while it is parsed and compiled; nothing parsed is used before the hash matches (RD2 claim 4). */
  overlapDigest: true,
  /** Read the scoreboard URL knobs cache, prerender, tier, switchAt, doc. */
  benchKnobs: true,
} as const;

export const stagedCore: boolean = typeof __LUWU_HL_LOADER_STAGED_CORE__ === "boolean" ? (__LUWU_HL_LOADER_STAGED_CORE__ as boolean) : featureDefaults.stagedCore;
export const accelerate: boolean = typeof __LUWU_HL_LOADER_ACCELERATE__ === "boolean" ? (__LUWU_HL_LOADER_ACCELERATE__ as boolean) : featureDefaults.accelerate;
export const longLineChars: number = typeof __LUWU_HL_LOADER_LONG_LINE_CHARS__ === "number" ? (__LUWU_HL_LOADER_LONG_LINE_CHARS__ as number) : featureDefaults.longLineChars;
export const acceleratorCanary: boolean = typeof __LUWU_HL_LOADER_ACCELERATOR_CANARY__ === "boolean" ? (__LUWU_HL_LOADER_ACCELERATOR_CANARY__ as boolean) : featureDefaults.acceleratorCanary;
export const prerender: boolean = typeof __LUWU_HL_LOADER_PRERENDER__ === "boolean" ? (__LUWU_HL_LOADER_PRERENDER__ as boolean) : featureDefaults.prerender;
export const persistedCache: boolean = typeof __LUWU_HL_LOADER_PERSISTED_CACHE__ === "boolean" ? (__LUWU_HL_LOADER_PERSISTED_CACHE__ as boolean) : featureDefaults.persistedCache;
export const modulepreload: boolean = typeof __LUWU_HL_LOADER_MODULEPRELOAD__ === "boolean" ? (__LUWU_HL_LOADER_MODULEPRELOAD__ as boolean) : featureDefaults.modulepreload;
export const compileHints: boolean = typeof __LUWU_HL_LOADER_COMPILE_HINTS__ === "boolean" ? (__LUWU_HL_LOADER_COMPILE_HINTS__ as boolean) : featureDefaults.compileHints;
export const overlapDigest: boolean = typeof __LUWU_HL_LOADER_OVERLAP_DIGEST__ === "boolean" ? (__LUWU_HL_LOADER_OVERLAP_DIGEST__ as boolean) : featureDefaults.overlapDigest;
export const benchKnobs: boolean = typeof __LUWU_HL_LOADER_BENCH_KNOBS__ === "boolean" ? (__LUWU_HL_LOADER_BENCH_KNOBS__ as boolean) : featureDefaults.benchKnobs;

export type FeatureName = keyof typeof featureDefaults;
/** `stagedCore` -> `__LUWU_HL_LOADER_STAGED_CORE__`. */
export const defineName = (name: FeatureName): string => `__LUWU_HL_LOADER_${name.replace(/[A-Z]/g, c => `_${c}`).toUpperCase()}__`;

/** Site options: deployment choices for `_headers`, not runtime code. */
export interface SiteOptions {
  /** COOP same-origin + COEP require-corp (+ CORP on assets). Enables ED's SharedArrayBuffer fast path; breaks cross-origin embeds of the site. */
  readonly crossOriginIsolation: boolean;
}
export const defaultSiteOptions: SiteOptions = { crossOriginIsolation: true };
