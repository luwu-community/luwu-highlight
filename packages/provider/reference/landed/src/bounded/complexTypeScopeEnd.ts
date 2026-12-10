import {
  buildComplexTypeBoundaryIndex,
  type ComplexTypeVariant,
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
const BASE_PLAN_ID =
  "6a98f4f5d2c8556653c3684e06e425c7c3b8a2875ccefb05b9fd376080d701f5";
const PRIVATE_PLAN_ID =
  "453572c3e3998a793bbb798bdf2bab2695355ac616c282623fdd06ab057283bd";
const BUILD_BASE = (content: string) => buildComplexTypeBoundaryIndex(content, "base");
const BUILD_PRIVATE = (content: string) => buildComplexTypeBoundaryIndex(content, "private");

function variantForPlan(planId: string): ComplexTypeVariant {
  if (planId === BASE_PLAN_ID) return "base";
  if (planId === PRIVATE_PLAN_ID) return "private";
  throw new Error("S3_BOUNDED_SHAPE");
}

export function createComplexTypeScopeEnd(
  planId: string,
  observer?: WorkObserver,
): BoundedAlgorithm {
  const variant = variantForPlan(planId);
  const unobservedBuilder = variant === "base" ? BUILD_BASE : BUILD_PRIVATE;
  return {
    match(subject, startPosition) {
      const input = subjectContent(subject);
      validateStart(input, startPosition);
      const work = newWork(observer);
      const index = getComplexTypeBoundaryIndex(
        subject,
        variant,
        work === undefined
          ? unobservedBuilder
          : (content) => buildComplexTypeBoundaryIndex(content, variant, work),
      );
      const position = index.values[startPosition]!;
      addStateTransitions(work);
      if (position === index.sentinel) {
        return finish(work, MULTIPLIER, CONSTANT, observer, null);
      }
      addEmittedMatches(work);
      return finish(work, MULTIPLIER, CONSTANT, observer, zeroCapture(position));
    },
  };
}
