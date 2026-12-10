// Build-time feature options.
//
// Production bakes in the defaults below. Bench and debug builds override one
// with a bundler define of __LUWU_HL_PROVIDER_<NAME>__ (true or false), so a production
// build can strip the disabled path. These are not user settings: per-engine
// choices (the 8-bit copy only in JavaScriptCore, guarded lookbehinds) are
// detected at run time (engineProbe.ts). Every combination is exact; the
// options only trade speed, bytes and checks.

declare const __LUWU_HL_PROVIDER_EIGHT_BIT_COPY__: boolean | undefined;
declare const __LUWU_HL_PROVIDER_TEXT_DECODER_COPY__: boolean | undefined;
declare const __LUWU_HL_PROVIDER_REAPPEND_NEWLINE__: boolean | undefined;
declare const __LUWU_HL_PROVIDER_SKIP_CAPTURE_RERUN__: boolean | undefined;
declare const __LUWU_HL_PROVIDER_DISPATCH__: boolean | undefined;
declare const __LUWU_HL_PROVIDER_LITERAL_STARTS_WITH__: boolean | undefined;
declare const __LUWU_HL_PROVIDER_UNFROZEN_CAPTURES__: boolean | undefined;
declare const __LUWU_HL_PROVIDER_LAZY_COMPLEX_TABLE__: boolean | undefined;
declare const __LUWU_HL_PROVIDER_LIGHT_CHECKS__: boolean | undefined;

/** Copy each owned line to an 8-bit string once, in JavaScriptCore only (P2-latin1). */
export const EIGHT_BIT_COPY: boolean =
  typeof __LUWU_HL_PROVIDER_EIGHT_BIT_COPY__ === "boolean" ? __LUWU_HL_PROVIDER_EIGHT_BIT_COPY__ : true;
/** Copy with TextEncoder/TextDecoder plus an equality guard instead of the JSON round trip (string.ts). */
export const TEXT_DECODER_COPY: boolean =
  typeof __LUWU_HL_PROVIDER_TEXT_DECODER_COPY__ === "boolean" ? __LUWU_HL_PROVIDER_TEXT_DECODER_COPY__ : false;
/** Round-trip the line without its trailing "\n" and re-append it (RB2's lead), so the copy skips the escape path. */
export const REAPPEND_NEWLINE: boolean =
  typeof __LUWU_HL_PROVIDER_REAPPEND_NEWLINE__ === "boolean" ? __LUWU_HL_PROVIDER_REAPPEND_NEWLINE__ : true;
/** Skip the capture re-run when group 1 provably spans the whole match (N2 P1). */
export const SKIP_CAPTURE_RERUN: boolean =
  typeof __LUWU_HL_PROVIDER_SKIP_CAPTURE_RERUN__ === "boolean" ? __LUWU_HL_PROVIDER_SKIP_CAPTURE_RERUN__ : true;
/** Marker-free finder plus first-code-unit buckets, start bucket first, short-gap walk (N2 P2-P5). */
export const DISPATCH: boolean =
  typeof __LUWU_HL_PROVIDER_DISPATCH__ === "boolean" ? __LUWU_HL_PROVIDER_DISPATCH__ : true;
/** One-candidate ASCII-literal buckets decided by startsWith (N2 P6); needs DISPATCH. */
export const LITERAL_STARTS_WITH: boolean =
  typeof __LUWU_HL_PROVIDER_LITERAL_STARTS_WITH__ === "boolean" ? __LUWU_HL_PROVIDER_LITERAL_STARTS_WITH__ : true;
/** Memoized captures stay unfrozen; a reused memo result gets fresh copies (B3). Off: the landed freeze. */
export const UNFROZEN_CAPTURES: boolean =
  typeof __LUWU_HL_PROVIDER_UNFROZEN_CAPTURES__ === "boolean" ? __LUWU_HL_PROVIDER_UNFROZEN_CAPTURES__ : true;
/** Complex-type scope-end table evaluated on demand from the requested start. Off: whole line at first use. */
export const LAZY_COMPLEX_TABLE: boolean =
  typeof __LUWU_HL_PROVIDER_LAZY_COMPLEX_TABLE__ === "boolean" ? __LUWU_HL_PROVIDER_LAZY_COMPLEX_TABLE__ : true;
/**
 * Drop the runtime checks the asset's SHA-256 pin already guarantees (BA,
 * confirmed by review RE2; answer 9, amendment 1 A4). The pin, the per-engine
 * compile of every pattern, the key-list binding, the canary (lexical-runtime)
 * and the engine-init marking stay either way.
 */
export const LIGHT_CHECKS: boolean =
  typeof __LUWU_HL_PROVIDER_LIGHT_CHECKS__ === "boolean" ? __LUWU_HL_PROVIDER_LIGHT_CHECKS__ : true;

/** The baked configuration, for reports and harness labels. */
export const FEATURES = /* @__PURE__ */ Object.freeze({
  eightBitCopy: EIGHT_BIT_COPY,
  textDecoderCopy: TEXT_DECODER_COPY,
  reappendNewline: REAPPEND_NEWLINE,
  skipCaptureRerun: SKIP_CAPTURE_RERUN,
  dispatch: DISPATCH,
  literalStartsWith: LITERAL_STARTS_WITH,
  unfrozenCaptures: UNFROZEN_CAPTURES,
  lazyComplexTable: LAZY_COMPLEX_TABLE,
  lightChecks: LIGHT_CHECKS,
});
