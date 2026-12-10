// Accelerator tier: PROV's full provider (packages/provider), created from the
// asset G bytes the worker already verified for the core, so the tier adds code
// but no data download. PROV re-runs its own pin and compile check (A4); the
// worker canaries the result before it serves.
import type { AssetPin } from "@luwu/highlight-provider/artifact";
import { createSealedJsProviderFactory } from "@luwu/highlight-provider/index";
import { toTextMateOnigLib } from "@luwu/highlight-provider/textMateAdapter";

/** A lazy asset passes its own pin; the worker's own asset is the build's. */
export async function createFullLib(assetG: Uint8Array, pin?: AssetPin): Promise<ReturnType<typeof toTextMateOnigLib>> {
  const provider = await createSealedJsProviderFactory(pin).create({ artifactBytes: assetG });
  return toTextMateOnigLib(provider);
}
