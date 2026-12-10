import type { AssetCacheMode } from "../assetReader";
import { isLexicalStartupFailureCode, type LexicalStartupFailureCode } from "../failure";
import {
  ASSET_CACHE_MODES, LEXICAL_FALLBACK_CODES, LEXICAL_SELECTION_POLICIES, oneOf,
  type LexicalFallbackCode, type LexicalSelectionPolicy,
} from "../selection";
import type { LexicalSelectorDependencies } from "../selector";

// S4 page/worker protocol: one initialize message, three outcomes. Imported by the
// page-side supervisor, so its runtime imports stay limited to failure.ts and
// selection.ts (an architecture test pins this).

/** Supervisor correlation, opaque to the worker and echoed in every response. */
export interface LexicalWorkerIdentity {
  readonly epoch: number;
  readonly attempt: number;
  readonly request: number;
}
export type LexicalWorkerAssets = LexicalSelectorDependencies["assets"];
/** The only page-to-worker message in S4. Carries no text, source, URL, module
 * specifier, canary, rule stack or editor state; asset values are validated by
 * their single owner, the Task 5 authority constructors, when a branch runs. */
export interface LexicalWorkerInitialize extends LexicalWorkerIdentity {
  readonly type: "initialize";
  readonly policy: LexicalSelectionPolicy;
  readonly assetCacheMode: AssetCacheMode;
  readonly assets: LexicalWorkerAssets;
}
export type LexicalWorkerRequest = LexicalWorkerInitialize;
export type LexicalWorkerOutcome =
  | Readonly<{ type: "ready" }>
  | Readonly<{ type: "restart-with-oniguruma"; code: LexicalFallbackCode }>
  | Readonly<{ type: "failed"; code: LexicalStartupFailureCode }>;
export type LexicalWorkerResponse = LexicalWorkerIdentity & LexicalWorkerOutcome;

/** Own values of an object with exactly as many keys as `keys`, read once, in
 * order, through descriptors: a getter never runs, and a missing key or accessor
 * reads as undefined. Equal count plus every named field present means an exact
 * key set, so every caller must reject undefined for every field; a protocol with
 * an optional field must add a presence check here first. Structured clone
 * delivers plain data; the catch covers fakes such as proxies. */
function exact(value: unknown, keys: readonly string[]): unknown[] | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  try {
    return Reflect.ownKeys(value).length === keys.length
      ? keys.map(key => Object.getOwnPropertyDescriptor(value, key)?.value) : undefined;
  } catch { return undefined; }
}
const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

const INITIALIZE = ["type", "epoch", "attempt", "request", "policy", "assetCacheMode", "assets"] as const;

/** Worker side. A fresh frozen value, or undefined for anything not exactly one initialize. */
export function parseLexicalWorkerRequest(data: unknown): LexicalWorkerRequest | undefined {
  const fields = exact(data, INITIALIZE);
  if (fields === undefined) return undefined;
  const [type, epoch, attempt, request, policy, assetCacheMode, assetFields] = fields;
  if (type !== "initialize" || !isId(epoch) || !isId(attempt) || !isId(request)) return undefined;
  if (!oneOf(LEXICAL_SELECTION_POLICIES, policy) || !oneOf(ASSET_CACHE_MODES, assetCacheMode)) return undefined;
  const assets = exact(assetFields, ["javascript", "oniguruma"]);
  const js = assets && exact(assets[0], ["assetId", "decodedBytes"]);
  const wasm = assets && exact(assets[1], ["assetId", "decodedBytes", "sha256"]);
  if (js === undefined || wasm === undefined || typeof js[0] !== "string" || typeof js[1] !== "number" ||
    typeof wasm[0] !== "string" || typeof wasm[1] !== "number" || typeof wasm[2] !== "string") return undefined;
  return Object.freeze({
    type, epoch, attempt, request, policy, assetCacheMode,
    assets: Object.freeze({
      javascript: Object.freeze({ assetId: js[0], decodedBytes: js[1] }),
      oniguruma: Object.freeze({ assetId: wasm[0], decodedBytes: wasm[1], sha256: wasm[2] }),
    }),
  });
}

const RESPONSE = ["type", "epoch", "attempt", "request"] as const;
const CODED_RESPONSE = [...RESPONSE, "code"] as const;

/** Page side (Task 9). Only the three S4 outcomes with codes from their closed lists. */
export function parseLexicalWorkerResponse(data: unknown): LexicalWorkerResponse | undefined {
  const plain = exact(data, RESPONSE);
  const fields = plain ?? exact(data, CODED_RESPONSE);
  if (fields === undefined) return undefined;
  const [type, epoch, attempt, request, code] = fields;
  if (!isId(epoch) || !isId(attempt) || !isId(request)) return undefined;
  if (plain !== undefined) return type === "ready" ? Object.freeze({ type, epoch, attempt, request }) : undefined;
  if (type === "restart-with-oniguruma" && oneOf(LEXICAL_FALLBACK_CODES, code)) return Object.freeze({ type, epoch, attempt, request, code });
  if (type === "failed" && isLexicalStartupFailureCode(code)) return Object.freeze({ type, epoch, attempt, request, code });
  return undefined;
}
