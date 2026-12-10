// The one place the build meets the provider's bounded families. A key is
// bounded only when a family recognises its exact source (recognizeVariant
// accepts only sources its spec renders back byte for byte), so a grammar
// gets exactly the variants whose sources it contains, possibly none. The
// specs travel in asset G as its variant table, in key order, unless the
// target names a legacy order: then the table goes to the pin.
import type { RuntimePlan } from "../../src/artifact.ts";
import { createBoundedExecutor } from "../../src/bounded/index.ts";
import { recognizeVariant } from "../../src/bounded/familySources.ts";
import type { VariantSpec } from "../../src/bounded/variants.ts";
import type { ScannerExecutor } from "../../src/nativeExecutor.ts";
import { BuildError } from "./inputs.ts";

export interface BoundedBinding {
  /** The variant a bounded entry stores for this key, or -1 when no family owns the source. Called in key order. */
  variantFor(source: string): number;
  /** The variant table as an asset field, when the asset carries it. */
  assetFields(): { v?: readonly VariantSpec[] };
  /** The variant table as a pin field, when the asset does not carry it. */
  pinFields(): { variants?: readonly VariantSpec[] };
  familyOf(variant: number): string;
}

export function boundedBinding(legacyOrder?: readonly string[]): BoundedBinding {
  if (legacyOrder !== undefined) {
    const specs = legacyOrder.map((source) => {
      const spec = recognizeVariant(source);
      if (spec === null) throw new BuildError(`legacyVariants: no family owns ${JSON.stringify(source)}`);
      return spec;
    });
    return {
      variantFor(source) {
        const variant = legacyOrder.indexOf(source);
        if (variant < 0 && recognizeVariant(source) !== null) {
          throw new BuildError(`legacyVariants lacks the bounded source ${JSON.stringify(source)}`);
        }
        return variant;
      },
      assetFields: () => ({}),
      pinFields: () => ({ variants: specs }),
      familyOf: (variant) => specs[variant]!.family,
    };
  }
  const specs: VariantSpec[] = [];
  return {
    variantFor(source) {
      const spec = recognizeVariant(source);
      return spec === null ? -1 : specs.push(spec) - 1;
    },
    assetFields: () => (specs.length > 0 ? { v: specs } : {}),
    pinFields: () => ({}),
    familyOf: (variant) => specs[variant]!.family,
  };
}

/** The runtime executor of a decoded bounded plan, as provider.ts creates it. */
export function boundedExecutor(plan: RuntimePlan): ScannerExecutor {
  return createBoundedExecutor({ ...plan, variantSpec: plan.variantSpec! });
}
