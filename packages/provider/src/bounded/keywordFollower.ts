import type { BoundedAlgorithm, OptionalWork, WorkObserver } from "./shared";
import { subjectContent } from "../subject";
import {
  addCandidateChecks,
  addEmittedMatches,
  addInspectedUnits,
  addStateTransitions,
  finish,
  hasTrailingBoundary,
  isAsciiIdentifierStart,
  isAsciiSpace,
  isAsciiWord,
  literalAt,
  newWork,
  validateStart,
} from "./shared";
import { decodeSpelling, inSet, isLineStart, runEnd, type UnitSet, unitSet } from "./units";
import type { FollowerArm } from "./variants";

const CONSTANT = 64;

interface CompiledArm {
  readonly keyword: string;
  readonly first: number;
  readonly notAfter: UnitSet | null; // null for a line-start arm
  readonly words: readonly string[];
  readonly signedDigit: boolean;
  readonly set: UnitSet | null;
  readonly notSpaceOrSets: readonly UnitSet[];
  readonly nameThens: readonly (readonly string[])[];
}

function compileArm(arm: FollowerArm): CompiledArm {
  const words: string[] = [];
  let signedDigit = false;
  let set = "";
  const notSpaceOrSets: UnitSet[] = [];
  const nameThens: (readonly string[])[] = [];
  for (const follower of arm.followers) {
    switch (follower.kind) {
      case "word": words.push(follower.word); break;
      case "signedDigit": signedDigit = true; break;
      case "set": set += decodeSpelling(follower.body); break;
      case "notSpaceOrSet": notSpaceOrSets.push(unitSet(decodeSpelling(follower.body))); break;
      case "nameThen": nameThens.push(follower.words); break;
    }
  }
  return {
    keyword: arm.keyword,
    first: arm.keyword.charCodeAt(0),
    notAfter: arm.lead.kind === "notAfter" ? unitSet(decodeSpelling(arm.lead.body)) : null,
    words,
    signedDigit,
    set: set.length > 0 ? unitSet(set) : null,
    notSpaceOrSets,
    nameThens,
  };
}

// [a-zA-Z_][a-zA-Z0-9_]*\s+(?:word|...)\b at r, whose unit the caller has read: only the whole name can be followed by the run.
function nameThenAt(input: string, r: number, unit: number, words: readonly string[], work: OptionalWork): boolean {
  if (!isAsciiIdentifierStart(unit)) return false;
  let end = r + 1;
  while (end < input.length) {
    addInspectedUnits(work);
    if (!isAsciiWord(input.charCodeAt(end))) break;
    end += 1;
  }
  const t = runEnd(input, end, work);
  if (t === end) return false;
  for (const word of words) {
    addCandidateChecks(work);
    if (literalAt(input, t, word, work) && hasTrailingBoundary(input, t + word.length, work)) return true;
  }
  return false;
}

const isDigit = (unit: number): boolean => unit >= 0x30 && unit <= 0x39;

// The followers at r, the end of a non-empty whitespace run; the caller guarantees r < length.
function followerAt(arm: CompiledArm, input: string, r: number, work: OptionalWork): boolean {
  addInspectedUnits(work);
  const unit = input.charCodeAt(r);
  if (arm.set !== null && inSet(arm.set, unit)) return true;
  for (const set of arm.notSpaceOrSets) if (!isAsciiSpace(unit) && !inSet(set, unit)) return true;
  if (arm.signedDigit) {
    if (isDigit(unit)) return true;
    if (unit === 0x2d && r + 1 < input.length) {
      addInspectedUnits(work);
      if (isDigit(input.charCodeAt(r + 1))) return true;
    }
  }
  for (const word of arm.words) {
    addCandidateChecks(work);
    if (literalAt(input, r, word, work) && hasTrailingBoundary(input, r + word.length, work)) return true;
  }
  for (const words of arm.nameThens) if (nameThenAt(input, r, unit, words, work)) return true;
  return false;
}

// keyword\b(?=\s+(?:followers)) at `at`: the keyword's end, or -1.
function armAt(arm: CompiledArm, input: string, at: number, work: OptionalWork): number {
  addCandidateChecks(work);
  const end = at + arm.keyword.length;
  if (!literalAt(input, at, arm.keyword, work) || !hasTrailingBoundary(input, end, work)) return -1;
  const r = runEnd(input, end, work);
  return r > end && r < input.length && followerAt(arm, input, r, work) ? end : -1;
}

/*
  Alternations of keyword arms, each \bkeyword\b(?=\s+(?:followers)) led by
  (?<![units]) or by ^\s*, such as the match and case lines. No follower
  starts with whitespace, so each is tested only where the run after the
  keyword ends. A line-start arm's keyword sits only at q, the end of the
  whitespace run after the line start, and every line start inside that run
  shares q, so each run is scanned once per call. The arms cannot both match
  at one position with different ends: a keyword needs \b on both sides, and
  a line start whose run is not empty holds whitespace, not a keyword. A
  name-then-word follower reads on past r, through the name and the run
  after it; another candidate's keyword can start there only at the name's
  first unit or where that run ends, so each unit is read by three candidates
  at most.
*/
export function createKeywordFollower(arms: readonly FollowerArm[], observer?: WorkObserver): BoundedAlgorithm {
  const compiled = arms.map(compileArm);
  const lineArms = compiled.filter((arm) => arm.notAfter === null);
  const leadArms = compiled.filter((arm) => arm.notAfter !== null);
  let armUnits = 0;
  for (const arm of compiled) {
    armUnits += arm.keyword.length + 4;
    for (const word of arm.words) armUnits += word.length + 1;
    for (const words of arm.nameThens) for (const word of words) armUnits += word.length + 1;
  }
  const multiplier = 16 + armUnits;
  return {
    match(subject, startPosition) {
      const input = subjectContent(subject);
      validateStart(input, startPosition);
      const work = newWork(observer);
      const length = input.length;
      // The run last scanned from a line start, [runFrom, runTo), and the line-start arms' keyword end at runTo
      let runFrom = -1;
      let runTo = -1;
      let lineEnd = -1;
      for (let position = startPosition; position <= length; position += 1) {
        addCandidateChecks(work);
        if (lineArms.length > 0 && isLineStart(input, position)) {
          if (position < runFrom || position >= runTo) {
            const q = runEnd(input, position, work);
            runFrom = position;
            runTo = q;
            lineEnd = -1;
            for (const arm of lineArms) {
              lineEnd = armAt(arm, input, q, work);
              if (lineEnd >= 0) break;
            }
          }
          if (lineEnd >= 0) {
            addEmittedMatches(work);
            return finish(work, multiplier, CONSTANT, observer, [
              { start: position, end: lineEnd, length: lineEnd - position },
            ]);
          }
        }
        if (position === length) break;
        addInspectedUnits(work);
        const unit = input.charCodeAt(position);
        for (const arm of leadArms) {
          if (unit !== arm.first) continue;
          if (position > 0) {
            addInspectedUnits(work);
            const before = input.charCodeAt(position - 1);
            if (isAsciiWord(before) || inSet(arm.notAfter!, before)) continue;
          }
          const end = armAt(arm, input, position, work);
          if (end >= 0) {
            addEmittedMatches(work);
            return finish(work, multiplier, CONSTANT, observer, [
              { start: position, end, length: end - position },
            ]);
          }
        }
        addStateTransitions(work);
      }
      return finish(work, multiplier, CONSTANT, observer, null);
    },
  };
}
