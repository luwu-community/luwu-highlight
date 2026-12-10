import type { LexicalCapture } from "@luwu/lexical-contract";

import type { ExecutorMatch } from "../nativeExecutor";
import type { MatchSubject } from "../subject";

export interface MutableWork {
  inspectedUnits: number;
  candidateChecks: number;
  stateTransitions: number;
  emittedMatches: number;
}

export interface BoundedWork extends Readonly<MutableWork> {
  readonly total: number;
  readonly multiplier: number;
  readonly constant: number;
}

export type WorkObserver = (work: BoundedWork) => void;
export type OptionalWork = MutableWork | undefined;

export interface BoundedAlgorithm {
  match(subject: MatchSubject, startPosition: number): ExecutorMatch | null;
}

export function newWork(observer: WorkObserver | undefined): OptionalWork {
  if (observer === undefined) return undefined;
  return { inspectedUnits: 0, candidateChecks: 0, stateTransitions: 0, emittedMatches: 0 };
}

export function addInspectedUnits(work: OptionalWork, count = 1): void {
  if (work !== undefined) work.inspectedUnits += count;
}

export function addCandidateChecks(work: OptionalWork, count = 1): void {
  if (work !== undefined) work.candidateChecks += count;
}

export function addStateTransitions(work: OptionalWork, count = 1): void {
  if (work !== undefined) work.stateTransitions += count;
}

export function addEmittedMatches(work: OptionalWork, count = 1): void {
  if (work !== undefined) work.emittedMatches += count;
}

export function validateStart(input: string, startPosition: number): void {
  if (!Number.isSafeInteger(startPosition) || startPosition < 0 || startPosition > input.length) {
    throw new Error("S3_REQUESTED_START");
  }
}

export function finish(
  work: OptionalWork,
  multiplier: number,
  constant: number,
  observer: WorkObserver | undefined,
  captures: LexicalCapture[] | null,
): ExecutorMatch | null {
  if (observer !== undefined && work !== undefined) {
    observer(Object.freeze({
      ...work,
      total: work.inspectedUnits + work.candidateChecks + work.stateTransitions +
        work.emittedMatches,
      multiplier,
      constant,
    }));
  }
  if (captures === null) return null;
  return { captureIndices: captures };
}

export function zeroCapture(index: number): LexicalCapture[] {
  return [{ start: index, end: index, length: 0 }];
}

export function isAsciiIdentifierStart(unit: number): boolean {
  return unit === 0x5f ||
    (unit >= 0x41 && unit <= 0x5a) ||
    (unit >= 0x61 && unit <= 0x7a);
}

export function isAsciiWord(unit: number): boolean {
  return (unit >= 0x30 && unit <= 0x39) || isAsciiIdentifierStart(unit);
}

export function isAsciiSpace(unit: number): boolean {
  return unit === 0x20 || (unit >= 0x09 && unit <= 0x0d);
}

export function literalAt(
  input: string,
  index: number,
  literal: string,
  work: OptionalWork,
): boolean {
  if (index + literal.length > input.length) return false;
  for (let offset = 0; offset < literal.length; offset += 1) {
    addInspectedUnits(work);
    if (input.charCodeAt(index + offset) !== literal.charCodeAt(offset)) return false;
  }
  return true;
}

export function hasTrailingBoundary(
  input: string,
  end: number,
  work: OptionalWork,
): boolean {
  if (end >= input.length) return true;
  addInspectedUnits(work);
  return !isAsciiWord(input.charCodeAt(end));
}
