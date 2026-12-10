import type { LexicalCapture } from "@luwu/lexical-contract";

import { type MatchSubject, unmatchedCaptureOffset } from "./subject";

// Fresh, unfrozen capture objects per result, as Oniguruma and Shiki return.
// Nothing is shared between results, so a caller mutating one cannot affect
// another. Freezing cost ~1.2 us per array in JavaScriptCore.
export function captureIndices(
  subject: MatchSubject,
  indices: RegExpIndicesArray,
): LexicalCapture[] {
  const captures = new Array<LexicalCapture>(indices.length);
  let unmatched: number | undefined;
  for (let index = 0; index < indices.length; index += 1) {
    const range = indices[index];
    if (range === undefined) {
      unmatched ??= unmatchedCaptureOffset(subject);
      captures[index] = { start: unmatched, end: unmatched, length: 0 };
      continue;
    }
    const start = range[0];
    const end = range[1];
    captures[index] = { start, end, length: end - start };
  }
  return captures;
}
