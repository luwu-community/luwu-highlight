import {
  buildComplexTypeBoundaryIndex,
  compileComplexType,
  type ComplexTypeShape,
} from "./complexTypeBoundaryIndex";
import type { BoundedAlgorithm, WorkObserver } from "./shared";
import {
  addEmittedMatches,
  addStateTransitions,
  finish,
  newWork,
  validateStart,
  zeroCapture,
} from "./shared";
import {
  getComplexTypeBoundaryIndex,
  subjectContent,
} from "../subject";

const MULTIPLIER = 128;
const CONSTANT = 256;

// The slot keys this variant's per-line table; the asset's variant index serves, so two shapes never share one.
export function createComplexTypeScopeEnd(
  shape: ComplexTypeShape,
  slot: number,
  observer?: WorkObserver,
): BoundedAlgorithm {
  const compiled = compileComplexType(shape);
  const build = (input: string) => buildComplexTypeBoundaryIndex(input, compiled);
  return {
    match(subject, startPosition) {
      const input = subjectContent(subject);
      validateStart(input, startPosition);
      const work = newWork(observer);
      const index = getComplexTypeBoundaryIndex(subject, slot, build);
      const position = index.successorAt(startPosition, work);
      addStateTransitions(work);
      if (position < 0) {
        return finish(work, MULTIPLIER, CONSTANT, observer, null);
      }
      addEmittedMatches(work);
      return finish(work, MULTIPLIER, CONSTANT, observer, zeroCapture(position));
    },
  };
}
