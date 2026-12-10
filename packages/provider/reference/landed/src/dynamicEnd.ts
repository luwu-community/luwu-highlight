import type { SealedMatcherArtifact } from "@luwu/lexical-contract";

import { captureIndices } from "./capture";
import { markCombinable, markMemoizable } from "./combined";
import { GUARD_NONE } from "./guards";
import type { ScannerExecutor } from "./nativeExecutor";
import { validateRequestedStart } from "./nativeExecutor";
import { subjectContent } from "./subject";

const DYNAMIC_SOURCE = /^\\\](=*)\\\]$/u;

export function createDynamicEndExecutor(
  artifact: SealedMatcherArtifact,
  source: string,
): ScannerExecutor | null {
  if (!DYNAMIC_SOURCE.test(source)) return null;
  const family = artifact.payload.dynamicFamilies[0];
  if (
    artifact.payload.dynamicFamilies.length !== 1 ||
    artifact.payload.dynamicOwners.length !== 2 ||
    family?.familyId !== "luwu-long-bracket-close-v1" ||
    family.captureSource !== "(=*)" ||
    family.rawEndSource !== "\\]\\1\\]" ||
    artifact.payload.dynamicOwners.some((owner) =>
      owner.familyId !== family.familyId ||
      owner.captureSource !== family.captureSource ||
      owner.captureGroupIndex !== 1)
  ) throw new Error("S3_DYNAMIC_AUTHORITY");

  const expression = new RegExp(source, "dgv");
  let disposed = false;
  const executor: ScannerExecutor = {
    match(subject, startPosition) {
      if (disposed) throw new Error("S3_EXECUTOR_DISPOSED");
      const input = subjectContent(subject);
      validateRequestedStart(input, startPosition);
      expression.lastIndex = startPosition;
      const result = expression.exec(input);
      if (result === null) return null;
      if (result.indices?.[0] === undefined) throw new Error("S3_REGEXP_INDICES");
      const captures = captureIndices(subject, result.indices);
      return { captureIndices: captures };
    },
    dispose() {
      disposed = true;
      expression.lastIndex = 0;
    },
  };
  // DYNAMIC_SOURCE admits only \]=*\]: no groups to strip.
  markCombinable(executor, {
    pattern: source,
    alternatives: [{ source, groups: 0, guard: GUARD_NONE, expression }],
  });
  markMemoizable(executor);
  return executor;
}
