import { markMemoizable, nativeStartFor } from "../combined";
import type { ScannerExecutor } from "../nativeExecutor";
import { subjectContent } from "../subject";
import { createVariantAlgorithm } from "./families";
import { validateStart, type WorkObserver } from "./shared";
import type { VariantSpec } from "./variants";

export type { BoundedWork } from "./shared";
export type { FamilyId, VariantSpec } from "./variants";

export interface BoundedPlan {
  readonly scannerSource: string;
  readonly variant: number; // Index into the asset's variant table
  readonly variantSpec: VariantSpec;
}

export function createBoundedExecutor(
  plan: BoundedPlan,
  observer?: WorkObserver,
): ScannerExecutor {
  const algorithm = createVariantAlgorithm(plan.variantSpec, plan.variant, observer);
  let disposed = false;
  const executor: ScannerExecutor = {
    match(subject, startPosition) {
      if (disposed) throw new Error("S3_EXECUTOR_DISPOSED");
      // A start inside a surrogate pair searches from the pair's start, as Oniguruma and the native path do.
      const input = subjectContent(subject);
      validateStart(input, startPosition);
      return algorithm.match(subject, nativeStartFor(input, startPosition));
    },
    dispose() {
      disposed = true;
    },
  };
  // Observed executors report work per call; keep every call observable.
  if (observer === undefined) markMemoizable(executor);
  return executor;
}
