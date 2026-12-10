import { authorityKey, MAX_ASSET_BYTES, type ImmutableAssetAuthority } from "./authority";
import { LexicalStartupFailure, type LexicalStartupFailureCode } from "./failure";

export interface AssetTransferMetadata {
  /** A decimal string preserves syntactically valid lengths beyond JS safe integers. */
  readonly declaredBytes: number | string | null;
  readonly encoded: boolean;
}
export interface AssetReaderDependencies {
  readonly fetch: typeof globalThis.fetch;
  readonly onTransferMetadata?: (metadata: Readonly<AssetTransferMetadata>) => void;
}
export type AssetCacheMode = "default" | "reload";

function httpTrim(value: string): string { return value.replace(/^[\t ]+|[\t ]+$/g, ""); }
function asciiLower(value: string): string { return value.replace(/[A-Z]/g, letter => letter.toLowerCase()); }
function declaredLength(value: string | null, fail: (code: LexicalStartupFailureCode) => LexicalStartupFailure): number | string | null {
  if (value === null) return null;
  const digits = httpTrim(value);
  if (digits.length === 0 || /[^0-9]/.test(digits)) throw fail("S4_CONTENT_LENGTH");
  const number = Number(digits);
  return Number.isSafeInteger(number) ? number : digits;
}

/** O(B) copy into one application-owned destination, plus one current transport chunk.
 * No digest, retry, chunk collection, concatenation, or claim of zero-copy/RSS reclamation.
 */
export async function readExactAsset(
  authority: ImmutableAssetAuthority, dependencies: AssetReaderDependencies,
  signal: AbortSignal, cacheMode: AssetCacheMode,
): Promise<Uint8Array<ArrayBuffer>> {
  authorityKey(authority);
  if (cacheMode !== "default" && cacheMode !== "reload") throw new LexicalStartupFailure("S4_POLICY_UNSUPPORTED");
  if (signal.aborted) throw new LexicalStartupFailure("S4_ABORTED");
  let response: Response | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let cancelRequested = false;
  // Provenance by construction: only failures created by this call pass
  // through. A failure object thrown by the transport, the response, or the
  // metadata hook (forged or real) is foreign and becomes S4_ASSET_READ.
  const own = new WeakSet<object>();
  const fail = (code: LexicalStartupFailureCode): LexicalStartupFailure => {
    const failure = new LexicalStartupFailure(code);
    own.add(failure);
    return failure;
  };
  const cancel = () => {
    if (cancelRequested) return;
    cancelRequested = true;
    try {
      // Attempt once, without making rejection depend on a transport's cancellation
      // promise settling. Worker termination remains the eventual hard boundary.
      const pending = reader ? reader.cancel() : response?.body?.cancel();
      void pending?.catch(() => {});
    } catch { /* Cancellation must not replace the fixed primary failure. */ }
  };
  try {
    try {
      response = await dependencies.fetch(authority.url, { mode: "same-origin", credentials: "same-origin", redirect: "error", cache: cacheMode, signal });
    } catch { throw fail(signal.aborted ? "S4_ABORTED" : "S4_FETCH_FAILED"); }
    if (signal.aborted) throw fail("S4_ABORTED");
    if (response.type === "opaque" || response.type === "opaqueredirect") throw fail("S4_RESPONSE_OPAQUE");
    if (response.status !== 200) throw fail("S4_RESPONSE_STATUS");
    // Equality to constructor-validated authority implies the exact approved origin.
    if (response.url !== authority.url || response.redirected) throw fail("S4_ASSET_URL");
    const mime = response.headers.get("content-type");
    if (mime === null || asciiLower(httpTrim(mime)) !== authority.mediaType) throw fail("S4_RESPONSE_MIME");
    const declaredBytes = declaredLength(response.headers.get("content-length"), fail);
    const encoding = asciiLower(httpTrim(response.headers.get("content-encoding") ?? "identity"));
    const encoded = encoding !== "" && encoding !== "identity";
    if (!encoded && declaredBytes !== null) {
      if (typeof declaredBytes === "string" || declaredBytes > MAX_ASSET_BYTES) throw fail("S4_ASSET_OVERSIZE");
      if (declaredBytes !== authority.decodedBytes) throw fail("S4_CONTENT_LENGTH");
    }
    dependencies.onTransferMetadata?.(Object.freeze({ declaredBytes, encoded }));
    if (signal.aborted) throw fail("S4_ABORTED");
    if (response.body === null) throw fail("S4_RESPONSE_BODY");
    reader = response.body.getReader();
    signal.addEventListener("abort", cancel, { once: true });
    const destination = new Uint8Array(authority.decodedBytes);
    let offset = 0;
    for (;;) {
      if (signal.aborted) throw fail("S4_ABORTED");
      const { done, value } = await reader.read();
      if (signal.aborted) throw fail("S4_ABORTED");
      if (done) break;
      if (!(value instanceof Uint8Array)) throw fail("S4_ASSET_READ");
      if (offset + value.byteLength > MAX_ASSET_BYTES) throw fail("S4_ASSET_OVERSIZE");
      if (value.byteLength > destination.byteLength - offset) throw fail("S4_ASSET_EXTRA_BYTES");
      destination.set(value, offset);
      offset += value.byteLength;
    }
    if (offset !== authority.decodedBytes) throw fail("S4_ASSET_TRUNCATED");
    return destination;
  } catch (cause) {
    cancel();
    if (signal.aborted) throw new LexicalStartupFailure("S4_ABORTED");
    if (typeof cause === "object" && cause !== null && own.has(cause)) throw cause;
    throw new LexicalStartupFailure("S4_ASSET_READ");
  } finally {
    signal.removeEventListener("abort", cancel);
    try { reader?.releaseLock(); } catch { throw new LexicalStartupFailure("S4_ASSET_READ"); }
  }
}
