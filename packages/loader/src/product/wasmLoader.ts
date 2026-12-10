import type { CompiledWasmProviderInput } from "@luwu/lexical-contract";
import { requireWasmAuthority, type WasmAssetAuthority } from "./authority";
import { readExactAsset, type AssetCacheMode, type AssetReaderDependencies } from "./assetReader";
import { LexicalStartupFailure } from "./failure";

export type VerifiedWasm = CompiledWasmProviderInput;
export interface WasmLoaderDependencies extends AssetReaderDependencies {
  readonly crypto: { readonly subtle: Pick<SubtleCrypto, "digest"> };
  readonly webAssembly: Pick<typeof WebAssembly, "compile">;
  /** Omitted/normal/fallback is default; reload is an explicit host diagnostic choice. */
  readonly assetCacheMode?: AssetCacheMode;
}

function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) throw new LexicalStartupFailure("S4_ABORTED");
}

/** One O(B) read, one SHA-256 and one compile; no cache, retry or single-flight owner.
 * Abort checks suppress publication, but cannot stop a pending WebCrypto/compile
 * promise. Abandoning a local deadline race is not hard cancellation: only the
 * later worker supervisor's terminate() supplies the hard realm boundary.
 * Released JS references are not a claim about native copies or RSS reclamation.
 */
export async function loadVerifiedWasm(
  authority: WasmAssetAuthority, dependencies: WasmLoaderDependencies, signal: AbortSignal,
): Promise<VerifiedWasm> {
  const authorityKey = requireWasmAuthority(authority);
  let cacheMode: AssetCacheMode;
  try { cacheMode = dependencies.assetCacheMode ?? "default"; }
  catch { throw new LexicalStartupFailure("S4_POLICY_UNSUPPORTED"); }
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  let digest: ArrayBuffer | undefined;
  try {
    bytes = await readExactAsset(authority, dependencies, signal, cacheMode);
    checkAbort(signal);
    let digestHex = "";
    try {
      digest = await dependencies.crypto.subtle.digest("SHA-256", bytes);
      if (digest.byteLength !== 32) throw new LexicalStartupFailure("S4_DIGEST_FAILED");
      for (const byte of new Uint8Array(digest)) digestHex += byte.toString(16).padStart(2, "0");
    } catch { throw new LexicalStartupFailure(signal.aborted ? "S4_ABORTED" : "S4_DIGEST_FAILED"); }
    checkAbort(signal);
    if (digestHex !== authority.sha256) throw new LexicalStartupFailure("S4_DIGEST_MISMATCH");
    let compiledModule: WebAssembly.Module;
    try { compiledModule = await dependencies.webAssembly.compile(bytes); }
    catch { throw new LexicalStartupFailure(signal.aborted ? "S4_ABORTED" : "S4_WASM_COMPILE"); }
    checkAbort(signal);
    // This is the only product cast to the existing type-only nominal capability.
    return Object.freeze({ compiledModule, authorityKey }) as VerifiedWasm;
  } finally {
    bytes = undefined;
    digest = undefined;
  }
}
