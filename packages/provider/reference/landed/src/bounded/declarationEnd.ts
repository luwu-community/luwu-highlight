import type { BoundedAlgorithm, WorkObserver } from "./shared";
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

const MULTIPLIER = 16;
const CONSTANT = 64;

function config(planId: string): { readonly punctuation: string; readonly keyword: string | null } {
  switch (planId) {
    case "a2d696a562278b9d4f443c0347ae05992768598ded6b67536387da9a0a92970c":
      return { punctuation: "=;,", keyword: null };
    case "4ccd011fcb5ee8ad52e5119f13e51505d80b227f4f59302d85a62cda798dde77":
      return { punctuation: "=,", keyword: "in" };
    case "be906a8e6894be22fe934df1e1897b6618f9e7211f2b49fdaf611166db7e9274":
      return { punctuation: "=;,", keyword: "do" };
    case "395c400996d8ea84ee6a7111a883908d5a6108a76f94fe7c52637f2033076826":
      return { punctuation: "=;", keyword: "do" };
    case "79abff7b506e9b973896a021b2775481e76df8c8869d1722b7c90091b2424113":
      return { punctuation: "=;", keyword: null };
    default:
      throw new Error("S3_BOUNDED_SHAPE");
  }
}

export function createDeclarationEnd(
  planId: string,
  observer?: WorkObserver,
): BoundedAlgorithm {
  const authority = config(planId);
  return {
    match(subject, startPosition) {
      const input = subjectContent(subject);
      validateStart(input, startPosition);
      const work = newWork(observer);
      let position = startPosition;
      while (position <= input.length) {
        addCandidateChecks(work);
        let cursor = position;
        let sawLf = false;
        while (cursor < input.length) {
          addInspectedUnits(work);
          const unit = input.charCodeAt(cursor);
          if (!isAsciiSpace(unit)) break;
          sawLf ||= unit === 0x0a;
          cursor += 1;
          addStateTransitions(work);
        }
        const atEnd = cursor === input.length;
        const punctuation = !atEnd && authority.punctuation.includes(input[cursor]!);
        const keyword = authority.keyword !== null &&
          literalAt(input, cursor, authority.keyword, work) &&
          hasTrailingBoundary(input, cursor + authority.keyword.length, work);
        if (atEnd || sawLf || punctuation || keyword) {
          addEmittedMatches(work);
          return finish(work, MULTIPLIER, CONSTANT, observer, zeroCapture(position));
        }
        position = cursor > position ? cursor : position + 1;
        addStateTransitions(work);
      }
      return finish(work, MULTIPLIER, CONSTANT, observer, null);
    },
  };
}
