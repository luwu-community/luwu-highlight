import { isOwnedLexicalFailure, LexicalStartupFailure, type LexicalStartupFailureCode } from "./failure";

export interface ImmutableAssetAuthority {
  readonly assetId: string;
  readonly url: string;
  readonly decodedBytes: number;
  readonly mediaType: "application/json" | "application/wasm";
}
export interface WasmAssetAuthority extends ImmutableAssetAuthority {
  readonly mediaType: "application/wasm";
  readonly sha256: string;
}

export const MAX_ASSET_BYTES = 1_048_576;
const records = new WeakMap<ImmutableAssetAuthority, { readonly key: string; readonly wasm: boolean }>();
function requireValue(condition: unknown, code: LexicalStartupFailureCode = "S4_AUTHORITY_INVALID"): asserts condition {
  if (!condition) throw new LexicalStartupFailure(code);
}

function canonicalURL(value: unknown, expectedOrigin: unknown): string {
  requireValue(typeof expectedOrigin === "string" && expectedOrigin.length <= 4096, "S4_ASSET_ORIGIN");
  try {
    const origin = new URL(expectedOrigin);
    requireValue((origin.protocol === "https:" || origin.protocol === "http:") && origin.origin === expectedOrigin, "S4_ASSET_ORIGIN");
  } catch { throw new LexicalStartupFailure("S4_ASSET_ORIGIN"); }
  requireValue(typeof value === "string" && value.length > 0 && value.length <= 4096, "S4_ASSET_URL");
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new LexicalStartupFailure("S4_ASSET_URL"); }
  requireValue((parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.href.length <= 4096, "S4_ASSET_URL");
  requireValue(parsed.origin === expectedOrigin, "S4_ASSET_ORIGIN");
  // href also catches syntactically present empty '?' / '#', whose accessors are empty.
  requireValue(parsed.username === "" && parsed.password === "" && !parsed.href.includes("?") && !parsed.href.includes("#"), "S4_ASSET_URL");
  return parsed.href;
}

function construct(input: unknown, expectedOrigin: string, wasm: boolean): ImmutableAssetAuthority | WasmAssetAuthority {
  try {
    requireValue(typeof input === "object" && input !== null && !Array.isArray(input));
    // Read the fixed primitive tuple once; do not enumerate or retain arbitrary input fields.
    const value = input as Record<string, unknown>;
    const { assetId, url, decodedBytes, mediaType } = value;
    const sha256 = wasm ? value.sha256 : undefined;
    requireValue(typeof assetId === "string" && assetId.length >= 1 && assetId.length <= 128 && !/[^\x00-\x7f]/.test(assetId));
    requireValue(typeof decodedBytes === "number" && Number.isInteger(decodedBytes) && decodedBytes >= 1 && decodedBytes <= MAX_ASSET_BYTES);
    requireValue(mediaType === "application/json" || mediaType === "application/wasm");
    const canonical = canonicalURL(url, expectedOrigin);
    let result: ImmutableAssetAuthority | WasmAssetAuthority;
    if (wasm) {
      requireValue(mediaType === "application/wasm" && typeof sha256 === "string" && sha256.length === 64 && !/[^0-9a-f]/.test(sha256));
      result = Object.freeze({ assetId, url: canonical, decodedBytes, mediaType: "application/wasm", sha256 });
    } else result = Object.freeze({ assetId, url: canonical, decodedBytes, mediaType });
    const fields = [assetId, canonical, String(decodedBytes), mediaType, wasm ? sha256 as string : ""];
    const key = fields.map(field => `${field.length}:${field}`).join("");
    requireValue(key.length <= 4608);
    records.set(result, { key, wasm });
    return result;
  } catch (cause) {
    if (isOwnedLexicalFailure(cause)) throw cause;
    throw new LexicalStartupFailure("S4_AUTHORITY_INVALID");
  }
}

export function createAssetAuthority(input: unknown, expectedOrigin: string): ImmutableAssetAuthority {
  return construct(input, expectedOrigin, false);
}
export function createWasmAssetAuthority(input: unknown, expectedOrigin: string): WasmAssetAuthority {
  return construct(input, expectedOrigin, true) as WasmAssetAuthority;
}

/** Expected O(1) lookup over constructor-bounded records; no URL reparsing or history. */
export function authorityKey(authority: ImmutableAssetAuthority): string {
  const record = records.get(authority);
  requireValue(record !== undefined);
  return record.key;
}

// Internal loader boundary, not exported from the package root.
export function requireWasmAuthority(authority: WasmAssetAuthority): string {
  const record = records.get(authority);
  requireValue(record !== undefined && record.wasm);
  return record.key;
}
