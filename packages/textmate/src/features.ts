// Build-time switches for packages/textmate. Not user settings:
// bench and debug builds override them with bundler `define` constants (__LUWU_HL_TEXTMATE_<NAME>__), production keeps the
// defaults. Use sites read the named constants, which a minifier folds after `define`, so a disabled feature's
// code is stripped. Every combination is exact; the switches only trade speed and bytes.
declare const __LUWU_HL_TEXTMATE_SCOPE_PUSH_CACHE__: boolean | undefined;
declare const __LUWU_HL_TEXTMATE_FRAME_SCANNER_CACHE__: boolean | undefined;
declare const __LUWU_HL_TEXTMATE_MATCH_RULE_NO_FRAME__: boolean | undefined;
declare const __LUWU_HL_TEXTMATE_INCREMENTAL__: boolean | undefined;
declare const __LUWU_HL_TEXTMATE_FAST_FORWARD__: boolean | undefined;

/** N3 inline cache: one (parent node, intern key) -> child entry per rule for constant scope names. */
export const HL_SCOPE_PUSH_CACHE: boolean = typeof __LUWU_HL_TEXTMATE_SCOPE_PUSH_CACHE__ !== "undefined" ? __LUWU_HL_TEXTMATE_SCOPE_PUSH_CACHE__ : true;
/** N3 inline cache: compiled scanner per hash-consed frame and (\A, \G) variant. */
export const HL_FRAME_SCANNER_CACHE: boolean = typeof __LUWU_HL_TEXTMATE_FRAME_SCANNER_CACHE__ !== "undefined" ? __LUWU_HL_TEXTMATE_FRAME_SCANNER_CACHE__ : true;
/** N3 core edit 3: match rules without retokenized captures push no transient frame. */
export const HL_MATCH_RULE_NO_FRAME: boolean = typeof __LUWU_HL_TEXTMATE_MATCH_RULE_NO_FRAME__ !== "undefined" ? __LUWU_HL_TEXTMATE_MATCH_RULE_NO_FRAME__ : true;
/** S3: retokenizeLineEdited reuses the record; off means every edit retokenizes the whole line (and reach.ts is not needed for it). */
export const HL_INCREMENTAL: boolean = typeof __LUWU_HL_TEXTMATE_INCREMENTAL__ !== "undefined" ? __LUWU_HL_TEXTMATE_INCREMENTAL__ : true;
/** N1: fastForwardTriggers derives trigger sets; off means it always returns null. */
export const HL_FAST_FORWARD: boolean = typeof __LUWU_HL_TEXTMATE_FAST_FORWARD__ !== "undefined" ? __LUWU_HL_TEXTMATE_FAST_FORWARD__ : true;

/** The same values as one frozen object, for reporting. */
export const HL_FEATURES = Object.freeze({
	scopePushCache: HL_SCOPE_PUSH_CACHE,
	frameScannerCache: HL_FRAME_SCANNER_CACHE,
	matchRuleNoFrame: HL_MATCH_RULE_NO_FRAME,
	incremental: HL_INCREMENTAL,
	fastForward: HL_FAST_FORWARD,
});

export type HlFeatureName = keyof typeof HL_FEATURES;
