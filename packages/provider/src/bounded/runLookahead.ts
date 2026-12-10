import type { BoundedAlgorithm, OptionalWork, WorkObserver } from "./shared";
import { subjectContent } from "../subject";
import {
  addCandidateChecks,
  addEmittedMatches,
  addInspectedUnits,
  addStateTransitions,
  finish,
  hasTrailingBoundary,
  isAsciiSpace,
  literalAt,
  newWork,
  validateStart,
  zeroCapture,
} from "./shared";
import {
  decodeSpelling,
  inSet,
  isLineStart,
  literalUnit,
  type UnitSet,
  unitSet,
} from "./units";
import type { RunAlternative } from "./variants";

/*
  Zero-width alternations of whitespace-run lookaheads: declaration ends such
  as (?=\s*do\b|\s*[=;])|^(?!\s*[|&]), item ends such as (?=\s*[,}]) and
  (?=[\),])|(?=\s*=(?!=)).

  A match at a position depends only on the unit there, the end q of the
  whitespace run from there, whether that run holds a line feed, and whether
  the position is a line start. Giving \s* units back cannot help, since no
  arm accepts whitespace where the run ends (familySources.ts rejects such
  sets). Every position of a run shares q, so each run is scanned once per
  call and each position costs O(1) plus the keyword lengths.
*/
interface Compiled {
  readonly here: UnitSet | null;
  readonly runEnd: UnitSet | null;
  readonly keywords: readonly string[];
  readonly notFollowedBy: readonly number[]; // Flat (unit, next) pairs
  readonly lineEnd: boolean;
  readonly lineStartUnless: readonly UnitSet[]; // One forbidden set per ^(?!\s*[...]) alternative
  readonly multiplier: number;
}

const CONSTANT = 64;

function compile(alternatives: readonly RunAlternative[]): Compiled {
  let here = "";
  let runEnd = "";
  const keywords: string[] = [];
  const notFollowedBy: number[] = [];
  let lineEnd = false;
  const lineStartUnless: UnitSet[] = [];
  for (const alternative of alternatives) {
    if (alternative.kind === "lineStartUnless") {
      lineStartUnless.push(unitSet(decodeSpelling(alternative.body)));
      continue;
    }
    for (const arm of alternative.arms) {
      switch (arm.kind) {
        case "keyword": keywords.push(arm.word); break;
        case "set": runEnd += decodeSpelling(arm.body); break;
        case "here": here += decodeSpelling(arm.body); break;
        case "notFollowedBy": notFollowedBy.push(literalUnit(arm.unit), literalUnit(arm.next)); break;
        case "lineEnd": lineEnd = true; break;
      }
    }
  }
  let keywordUnits = 0;
  for (const keyword of keywords) keywordUnits += keyword.length + 1;
  return {
    here: here.length > 0 ? unitSet(here) : null,
    runEnd: runEnd.length > 0 ? unitSet(runEnd) : null,
    keywords,
    notFollowedBy,
    lineEnd,
    lineStartUnless,
    multiplier: 16 + keywordUnits + notFollowedBy.length,
  };
}

// Caller guarantees q < length.
function armsAt(compiled: Compiled, input: string, q: number, work: OptionalWork): boolean {
  addInspectedUnits(work);
  const unit = input.charCodeAt(q);
  if (compiled.runEnd !== null && inSet(compiled.runEnd, unit)) return true;
  const pairs = compiled.notFollowedBy;
  for (let index = 0; index < pairs.length; index += 2) {
    addCandidateChecks(work);
    if (unit !== pairs[index]) continue;
    if (q + 1 >= input.length) return true;
    addInspectedUnits(work);
    if (input.charCodeAt(q + 1) !== pairs[index + 1]) return true;
  }
  for (const keyword of compiled.keywords) {
    addCandidateChecks(work);
    if (
      literalAt(input, q, keyword, work) &&
      hasTrailingBoundary(input, q + keyword.length, work)
    ) return true;
  }
  return false;
}

export function createRunLookahead(
  alternatives: readonly RunAlternative[],
  observer?: WorkObserver,
): BoundedAlgorithm {
  const compiled = compile(alternatives);
  const multiplier = compiled.multiplier;
  return {
    match(subject, startPosition) {
      const input = subjectContent(subject);
      validateStart(input, startPosition);
      const work = newWork(observer);
      const length = input.length;
      // Last scanned run [runFrom, runEnd), its last LF, and the arms at runEnd
      let runFrom = -1;
      let runEnd = -1;
      let runLastLf = -1;
      let runArms = false;
      for (let position = startPosition; position <= length; position += 1) {
        addCandidateChecks(work);
        let unit = -1;
        if (position < length) {
          addInspectedUnits(work);
          unit = input.charCodeAt(position);
        }
        let q: number;
        let arms: boolean;
        let hasLf: boolean;
        if (unit >= 0 && isAsciiSpace(unit)) {
          if (position < runFrom || position >= runEnd) {
            let cursor = position;
            let lastLf = -1;
            while (cursor < length) {
              addInspectedUnits(work);
              const next = input.charCodeAt(cursor);
              if (!isAsciiSpace(next)) break;
              if (next === 0x0a) lastLf = cursor;
              cursor += 1;
              addStateTransitions(work);
            }
            runFrom = position;
            runEnd = cursor;
            runLastLf = lastLf;
            runArms = cursor < length && armsAt(compiled, input, cursor, work);
          }
          q = runEnd;
          arms = runArms;
          hasLf = runLastLf >= position;
        } else {
          q = position;
          arms = unit >= 0 && armsAt(compiled, input, position, work);
          hasLf = false;
        }
        addStateTransitions(work);
        let matched = arms ||
          (compiled.here !== null && unit >= 0 && inSet(compiled.here, unit)) ||
          (compiled.lineEnd && (q === length || hasLf));
        if (!matched && compiled.lineStartUnless.length > 0 && isLineStart(input, position)) {
          addInspectedUnits(work);
          const end = q < length ? input.charCodeAt(q) : -1;
          for (const forbidden of compiled.lineStartUnless) {
            if (end < 0 || !inSet(forbidden, end)) {
              matched = true;
              break;
            }
          }
        }
        if (matched) {
          addEmittedMatches(work);
          return finish(work, multiplier, CONSTANT, observer, zeroCapture(position));
        }
      }
      return finish(work, multiplier, CONSTANT, observer, null);
    },
  };
}
