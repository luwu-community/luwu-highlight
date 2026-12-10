const CODES = [
  "S4_AUTHORITY_INVALID", "S4_POLICY_UNSUPPORTED", "S4_ASSET_ORIGIN", "S4_ASSET_URL",
  "S4_FETCH_FAILED", "S4_ABORTED", "S4_RESPONSE_OPAQUE", "S4_RESPONSE_STATUS",
  "S4_RESPONSE_MIME", "S4_RESPONSE_BODY", "S4_CONTENT_LENGTH", "S4_ASSET_OVERSIZE",
  "S4_ASSET_TRUNCATED", "S4_ASSET_EXTRA_BYTES", "S4_ASSET_READ", "S4_DIGEST_FAILED",
  "S4_DIGEST_MISMATCH", "S4_WASM_COMPILE", "S4_IMPORT_FAILED", "S4_PROVIDER_INIT",
  "S4_CANARY_MISMATCH", "S4_SELECTION_CONFLICT", "S4_STALE_EPOCH", "S4_TIMEOUT",
  "S4_DISPOSED", "S4_REGISTRY_INIT", "S4_REGISTRY_CLEANUP", "S4_MATCHER_FAULT",
  "S4_JS_CAPABILITY_UNAVAILABLE", "S4_JS_MODULE_IMPORT_FAILED", "S4_JS_ENGINE_INIT_FAILED",
  "S4_SELECTOR_DISPOSED", "S4_WORKER_FAILED",
] as const;
export type LexicalStartupFailureCode = typeof CODES[number];
const permitted = new Set<unknown>(CODES);
const owned = new WeakSet<object>();

/** Finite phase code only: no cause, stack, source, URL, or response content. */
export class LexicalStartupFailure extends Error {
  readonly code: LexicalStartupFailureCode;
  constructor(code: LexicalStartupFailureCode) {
    const safeCode = permitted.has(code) ? code : "S4_AUTHORITY_INVALID";
    super(safeCode);
    this.name = "LexicalStartupFailure";
    this.code = safeCode;
    delete this.stack;
    // Subclasses can override prototype serialization despite frozen own fields.
    if (new.target === LexicalStartupFailure) owned.add(this);
    Object.freeze(this);
  }
  toJSON(): Readonly<{ code: LexicalStartupFailureCode }> { return Object.freeze({ code: this.code }); }
}

/** Membership in the closed code list; reads nothing from the value. */
export function isLexicalStartupFailureCode(value: unknown): value is LexicalStartupFailureCode {
  return permitted.has(value);
}

// Internal catch boundary: do not inspect arbitrary thrown prototypes or properties.
export function isOwnedLexicalFailure(value: unknown): value is LexicalStartupFailure {
  return typeof value === "object" && value !== null && owned.has(value);
}
