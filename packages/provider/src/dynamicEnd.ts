import { captureIndices } from "./capture";
import { markCombinable, markMemoizable } from "./combined";
import { GUARD_NONE } from "./guards";
import type { ScannerExecutor } from "./nativeExecutor";
import { validateRequestedStart } from "./nativeExecutor";
import { subjectContent } from "./subject";

const DYNAMIC_SOURCE = /^\\\](=*)\\\]$/u;

// The grammar's two long-bracket ends resolve to \]=*\] per line (asset G's
// null entry). Whatever the substitution, the source is a plain literal.
export function createDynamicEndExecutor(source: string): ScannerExecutor | null {
  if (!DYNAMIC_SOURCE.test(source)) return null;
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
