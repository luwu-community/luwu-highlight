import type { BoundedAlgorithm, OptionalWork, WorkObserver } from "./shared";
import { subjectContent } from "../subject";
import {
  addCandidateChecks,
  addEmittedMatches,
  addInspectedUnits,
  addStateTransitions,
  finish,
  isAsciiSpace,
  literalAt,
  newWork,
  validateStart,
} from "./shared";
import { afterNextLf, decodeSpelling, isLineStart, runEnd } from "./units";
import type { FenceTail } from "./variants";

const CONSTANT = 64;

// \s*$ from `from`: where the greedy run gives back to a line end, or -1.
function lineEndAt(input: string, from: number, work: OptionalWork): number {
  let cursor = from;
  let lastLf = -1;
  while (cursor < input.length) {
    addInspectedUnits(work);
    const unit = input.charCodeAt(cursor);
    if (!isAsciiSpace(unit)) break;
    if (unit === 0x0a) lastLf = cursor;
    cursor += 1;
  }
  return cursor === input.length ? cursor : lastLf;
}

/*
  ^\s*(head) and then (?!\s*fence) or \s*(fence info)\s*$, the documentation
  comment lines and their code fences. As in lineStartKeyword.ts, only q, the
  end of the whitespace run after a line start, can hold the head, and every
  line start inside that run shares q. The fence starts only where the run
  after the head ends. The info words are tried longest first: once one is
  there, a shorter one leaves a letter before \s*$, so it cannot match either.
*/
export function createLineStartFence(head: string, tail: FenceTail, observer?: WorkObserver): BoundedAlgorithm {
  const headUnits = decodeSpelling(head);
  const fence = decodeSpelling(tail.fence);
  const infos: string[] = [];
  if (tail.kind === "fence") {
    infos.push(tail.info);
    if (tail.lastOptional) infos.push(tail.info.slice(0, -1));
    if (tail.optional) infos.push("");
  }
  const multiplier = 24 + 2 * (headUnits.length + fence.length + (infos[0]?.length ?? 0));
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
        const afterHead = q + headUnits.length;
        if (literalAt(input, q, headUnits, work)) {
          const at = runEnd(input, afterHead, work);
          const fenced = literalAt(input, at, fence, work);
          if (tail.kind === "unlessFence") {
            if (!fenced) {
              addEmittedMatches(work);
              return finish(work, multiplier, CONSTANT, observer, [
                { start: position, end: afterHead, length: afterHead - position },
                { start: q, end: afterHead, length: headUnits.length },
              ]);
            }
          } else if (fenced) {
            const infoAt = at + fence.length;
            for (const info of infos) {
              addCandidateChecks(work);
              if (!literalAt(input, infoAt, info, work)) continue;
              const fenceEnd = infoAt + info.length;
              const end = lineEndAt(input, fenceEnd, work);
              if (end >= 0) {
                addEmittedMatches(work);
                return finish(work, multiplier, CONSTANT, observer, [
                  { start: position, end, length: end - position },
                  { start: q, end: afterHead, length: headUnits.length },
                  { start: at, end: fenceEnd, length: fenceEnd - at },
                ]);
              }
              break;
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
