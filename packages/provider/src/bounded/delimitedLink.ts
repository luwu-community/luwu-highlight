import type { BoundedAlgorithm, OptionalWork, WorkObserver } from "./shared";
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
import { literalUnit } from "./units";

const MULTIPLIER = 8;
const CONSTANT = 32;

// First closer or line feed at or after from, else the length.
function stopAt(input: string, from: number, close: number, work: OptionalWork): number {
  let cursor = from;
  while (cursor < input.length) {
    addInspectedUnits(work);
    const unit = input.charCodeAt(cursor);
    if (unit === close || unit === 0x0a) break;
    cursor += 1;
    addStateTransitions(work);
  }
  return cursor;
}

/*
  (open1)([^close1\n]*)(close1)(open2)([^close2\n]*)(close2), the Markdown
  link. Each class excludes exactly the closer after it, so a greedy class
  stops at the first closer or line feed and giving units back cannot help:
  the match from a candidate is unique. Both stop positions only move right
  as candidates do, so they carry across candidates and the call is linear.
*/
export function createDelimitedLink(
  spellings: {
    readonly open1: string;
    readonly close1: string;
    readonly open2: string;
    readonly close2: string;
  },
  observer?: WorkObserver,
): BoundedAlgorithm {
  const open1 = literalUnit(spellings.open1);
  const close1 = literalUnit(spellings.close1);
  const open2 = literalUnit(spellings.open2);
  const close2 = literalUnit(spellings.close2);
  return {
    match(subject, startPosition) {
      const input = subjectContent(subject);
      validateStart(input, startPosition);
      const work = newWork(observer);
      const length = input.length;
      // Valid for every candidate up to its value: no closer or LF lies before it.
      let firstStop = -1;
      let secondStop = -1;
      for (let position = startPosition; position < length; position += 1) {
        addCandidateChecks(work);
        addInspectedUnits(work);
        if (input.charCodeAt(position) !== open1) continue;
        if (firstStop < position + 1) firstStop = stopAt(input, position + 1, close1, work);
        if (firstStop + 1 >= length) continue;
        addInspectedUnits(work, 2);
        if (input.charCodeAt(firstStop) !== close1 || input.charCodeAt(firstStop + 1) !== open2) continue;
        if (secondStop < firstStop + 2) secondStop = stopAt(input, firstStop + 2, close2, work);
        if (secondStop >= length) continue;
        addInspectedUnits(work);
        if (input.charCodeAt(secondStop) !== close2) continue;
        addEmittedMatches(work);
        const r = firstStop;
        const t = secondStop;
        return finish(work, MULTIPLIER, CONSTANT, observer, [
          { start: position, end: t + 1, length: t + 1 - position },
          { start: position, end: position + 1, length: 1 },
          { start: position + 1, end: r, length: r - position - 1 },
          { start: r, end: r + 1, length: 1 },
          { start: r + 1, end: r + 2, length: 1 },
          { start: r + 2, end: t, length: t - r - 2 },
          { start: t, end: t + 1, length: 1 },
        ]);
      }
      return finish(work, MULTIPLIER, CONSTANT, observer, null);
    },
  };
}
