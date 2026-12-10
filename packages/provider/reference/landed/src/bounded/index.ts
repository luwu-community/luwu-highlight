import type {
  BoundedFamilyId,
  SealedStaticPlan,
} from "@luwu/lexical-contract";

import type { VerifiedSealedArtifact } from "../artifact";
import { markMemoizable } from "../combined";
import type { ScannerExecutor } from "../nativeExecutor";
import { createComplexTypeScopeEnd } from "./complexTypeScopeEnd";
import { createDeclarationEnd } from "./declarationEnd";
import { createIdentifierBeforeColon } from "./identifierBeforeColon";
import type { BoundedWork, WorkObserver } from "./shared";

export type { BoundedWork } from "./shared";

const GRAMMAR_SHA256 =
  "4d865e6baf6dede4962e5e0e7da0e00c6d5cbb2a0314ddf79a10a7d8ebd7286f";

export interface BoundedAuthority {
  grammarSha256: string;
  planId: string;
  scannerSource: string;
  scannerSourceSha256: string;
  familyId: string;
  owners: readonly string[];
}

interface FrozenShape {
  readonly familyId: BoundedFamilyId;
  readonly scannerSource: string;
  readonly scannerSourceSha256: string;
  readonly owners: readonly string[];
}

const SHAPES: Readonly<Record<string, FrozenShape>> = Object.freeze({
  a2d696a562278b9d4f443c0347ae05992768598ded6b67536387da9a0a92970c: Object.freeze({
    familyId: "luwu-declaration-end-v1",
    scannerSource: "(?=\\s*[=;,]|\\s*$)",
    scannerSourceSha256: "250d378bef8f2c63c2d7b83c3aa667976e037efe0bc90141e9b78c20d692501a",
    owners: Object.freeze([
      "/repository/const-declaration/patterns/2/end|/repository/const-declaration/patterns/2|end",
      "/repository/private-declaration/patterns/2/end|/repository/private-declaration/patterns/2|end",
      "/repository/public-declaration/patterns/2/end|/repository/public-declaration/patterns/2|end",
    ]),
  }),
  "4ccd011fcb5ee8ad52e5119f13e51505d80b227f4f59302d85a62cda798dde77": Object.freeze({
    familyId: "luwu-declaration-end-v1",
    scannerSource: "(?=\\s*in\\b|\\s*[=,]|\\s*$)",
    scannerSourceSha256: "560c5f1a114cce0f2c62a412f51ad91fabbc62b3203b1ae253026ef1f4db5aa6",
    owners: Object.freeze(["/repository/for-loop/patterns/0/end|/repository/for-loop/patterns/0|end"]),
  }),
  "6a98f4f5d2c8556653c3684e06e425c7c3b8a2875ccefb05b9fd376080d701f5": Object.freeze({
    familyId: "luwu-complex-type-scope-end-v1",
    scannerSource: "(?=[),}\\]](?!\\s*[&|]))|(?=\\s*;)|(?=\\s*(?:[*+%^]|\\/\\/?|(?<!\\.)\\.\\.(?!\\.)|-(?![->`])|~=|==))|(?=\\s*\\b(?:and|or|break|class|const|continue|do|else|elseif|end|for|function|if|in|local|public|repeat|return|then|until|while)\\b)|(?=^\\s*$)|(?=^\\s*(?:@|\\b(?:export\\s+)?type\\b))|(?=^\\s*[a-zA-Z_][a-zA-Z0-9_]*(?:\\.[a-zA-Z_][a-zA-Z0-9_]*)*\\s*(?:(?:[+\\-*/%^]|\\.\\.)?=(?!=)|\\(|\\[|:))",
    scannerSourceSha256: "6e2834b243b6bd2c43bc52cfb3490a670ff8207cee7f66bc4ad75e3d8112bc7b",
    owners: Object.freeze(["/repository/type_cast/end|/repository/type_cast|end"]),
  }),
  be906a8e6894be22fe934df1e1897b6618f9e7211f2b49fdaf611166db7e9274: Object.freeze({
    familyId: "luwu-declaration-end-v1",
    scannerSource: "(?=\\s*do\\b|\\s*[=;,]|\\s*$)",
    scannerSourceSha256: "751de4aaef52e52699a05f5f43dbecef042f772c1afb1719d2a947d1c34d8028",
    owners: Object.freeze(["/repository/local-declaration/patterns/2/end|/repository/local-declaration/patterns/2|end"]),
  }),
  "395c400996d8ea84ee6a7111a883908d5a6108a76f94fe7c52637f2033076826": Object.freeze({
    familyId: "luwu-declaration-end-v1",
    scannerSource: "(?=\\s*do\\b|\\s*[=;]|\\s*$)",
    scannerSourceSha256: "b6d8254c8cda428ea54e2a88dba81771cf86b11125edb311e4236664f5e4ff84",
    owners: Object.freeze(["/repository/local-declaration/end|/repository/local-declaration|end"]),
  }),
  "453572c3e3998a793bbb798bdf2bab2695355ac616c282623fdd06ab057283bd": Object.freeze({
    familyId: "luwu-complex-type-scope-end-v1",
    scannerSource: "(?=[),}\\]](?!\\s*[&|]))|(?=\\s*;)|(?=\\s*(?:[*+%^]|\\/\\/?|(?<!\\.)\\.\\.(?!\\.)|-(?![->`])|~=|==))|(?=\\s*\\b(?:and|or|break|class|const|continue|do|else|elseif|end|for|function|if|in|local|public|private|repeat|return|then|until|while)\\b)|(?=^\\s*$)|(?=^\\s*(?:@|\\b(?:export\\s+)?type\\b))|(?=^\\s*[a-zA-Z_][a-zA-Z0-9_]*(?:\\.[a-zA-Z_][a-zA-Z0-9_]*)*\\s*(?:(?:[+\\-*/%^]|\\.\\.)?=(?!=)|\\(|\\[|:))",
    scannerSourceSha256: "f6a712cd6e5781b9331113320cf74f9e08516c50eb9e4b67656fc1981b132a7f",
    owners: Object.freeze(["/repository/type-alias-declaration/end|/repository/type-alias-declaration|end"]),
  }),
  "198dfe3330648d56f48747c2440f7c58497d49d2f30873920cc8d9593bc569a2": Object.freeze({
    familyId: "luwu-identifier-before-colon-v1",
    scannerSource: "[a-zA-Z_][a-zA-Z0-9_]*(?=\\s*:)",
    scannerSourceSha256: "f7e761f17b028f8ba8fc0ce694f97fde8ea7e11cf8f13a2340ff884d4b40dae7",
    owners: Object.freeze(["/repository/class-declaration/patterns/3/patterns/2/match|/repository/class-declaration/patterns/3/patterns/2|match"]),
  }),
  "79abff7b506e9b973896a021b2775481e76df8c8869d1722b7c90091b2424113": Object.freeze({
    familyId: "luwu-declaration-end-v1",
    scannerSource: "(?=\\s*[=;]|\\s*$)",
    scannerSourceSha256: "ff403a73ab46214b15e0e4caa26174ad201f952dc950af7a7b84542075ccecdb",
    owners: Object.freeze([
      "/repository/const-declaration/end|/repository/const-declaration|end",
      "/repository/private-declaration/end|/repository/private-declaration|end",
      "/repository/public-declaration/end|/repository/public-declaration|end",
    ]),
  }),
});

function exact(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function boundedAuthorityForPlan(
  verified: VerifiedSealedArtifact,
  plan: SealedStaticPlan,
): BoundedAuthority {
  if (plan.executionRequirement.kind !== "deterministic-bounded") {
    throw new Error("S3_BOUNDED_SHAPE");
  }
  const owners = verified.ownersForPlan(plan.planId);
  return {
    grammarSha256: verified.artifact.payload.grammarSha256,
    planId: plan.planId,
    scannerSource: plan.scannerSource,
    scannerSourceSha256: plan.scannerSourceSha256,
    familyId: plan.executionRequirement.familyId,
    owners,
  };
}

function validateAuthority(authority: BoundedAuthority): FrozenShape {
  const shape = SHAPES[authority.planId];
  if (
    shape === undefined || authority.grammarSha256 !== GRAMMAR_SHA256 ||
    authority.familyId !== shape.familyId || authority.scannerSource !== shape.scannerSource ||
    authority.scannerSourceSha256 !== shape.scannerSourceSha256 ||
    !exact(authority.owners, shape.owners)
  ) throw new Error("S3_BOUNDED_SHAPE");
  return shape;
}

export function createBoundedExecutor(
  verified: VerifiedSealedArtifact,
  plan: SealedStaticPlan,
  observer?: WorkObserver,
  suppliedAuthority?: BoundedAuthority,
): ScannerExecutor {
  const derived = boundedAuthorityForPlan(verified, plan);
  const authority = suppliedAuthority ?? derived;
  if (
    authority.planId !== derived.planId || authority.grammarSha256 !== derived.grammarSha256 ||
    authority.scannerSource !== derived.scannerSource ||
    authority.scannerSourceSha256 !== derived.scannerSourceSha256 ||
    authority.familyId !== derived.familyId || !exact(authority.owners, derived.owners)
  ) throw new Error("S3_BOUNDED_SHAPE");
  const shape = validateAuthority(authority);
  const algorithm = shape.familyId === "luwu-declaration-end-v1"
    ? createDeclarationEnd(plan.planId, observer)
    : shape.familyId === "luwu-identifier-before-colon-v1"
      ? createIdentifierBeforeColon(observer)
      : createComplexTypeScopeEnd(plan.planId, observer);
  let disposed = false;
  const executor: ScannerExecutor = {
    match(input, startPosition) {
      if (disposed) throw new Error("S3_EXECUTOR_DISPOSED");
      return algorithm.match(input, startPosition);
    },
    dispose() {
      disposed = true;
    },
  };
  // Observed executors report work per call; keep every call observable.
  if (observer === undefined) markMemoizable(executor);
  return executor;
}
