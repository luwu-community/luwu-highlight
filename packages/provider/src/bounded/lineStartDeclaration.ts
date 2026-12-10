import type { BoundedAlgorithm, OptionalWork, WorkObserver } from "./shared";
import { subjectContent } from "../subject";
import {
  addCandidateChecks,
  addEmittedMatches,
  addStateTransitions,
  finish,
  hasTrailingBoundary,
  literalAt,
  newWork,
  validateStart,
} from "./shared";
import { afterNextLf, isLineStart, nameAloneEnd, runEnd, unitSet } from "./units";
import type { DeclarationTail } from "./variants";

const CONSTANT = 64;

// (word)\b at `from`: the end of the word, or -1.
function wordEnd(input: string, from: number, word: string, work: OptionalWork): number {
  const end = from + word.length;
  return literalAt(input, from, word, work) && hasTrailingBoundary(input, end, work) ? end : -1;
}

const DECLARED_ENDS = unitSet(":;");

// (?!(?:except|...)\b)([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?::|;|--|$)) at `from`: the end of the name, or -1.
function nameEnd(input: string, from: number, except: readonly string[], work: OptionalWork): number {
  for (const word of except) {
    addCandidateChecks(work);
    if (wordEnd(input, from, word, work) >= 0) return -1;
  }
  return nameAloneEnd(input, from, DECLARED_ENDS, work);
}

/*
  ^\s*(keyword)\s+ and then (word)\b or a declared name, the declare function
  and declare name lines. As in lineStartKeyword.ts, only q, the end of the
  whitespace run after a line start, can hold the keyword, and every line
  start inside that run shares q. The tail starts only where the run after the
  keyword ends: nothing in it accepts a whitespace unit first.
*/
export function createLineStartDeclaration(
  keyword: string,
  tail: DeclarationTail,
  observer?: WorkObserver,
): BoundedAlgorithm {
  let exceptUnits = 0;
  if (tail.kind === "name") for (const word of tail.except) exceptUnits += word.length + 2;
  const multiplier = 16 + exceptUnits;
  return {
    match(subject, startPosition) {
      const input = subjectContent(subject);
      validateStart(input, startPosition);
      const work = newWork(observer);
      let position = startPosition;
      if (!isLineStart(input, position)) position = afterNextLf(input, position, work);
      while (position >= 0 && isLineStart(input, position)) {
        addCandidateChecks(work);
        const q = runEnd(input, position, work);
        const afterKeyword = q + keyword.length;
        if (literalAt(input, q, keyword, work)) {
          const from = runEnd(input, afterKeyword, work);
          if (from > afterKeyword) {
            const end = tail.kind === "word"
              ? wordEnd(input, from, tail.word, work)
              : nameEnd(input, from, tail.except, work);
            if (end >= 0) {
              addEmittedMatches(work);
              return finish(work, multiplier, CONSTANT, observer, [
                { start: position, end, length: end - position },
                { start: q, end: afterKeyword, length: keyword.length },
                { start: from, end, length: end - from },
              ]);
            }
          }
        }
        position = afterNextLf(input, q, work);
        addStateTransitions(work);
      }
      return finish(work, multiplier, CONSTANT, observer, null);
    },
  };
}
