// Engine build options. Production bakes in the defaults;
// bench and debug builds override one with a bundler define __LUWU_HL_ENGINE_<NAME>__.
// A define of false compiles the feature out (the HAS_* constants guard the
// code that carries bytes: provisional paint, the warm-up text, state tables).
// Tests pass runtime overrides to the DocumentEngine constructor; an override
// can switch any compiled-in feature on or off.

declare const __LUWU_HL_ENGINE_LINE_CACHE__: boolean | undefined;
declare const __LUWU_HL_ENGINE_FAST_FORWARD__: boolean | undefined;
declare const __LUWU_HL_ENGINE_READOPT__: boolean | undefined;
declare const __LUWU_HL_ENGINE_INTRA_LINE__: boolean | undefined;
declare const __LUWU_HL_ENGINE_LINE_SLICING__: boolean | undefined;
declare const __LUWU_HL_ENGINE_STATES_ONLY__: boolean | undefined;
declare const __LUWU_HL_ENGINE_WARMUP__: boolean | undefined;
declare const __LUWU_HL_ENGINE_PROVISIONAL__: boolean | undefined;
declare const __LUWU_HL_ENGINE_STATE_DIFFS__: boolean | undefined;

export interface Features {
  /** Content-keyed line cache, (entering state id, line text) -> record (round 1 #8). */
  readonly lineCache: boolean;
  /** Settle trigger-free lines in pass-through states without the tokenizer (N1-a). */
  readonly fastForward: boolean;
  /** Re-adopt a line's superseded record when its text and entering state match again (N1-b). */
  readonly readopt: boolean;
  /** Retokenize long edited lines from their recorded iterations (S3). */
  readonly intraLine: boolean;
  /** Resume huge lines across slices when the grammar offers tokenizeLineSliced. */
  readonly lineSlicing: boolean;
  /** States only for lines above the viewport; spans filled on demand and after settle (N1-c, N3). */
  readonly statesOnly: boolean;
  /** Tokenize a fixed text once at idle after the first paint, then discard it (N5). */
  readonly warmup: boolean;
  /** Paint deep viewports from a guessed root state, always corrected to exact (round 1 #10). */
  readonly provisional: boolean;
  /** Post `states` tables when a document asks for them (G2 idea H, N4 F8). */
  readonly stateDiffs: boolean;
}

const pick = (define: boolean | undefined, fallback: boolean): boolean => (typeof define === "boolean" ? define : fallback);

export const FEATURES: Features = Object.freeze({
  lineCache: pick(typeof __LUWU_HL_ENGINE_LINE_CACHE__ === "undefined" ? undefined : __LUWU_HL_ENGINE_LINE_CACHE__, true),
  fastForward: pick(typeof __LUWU_HL_ENGINE_FAST_FORWARD__ === "undefined" ? undefined : __LUWU_HL_ENGINE_FAST_FORWARD__, true),
  readopt: pick(typeof __LUWU_HL_ENGINE_READOPT__ === "undefined" ? undefined : __LUWU_HL_ENGINE_READOPT__, true),
  intraLine: pick(typeof __LUWU_HL_ENGINE_INTRA_LINE__ === "undefined" ? undefined : __LUWU_HL_ENGINE_INTRA_LINE__, true),
  lineSlicing: pick(typeof __LUWU_HL_ENGINE_LINE_SLICING__ === "undefined" ? undefined : __LUWU_HL_ENGINE_LINE_SLICING__, true),
  statesOnly: pick(typeof __LUWU_HL_ENGINE_STATES_ONLY__ === "undefined" ? undefined : __LUWU_HL_ENGINE_STATES_ONLY__, true),
  warmup: pick(typeof __LUWU_HL_ENGINE_WARMUP__ === "undefined" ? undefined : __LUWU_HL_ENGINE_WARMUP__, true),
  provisional: pick(typeof __LUWU_HL_ENGINE_PROVISIONAL__ === "undefined" ? undefined : __LUWU_HL_ENGINE_PROVISIONAL__, true),
  stateDiffs: pick(typeof __LUWU_HL_ENGINE_STATE_DIFFS__ === "undefined" ? undefined : __LUWU_HL_ENGINE_STATE_DIFFS__, true),
});

/** Every feature off: plain exact incremental retokenization (report 16's algorithm). */
export const NO_FEATURES: Features = Object.freeze({
  lineCache: false, fastForward: false, readopt: false, intraLine: false, lineSlicing: false,
  statesOnly: false, warmup: false, provisional: false, stateDiffs: false,
});

const kept = (define: boolean | undefined): boolean => define !== false;

/** False only when a define compiled the feature out; constant after define substitution. */
export const HAS_PROVISIONAL: boolean = typeof __LUWU_HL_ENGINE_PROVISIONAL__ === "undefined" || __LUWU_HL_ENGINE_PROVISIONAL__ !== false;
export const HAS_WARMUP: boolean = typeof __LUWU_HL_ENGINE_WARMUP__ === "undefined" || __LUWU_HL_ENGINE_WARMUP__ !== false;
export const HAS_STATE_DIFFS: boolean = typeof __LUWU_HL_ENGINE_STATE_DIFFS__ === "undefined" || __LUWU_HL_ENGINE_STATE_DIFFS__ !== false;

const COMPILED: Features = Object.freeze({
  lineCache: kept(typeof __LUWU_HL_ENGINE_LINE_CACHE__ === "undefined" ? undefined : __LUWU_HL_ENGINE_LINE_CACHE__),
  fastForward: kept(typeof __LUWU_HL_ENGINE_FAST_FORWARD__ === "undefined" ? undefined : __LUWU_HL_ENGINE_FAST_FORWARD__),
  readopt: kept(typeof __LUWU_HL_ENGINE_READOPT__ === "undefined" ? undefined : __LUWU_HL_ENGINE_READOPT__),
  intraLine: kept(typeof __LUWU_HL_ENGINE_INTRA_LINE__ === "undefined" ? undefined : __LUWU_HL_ENGINE_INTRA_LINE__),
  lineSlicing: kept(typeof __LUWU_HL_ENGINE_LINE_SLICING__ === "undefined" ? undefined : __LUWU_HL_ENGINE_LINE_SLICING__),
  statesOnly: kept(typeof __LUWU_HL_ENGINE_STATES_ONLY__ === "undefined" ? undefined : __LUWU_HL_ENGINE_STATES_ONLY__),
  warmup: HAS_WARMUP,
  provisional: HAS_PROVISIONAL,
  stateDiffs: HAS_STATE_DIFFS,
});

/** Runtime overrides on top of the baked options; a feature compiled out by a define stays out. */
export function resolveFeatures(overrides?: Partial<Features>): Features {
  if (!overrides) return FEATURES;
  const out = {} as Record<keyof Features, boolean>;
  for (const k of Object.keys(FEATURES) as (keyof Features)[]) out[k] = COMPILED[k] && (overrides[k] ?? FEATURES[k]);
  return Object.freeze(out);
}

/** Tuning constants; not switches. */
export type Tuning = { readonly [K in keyof typeof TUNING]: number };

export const TUNING = Object.freeze({
  /** Lines at least this long are tokenized with an iteration record for intra-line retokenization. */
  recordMinLength: 1024,
  /** Longer lines are never recorded. 2^18 covers both 240k corpus lines; TM's record costs 1.2-1.7 plain tokenizes at any length (coordinator ruling 2026-10-03). */
  recordMaxLength: 262144,
  /** Byte budget for every live iteration record of one engine (16 MiB); least-recently-edited lines lose theirs first. */
  recordBudgetBytes: 16 * 1024 * 1024,
  /** Floor for a record's size estimate, bytes per code unit (TM observed about 17 on real code, up to 50 on dense synthetic lines). */
  recordBytesPerUnit: 17,
  /** Bookkeeping bound on lines tracked as "under edit" (the byte budget is the real limit). */
  maxEditingLines: 256,
  /** Distinct state ids kept in the state tables before they are reset (TM ids also count transient frames). */
  stateTableCap: 4096,
  /** Lines at least this long are tokenized in resumable slices when the grammar supports it. */
  sliceMinLength: 4096,
  /** Lines above vpFrom - statesOnlyMargin get states only. */
  statesOnlyMargin: 64,
  /** Background slice length, ms. */
  sliceMs: 4,
  /** Lines per background batch. */
  batchLines: 1000,
  /** Line cache bounds. */
  cacheMaxEntries: 65536,
  cacheMaxLineLength: 4096,
  /** Provisional paint only when the exact frontier is this far above the viewport. */
  provisionalMinGap: 200,
  /** How far up to look for a statement start to guess from. */
  provisionalScanLines: 200,
  /** How far up to look for an unclosed long bracket before trusting a guess. */
  provisionalBracketScanLines: 4000,
});
