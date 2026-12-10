import type { BoundedAlgorithm, OptionalWork, WorkObserver } from "./shared";
import { type MatchSubject, subjectContent, unmatchedCaptureOffset } from "../subject";
import {
  addCandidateChecks,
  addEmittedMatches,
  addInspectedUnits,
  addStateTransitions,
  finish,
  isAsciiSpace,
  newWork,
  validateStart,
} from "./shared";
import { literalUnit, runEnd } from "./units";

const MULTIPLIER = 8;
const CONSTANT = 32;

/*
  (prefix)?\s*(brace), such as (\.)?\s*(\{). Prefix and brace are distinct
  non-space units (familySources.ts). At a prefix unit only the prefixed form
  can match, since the bare form would need the brace there. A run that does
  not end at the brace rules out every position inside it, so each unit is
  inspected at most twice per call.
*/
export function createOptionalPrefixBrace(
  prefixSpelling: string,
  braceSpelling: string,
  observer?: WorkObserver,
): BoundedAlgorithm {
  const prefix = literalUnit(prefixSpelling);
  const brace = literalUnit(braceSpelling);
  return {
    match(subject, startPosition) {
      const input = subjectContent(subject);
      validateStart(input, startPosition);
      const work = newWork(observer);
      const length = input.length;
      let position = startPosition;
      while (position < length) {
        addCandidateChecks(work);
        addInspectedUnits(work);
        const unit = input.charCodeAt(position);
        let from = position;
        if (unit === prefix) from = position + 1;
        else if (unit === brace) return found(subject, work, observer, position, false, position);
        else if (!isAsciiSpace(unit)) {
          position += 1;
          addStateTransitions(work);
          continue;
        }
        const q = runEnd(input, from, work);
        if (q < length) {
          addInspectedUnits(work);
          if (input.charCodeAt(q) === brace) {
            return found(subject, work, observer, position, unit === prefix, q);
          }
        }
        position = q;
        addStateTransitions(work);
      }
      return finish(work, MULTIPLIER, CONSTANT, observer, null);
    },
  };
}

function found(
  subject: MatchSubject,
  work: OptionalWork,
  observer: WorkObserver | undefined,
  start: number,
  prefixed: boolean,
  braceAt: number,
) {
  addEmittedMatches(work);
  // An unmatched group reports the offset the native path reports (capture.ts).
  const unmatched = prefixed ? -1 : unmatchedCaptureOffset(subject);
  const prefixCapture = prefixed
    ? { start, end: start + 1, length: 1 }
    : { start: unmatched, end: unmatched, length: 0 };
  return finish(work, MULTIPLIER, CONSTANT, observer, [
    { start, end: braceAt + 1, length: braceAt + 1 - start },
    prefixCapture,
    { start: braceAt, end: braceAt + 1, length: 1 },
  ]);
}
