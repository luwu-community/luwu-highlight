// The minimal core's reader of asset G (the grammars and their plan in one pinned file), on the provider's own
// decoder and pin. What stays at run time: the SHA-256 pin over the whole asset and the per-engine compile of
// every pattern at creation.
import { decodeAsset, isEngineInitFailure, markEngineInitFailure, type AssetG, type AssetPin, type RuntimePlan } from "@luwu/highlight-provider/artifact";
import { ASSET_G_PIN } from "@luwu/highlight-provider/assetGPin";
import { digestHex } from "./digest";

export { isEngineInitFailure };
export interface VerifiedAsset {
  /** The main grammar, then the grammars it includes by scope name. */
  readonly grammars: readonly any[];
  readonly identity: readonly [string, number, string, string];
  planFor(source: string): RuntimePlan | undefined;
}

const fail = (code: string): never => { throw new Error(code); };

function parseAsset(owned: Uint8Array, pin: AssetPin): VerifiedAsset {
  const asset = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(owned)) as AssetG;
  const decoded = decodeAsset(asset, pin);
  // A key without an exact JavaScript form routes the whole asset to the Oniguruma fallback.
  if (decoded.fallback.length > 0) fail("S3_ARTIFACT_FALLBACK");
  const plans = new Map<string, RuntimePlan>();
  // The compile check: a pattern this engine cannot compile also routes to the Oniguruma fallback.
  for (const plan of decoded.plans) plans.set(plan.scannerSource, { ...plan, expression: new RegExp(plan.pattern, plan.flags) });
  return { grammars: decoded.grammars as readonly any[], identity: asset.i, planFor: (source) => plans.get(source) };
}

// With overlap the digest runs while the bytes are parsed and compiled; nothing parsed escapes before the hash matches, and a parse failure is classified only after it, so a tampered asset stays terminal.
// After the pin matched, a failure comes from the JavaScript environment, never the bytes: it is marked so the selector restarts with Oniguruma.
// A lazy asset passes its own pin; the worker's own asset is the build's.
export async function verifyAssetG(bytes: Uint8Array, overlap = false, pin: AssetPin = ASSET_G_PIN): Promise<VerifiedAsset> {
  if (bytes.byteLength !== pin.byteLength) fail("S3_ARTIFACT_SIZE");
  const owned = new Uint8Array(bytes);
  if (!overlap) {
    if (await digestHex(owned) !== pin.sha256) fail("S3_ARTIFACT_HASH");
    try { return parseAsset(owned, pin); } catch (cause) { throw markEngineInitFailure(cause); }
  }
  const digest = digestHex(owned);
  let parsed: VerifiedAsset | null = null, failure: unknown = null;
  try { parsed = parseAsset(owned, pin); } catch (cause) { failure = cause; }
  if (await digest !== pin.sha256) fail("S3_ARTIFACT_HASH");
  if (parsed === null) throw markEngineInitFailure(failure);
  return parsed;
}
