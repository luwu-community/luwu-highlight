import type { BoundedAlgorithm, WorkObserver } from "./shared";
import { subjectContent } from "../subject";
import {
  addCandidateChecks,
  addEmittedMatches,
  addInspectedUnits,
  addStateTransitions,
  finish,
  isAsciiIdentifierStart,
  isAsciiSpace,
  isAsciiWord,
  newWork,
  validateStart,
} from "./shared";

const MULTIPLIER = 12;
const CONSTANT = 32;

export function createIdentifierBeforeColon(observer?: WorkObserver): BoundedAlgorithm {
  return {
    match(subject, startPosition) {
      const input = subjectContent(subject);
      validateStart(input, startPosition);
      const work = newWork(observer);
      let position = startPosition;
      while (position < input.length) {
        addCandidateChecks(work);
        addInspectedUnits(work);
        if (!isAsciiIdentifierStart(input.charCodeAt(position))) {
          position += 1;
          addStateTransitions(work);
          continue;
        }
        let identifierEnd = position + 1;
        while (identifierEnd < input.length) {
          addInspectedUnits(work);
          if (!isAsciiWord(input.charCodeAt(identifierEnd))) break;
          identifierEnd += 1;
          addStateTransitions(work);
        }
        let cursor = identifierEnd;
        while (cursor < input.length) {
          addInspectedUnits(work);
          if (!isAsciiSpace(input.charCodeAt(cursor))) break;
          cursor += 1;
          addStateTransitions(work);
        }
        addCandidateChecks(work);
        if (cursor < input.length && input.charCodeAt(cursor) === 0x3a) {
          addEmittedMatches(work);
          return finish(work, MULTIPLIER, CONSTANT, observer, [
            {
              start: position,
              end: identifierEnd,
              length: identifierEnd - position,
            },
          ]);
        }
        position = identifierEnd;
        addStateTransitions(work);
      }
      return finish(work, MULTIPLIER, CONSTANT, observer, null);
    },
  };
}
