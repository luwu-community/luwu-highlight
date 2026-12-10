// Editor build options. Production bakes in the defaults;
// bench and debug builds override one with a bundler define __LUWU_HL_EDITOR_<NAME>__,
// so a production build strips the disabled path. Runtime overrides (the
// `features` option of luwuHighlighting) are honoured only in builds that set
// __LUWU_HL_EDITOR_DEBUG__ = true, and can only turn a compiled-in feature off or on
// within what the defines allow. These are not user settings, except that
// provisionalPaint and mapStale also follow luwuHighlighting's run-time guess
// option; per-browser choices (the SharedArrayBuffer call only when
// cross-origin isolated) are automatic detection inside the code.

declare const __LUWU_HL_EDITOR_DEBUG__: boolean | undefined;
declare const __LUWU_HL_EDITOR_PAGE_ENGINE__: boolean | undefined;
declare const __LUWU_HL_EDITOR_SYNC_CALL__: boolean | undefined;
declare const __LUWU_HL_EDITOR_SYNC_PARK__: boolean | undefined;
declare const __LUWU_HL_EDITOR_PROVISIONAL_PAINT__: boolean | undefined;
declare const __LUWU_HL_EDITOR_MAP_STALE__: boolean | undefined;
declare const __LUWU_HL_EDITOR_FRAME_COALESCE__: boolean | undefined;

export interface EditorFeatures {
  /**
   * Page/worker split (G2 idea A + H): a page-side tokenizer colours the edited
   * visible lines inside CodeMirror's update, from end states the worker sends
   * (state diffs). Used when the synchronous call is not available.
   */
  readonly pageEngine: boolean;
  /**
   * SharedArrayBuffer synchronous call (N4 idea 1): the update posts the edit and
   * spins up to TUNING.syncDeadlineMs on a shared reply. Used automatically only
   * when the page is cross-origin isolated. A missed deadline falls back to the
   * async reply, which is always delivered.
   */
  readonly syncCall: boolean;
  /**
   * Leave the synchronous wait while it keeps missing (TUNING.syncMissLimit in a row: a busy or single-processor
   * device, where the spin holds the processor the worker needs). Edits then take the worker's reply a frame later,
   * and a short probe in a quiet moment tries the wait again. Colours stay exact; only when they land changes.
   */
  readonly syncPark: boolean;
  /** Paint provisional (guessed-state) batches until exact ones replace them. */
  readonly provisionalPaint: boolean;
  /**
   * Edited lines with no exact answer yet keep their old spans mapped through the
   * change (one W frame of near-right colours) instead of painting plain text.
   */
  readonly mapStale: boolean;
  /**
   * Background refreshes are coalesced to one CodeMirror update per frame and
   * never run between an input and its paint (G2 F4/F5, N4 idea 8).
   */
  readonly frameCoalesce: boolean;
}

const pick = (define: boolean | undefined, fallback: boolean): boolean => (typeof define === "boolean" ? define : fallback);

export const DEBUG_BUILD: boolean = pick(typeof __LUWU_HL_EDITOR_DEBUG__ === "undefined" ? undefined : __LUWU_HL_EDITOR_DEBUG__, false);

export const FEATURES: EditorFeatures = Object.freeze({
  pageEngine: pick(typeof __LUWU_HL_EDITOR_PAGE_ENGINE__ === "undefined" ? undefined : __LUWU_HL_EDITOR_PAGE_ENGINE__, true),
  syncCall: pick(typeof __LUWU_HL_EDITOR_SYNC_CALL__ === "undefined" ? undefined : __LUWU_HL_EDITOR_SYNC_CALL__, true),
  syncPark: pick(typeof __LUWU_HL_EDITOR_SYNC_PARK__ === "undefined" ? undefined : __LUWU_HL_EDITOR_SYNC_PARK__, true),
  provisionalPaint: pick(typeof __LUWU_HL_EDITOR_PROVISIONAL_PAINT__ === "undefined" ? undefined : __LUWU_HL_EDITOR_PROVISIONAL_PAINT__, true),
  mapStale: pick(typeof __LUWU_HL_EDITOR_MAP_STALE__ === "undefined" ? undefined : __LUWU_HL_EDITOR_MAP_STALE__, true),
  frameCoalesce: pick(typeof __LUWU_HL_EDITOR_FRAME_COALESCE__ === "undefined" ? undefined : __LUWU_HL_EDITOR_FRAME_COALESCE__, true),
});

/** Runtime overrides, honoured in debug builds only (the demo and the checks). */
export function resolveFeatures(overrides?: Partial<EditorFeatures>): EditorFeatures {
  if (!overrides || !DEBUG_BUILD) return FEATURES;
  const out = {} as Record<keyof EditorFeatures, boolean>;
  for (const k of Object.keys(FEATURES) as (keyof EditorFeatures)[]) out[k] = overrides[k] ?? FEATURES[k];
  return Object.freeze(out);
}

/** Tuning constants; not switches. */
export const TUNING = Object.freeze({
  /** The synchronous call's spin deadline (N4: 16 ms, one 60 Hz frame). */
  syncDeadlineMs: 16,
  /** Sync misses in a row that park the wait (syncPark). */
  syncMissLimit: 4,
  /** A parked wait's probe: its deadline, the time without edits it waits for, and its pause, doubling from first to max. */
  syncProbeMs: 4,
  syncProbeQuietMs: 500,
  syncProbeFirstMs: 1000,
  syncProbeMaxMs: 30000,
  /** Shared reply area for the synchronous call, in 32-bit words (4 MiB). */
  syncReplyWords: 1 << 20,
  /** Most lines the update may tokenize (page engine) or wait for (sync call). */
  maxSyncLines: 200,
  /** Page engine time budget inside one update; past it the worker answers the rest. */
  pageBudgetMs: 6,
  /** Lines longer than this go to the worker (whose engine has intra-line incremental lexing). */
  pageMaxLineLength: 4096,
  /** Extra lines past the visible range that the edit's answer should cover. */
  visibleMargin: 2,
});
