import type { BoundedAlgorithm, WorkObserver } from "./shared";
import { subjectContent } from "../subject";
import {
  addCandidateChecks,
  addEmittedMatches,
  addInspectedUnits,
  addStateTransitions,
  finish,
  hasTrailingBoundary,
  isAsciiIdentifierStart,
  literalAt,
  newWork,
  validateStart,
} from "./shared";
import { afterNextLf, isLineStart, runEnd } from "./units";

const MULTIPLIER = 16;
const CONSTANT = 32;

/*
  ^\s*\b(keyword)\b(?=\s+[a-zA-Z_]), the implements and needs continuation
  lines. Only q, the end of the whitespace run after a line start, can hold
  the keyword, since \b fails between two whitespace units. Every line start
  inside that run shares q, so after a miss the next candidate follows the
  next line feed past q. Without inner line feeds a line has one candidate.
  With paren, (?=...|\s*\() also takes a ( where the run after the keyword
  ends, the run empty or not.
*/
export function createLineStartKeyword(keyword: string, paren: boolean, observer?: WorkObserver): BoundedAlgorithm {
  return {
    match(subject, startPosition) {
      const input = subjectContent(subject);
      validateStart(input, startPosition);
      const work = newWork(observer);
      const length = input.length;
      let position = startPosition;
      if (!isLineStart(input, position)) position = afterNextLf(input, position, work);
      while (position >= 0 && isLineStart(input, position)) {
        addCandidateChecks(work);
        const q = runEnd(input, position, work);
        const end = q + keyword.length;
        if (literalAt(input, q, keyword, work) && hasTrailingBoundary(input, end, work)) {
          const next = runEnd(input, end, work);
          if (next < length && (next > end || paren)) {
            addInspectedUnits(work);
            const unit = input.charCodeAt(next);
            if ((next > end && isAsciiIdentifierStart(unit)) || (paren && unit === 0x28)) {
              addEmittedMatches(work);
              return finish(work, MULTIPLIER, CONSTANT, observer, [
                { start: position, end, length: end - position },
                { start: q, end, length: keyword.length },
              ]);
            }
          }
        }
        position = afterNextLf(input, q, work);
        addStateTransitions(work);
      }
      return finish(work, MULTIPLIER, CONSTANT, observer, null);
    },
  };
}
