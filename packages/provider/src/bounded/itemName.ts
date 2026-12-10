import type { BoundedAlgorithm, WorkObserver } from "./shared";
import { subjectContent } from "../subject";
import {
  addCandidateChecks,
  addEmittedMatches,
  addInspectedUnits,
  addStateTransitions,
  finish,
  newWork,
  validateStart,
} from "./shared";
import { decodeSpelling, inSet, isLineStart, nameAloneEnd, runEnd, unitSet } from "./units";

const MULTIPLIER = 16;
const CONSTANT = 64;

/*
  (?:^|(?<=[after]))\s*\b([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?:[ends]|--|$)), a
  name alone on its item, such as a dot table's field. A lead is a line start
  or a position just after an `after` unit. Only q, the end of the whitespace
  run from a lead, can hold the name, and every lead inside that run shares q,
  so each run is scanned once per call. The \b before the name always holds at
  q: it follows whitespace, a line feed, the start of the input or an `after`
  unit, and familySources.ts admits no word unit among those.
*/
export function createItemName(after: string, ends: string, observer?: WorkObserver): BoundedAlgorithm {
  const leads = unitSet(decodeSpelling(after));
  const endSet = unitSet(decodeSpelling(ends));
  return {
    match(subject, startPosition) {
      const input = subjectContent(subject);
      validateStart(input, startPosition);
      const work = newWork(observer);
      const length = input.length;
      // The run last scanned from a lead, [runFrom, runTo), and the end of the name at runTo, or -1
      let runFrom = -1;
      let runTo = -1;
      let nameEnd = -1;
      for (let position = startPosition; position < length; position += 1) {
        addCandidateChecks(work);
        let lead = isLineStart(input, position);
        if (!lead && position > 0) {
          addInspectedUnits(work);
          lead = inSet(leads, input.charCodeAt(position - 1));
        }
        if (lead) {
          if (position < runFrom || position >= runTo) {
            runFrom = position;
            runTo = runEnd(input, position, work);
            nameEnd = nameAloneEnd(input, runTo, endSet, work);
          }
          if (nameEnd >= 0) {
            addEmittedMatches(work);
            return finish(work, MULTIPLIER, CONSTANT, observer, [
              { start: position, end: nameEnd, length: nameEnd - position },
              { start: runTo, end: nameEnd, length: nameEnd - runTo },
            ]);
          }
        }
        addStateTransitions(work);
      }
      return finish(work, MULTIPLIER, CONSTANT, observer, null);
    },
  };
}
