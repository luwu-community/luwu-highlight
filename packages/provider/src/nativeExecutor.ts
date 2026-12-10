import type { LexicalCapture } from "./contract";

import type { RuntimePlan } from "./artifact";

import { captureIndices } from "./capture";
import {
  type FinderAlternative,
  markCombinable,
  markMemoizable,
  nativeStartFor,
  type StrippedPattern,
  stripCaptureGroups,
  strippedForPlan,
} from "./combined";
import { LIGHT_CHECKS } from "./features";
import {
  GUARD_NONE,
  type GuardedForm,
  guardedForm,
  searchGuardFirst,
  searchRemainderFirst,
} from "./guards";
import { type MatchSubject, subjectContent } from "./subject";

export interface ExecutorMatch {
  readonly captureIndices: LexicalCapture[];
}

export interface ScannerExecutor {
  match(subject: MatchSubject, startPosition: number): ExecutorMatch | null;
  dispose(): void;
}

export function validateRequestedStart(input: string, startPosition: number): void {
  if (
    !Number.isSafeInteger(startPosition) ||
    startPosition < 0 ||
    startPosition > input.length
  ) throw new Error("S3_REQUESTED_START");
}

/** A plan's guarded form plus the capture-free finder source of each part. */
interface GuardedPlan {
  readonly form: GuardedForm;
  /** Per part; null when the executor must run on its own (guard-first parts). */
  readonly finder: readonly StrippedPattern[] | null;
}

// Per sealed plan object: bounded by the plan count and released with the
// verified artifact, like strippedForPlan.
const guardedByPlan = new WeakMap<object, GuardedPlan | null>();

function guardedForPlan(plan: RuntimePlan, stripped: StrippedPattern): GuardedPlan | null {
  let guarded = guardedByPlan.get(plan);
  if (guarded === undefined) {
    guarded = buildGuardedPlan(plan.pattern, stripped);
    guardedByPlan.set(plan, guarded);
  }
  return guarded;
}

function buildGuardedPlan(pattern: string, stripped: StrippedPattern): GuardedPlan | null {
  const form = guardedForm(pattern, stripped.groups);
  if (form === null) return null;
  try {
    // Every part must compile on its own; otherwise keep the pattern native.
    for (const part of form.parts) new RegExp(part.source, "dgv");
  } catch {
    return null;
  }
  let finder: StrippedPattern[] | null = null;
  if (!form.parts.some((part) => part.guardFirst)) {
    finder = [];
    for (const part of form.parts) {
      // A multi-part form has no groups at all (guardedForm), so only a
      // single remainder can carry the pattern's groups.
      const partStripped = form.parts.length === 1
        ? stripCaptureGroups(part.source)
        : { source: part.source, groups: 0 };
      const expected = form.parts.length === 1 ? stripped.groups : 0;
      if (partStripped === null || partStripped.groups !== expected) {
        finder = null;
        break;
      }
      finder.push(Object.freeze(partStripped));
    }
  }
  return Object.freeze({ form, finder: finder === null ? null : Object.freeze(finder) });
}

/** One searchable part of a guarded pattern (see guards.ts). */
interface PartSearch {
  readonly kind: number;
  readonly guardFirst: boolean;
  /** "dgv": leftmost search of the remainder, also the capture re-run. */
  readonly search: RegExp;
  /** "dyv": the remainder at one position (guard-first parts only). */
  readonly sticky: RegExp | null;
}

function searchPart(part: PartSearch, input: string, from: number): RegExpExecArray | null {
  if (part.kind === GUARD_NONE) {
    part.search.lastIndex = from;
    return part.search.exec(input);
  }
  return part.guardFirst
    ? searchGuardFirst(part.kind, part.sticky!, input, from)
    : searchRemainderFirst(part.kind, part.search, input, from);
}

export function createNativeExecutor(plan: RuntimePlan, guarded = false): ScannerExecutor {
  if (!LIGHT_CHECKS && (plan.variant !== -1 || plan.flags !== "dgv")) throw new Error("S3_NATIVE_PLAN");
  // The plan's compiled RegExp, shared by every executor of the plan: every use sets lastIndex first.
  const expression = plan.expression;
  const stripped = strippedForPlan(plan, plan.pattern);
  const guardedPlan = guarded && stripped !== null ? guardedForPlan(plan, stripped) : null;
  const parts: readonly PartSearch[] | null = guardedPlan === null
    ? null
    : guardedPlan.form.parts.map((part) => ({
      kind: part.kind,
      guardFirst: part.guardFirst,
      search: new RegExp(part.source, "dgv"),
      sticky: part.guardFirst ? new RegExp(part.source, "dyv") : null,
    }));
  let disposed = false;
  const executor: ScannerExecutor = {
    match(subject, startPosition) {
      if (disposed) throw new Error("S3_EXECUTOR_DISPOSED");
      const input = subjectContent(subject);
      validateRequestedStart(input, startPosition);
      const from = nativeStartFor(input, startPosition);
      let result: RegExpExecArray | null;
      if (parts === null) {
        expression.lastIndex = from;
        result = expression.exec(input);
      } else {
        // Leftmost part match; on a tie the earlier part wins, as the
        // pattern's own alternation does at one position.
        result = searchPart(parts[0]!, input, from);
        for (let index = 1; index < parts.length; index += 1) {
          const candidate = searchPart(parts[index]!, input, from);
          if (candidate !== null && (result === null || candidate.index < result.index)) result = candidate;
        }
      }
      if (result === null) return null;
      if (result.indices?.[0] === undefined) throw new Error("S3_REGEXP_INDICES");
      // One part keeps the pattern's groups (a reopened group included); a
      // multi-part form has none, so its captures are the whole match.
      const captures = captureIndices(subject, result.indices);
      return { captureIndices: captures };
    },
    dispose() {
      disposed = true;
      if (parts !== null) {
        for (const part of parts) {
          part.search.lastIndex = 0;
          if (part.sticky !== null) part.sticky.lastIndex = 0;
        }
      }
    },
  };
  let alternatives: readonly FinderAlternative[] | null = null;
  if (stripped !== null && guardedPlan === null) {
    alternatives = [{ source: stripped.source, groups: stripped.groups, guard: GUARD_NONE, expression }];
  } else if (guardedPlan !== null && guardedPlan.finder !== null) {
    const finder = guardedPlan.finder;
    alternatives = finder.map((part, index) => ({
      source: part.source,
      groups: part.groups,
      guard: guardedPlan.form.parts[index]!.kind,
      expression: parts![index]!.search,
    }));
  }
  markCombinable(executor, { pattern: plan.pattern, alternatives });
  markMemoizable(executor);
  return executor;
}
