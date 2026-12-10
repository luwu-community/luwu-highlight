import type {
  LexicalCapture,
  LexicalMatch,
  LexicalScanner,
  LexicalString,
} from "@luwu/lexical-contract";

import { addCleanupFailure, cleanupError } from "./cleanup";
import {
  buildCombinedPlan,
  COMBINE_AFTER_CALLS,
  type CombinedPlan,
  findInGroup,
  type GroupWinner,
} from "./combined";
import { assertEpochLive, type ProviderEpoch } from "./lifecycle";
import type { ExecutorMatch, ScannerExecutor } from "./nativeExecutor";
import { validateRequestedStart } from "./nativeExecutor";
import {
  createMatchSubject,
  disposeMatchSubject,
  type MatchSubject,
  subjectContent,
} from "./subject";
import { disposeOwnedStringAfterFailure, subjectForOwnedString } from "./string";

interface ScannerRecord {
  readonly epoch: ProviderEpoch;
  executors: ScannerExecutor[] | null;
  /** Built on the first search, rebuilt once when combining; released on dispose. */
  plan: CombinedPlan | null;
  /** Searches served before combining; COMBINE_AFTER_CALLS once combined. */
  calls: number;
  /** The provider's record of compiled main alternations, if any. */
  compiledSources: Set<string> | null;
  /**
   * Last search on memoSubject: slot 0 is the heavy group, slot 1 + k the
   * k-th separate executor. memoFrom is the search start (-1: none).
   */
  memoSubject: MatchSubject | null;
  memoFrom: Float64Array | null;
  memoResult: (GroupWinner | ExecutorMatch | null)[] | null;
  subjectCreated: (() => void) | null;
  subjectDisposed: (() => void) | null;
  unregister: (() => void) | null;
  disposed: boolean;
}

export interface ScannerLease {
  readonly handle: LexicalScanner;
  readonly retainedExecutorCount: () => number;
  readonly disposeOwned: () => void;
}

export interface ScannerTestingSnapshot {
  readonly disposed: boolean;
  readonly retainedExecutorCount: number;
}

const scannerRecords = new WeakMap<LexicalScanner, ScannerRecord>();

function disposeScanner(record: ScannerRecord): void {
  if (record.disposed) return;
  record.disposed = true;
  const executors = record.executors;
  const unregister = record.unregister;
  record.executors = null;
  record.plan = null;
  record.compiledSources = null;
  record.memoSubject = null;
  record.memoFrom = null;
  record.memoResult = null;
  record.subjectCreated = null;
  record.subjectDisposed = null;
  record.unregister = null;

  let failures = 0;
  if (executors !== null) {
    for (const executor of executors) {
      try {
        executor.dispose();
      } catch {
        failures = addCleanupFailure(failures);
      }
    }
    executors.length = 0;
  }
  try {
    unregister?.();
  } catch {
    failures = addCleanupFailure(failures);
  }
  if (failures > 0) throw cleanupError("S4_JS_SCANNER_DISPOSE", failures);
}

function assertScannerSubjectLive(record: ScannerRecord, subject: MatchSubject): void {
  if (record.disposed || record.executors === null) {
    throw new Error("S3_SCANNER_DISPOSED");
  }
  assertEpochLive(record.epoch);
  subjectContent(subject);
}

/**
 * A memoized result can be returned by more than one call, so its captures
 * are frozen when it is stored; a caller changing one result then cannot
 * change what a later call returns. Results computed for a single call stay
 * fresh and unfrozen, like Oniguruma's (D-013 item 2).
 */
function shareable<T extends { readonly captureIndices: readonly LexicalCapture[] }>(result: T): T {
  for (const capture of result.captureIndices) Object.freeze(capture);
  Object.freeze(result.captureIndices);
  return result;
}

function findNextMatchForSubject(
  record: ScannerRecord,
  subject: MatchSubject,
  startPosition: number,
  options: number,
): LexicalMatch | null {
  if (record.disposed || record.executors === null) {
    throw new Error("S3_SCANNER_DISPOSED");
  }
  assertEpochLive(record.epoch);
  if (options !== 0) throw new Error("S3_OPTIONS");
  const input = subjectContent(subject);
  validateRequestedStart(input, startPosition);
  const executors = record.executors;
  let plan = record.plan;
  if (plan === null || record.calls === COMBINE_AFTER_CALLS - 1) {
    plan = record.plan = buildCombinedPlan(executors, plan !== null, record.compiledSources);
    record.calls = plan.combined ? COMBINE_AFTER_CALLS : 0;
    record.memoSubject = null;
    record.memoFrom = new Float64Array(1 + plan.separate.length).fill(-1);
    record.memoResult = new Array<GroupWinner | ExecutorMatch | null>(1 + plan.separate.length).fill(null);
  }
  if (record.calls < COMBINE_AFTER_CALLS) record.calls += 1;
  const memoFrom = record.memoFrom!;
  const memoResult = record.memoResult!;
  if (record.memoSubject !== subject && (plan.heavy !== null || plan.separate.length > 0)) {
    record.memoSubject = subject;
    memoFrom.fill(-1);
  }

  let bestIndex = -1;
  let bestStart = 0;
  let bestCaptures: LexicalMatch["captureIndices"] | null = null;
  const main = plan.main === null ? null : findInGroup(plan.main, subject, input, startPosition);
  if (main !== null) {
    bestIndex = main.slot;
    bestStart = main.start;
    bestCaptures = main.captureIndices;
  }

  // A leftmost search from `from` <= start that found nothing, or found a
  // match at or after start, is also the leftmost search from start.
  const heavy = plan.heavy;
  if (
    heavy !== null &&
    !(bestIndex >= 0 && bestStart === startPosition && bestIndex < heavy.altSlot[0]!)
  ) {
    let winner: GroupWinner | null;
    const from = memoFrom[0]!;
    const memo = memoResult[0] as GroupWinner | null;
    if (from >= 0 && from <= startPosition && (memo === null || memo.start >= startPosition)) {
      winner = memo;
    } else {
      winner = findInGroup(heavy, subject, input, startPosition);
      if (winner !== null) shareable(winner);
      memoFrom[0] = startPosition;
      memoResult[0] = winner;
    }
    if (
      winner !== null &&
      (bestIndex < 0 || winner.start < bestStart || (winner.start === bestStart && winner.slot < bestIndex))
    ) {
      bestIndex = winner.slot;
      bestStart = winner.start;
      bestCaptures = winner.captureIndices;
    }
  }

  // Executors outside the alternations (bounded families, test hooks) run in
  // scanner order with the original early exit, then merge by (start, index).
  const separate = plan.separate;
  for (let k = 0; k < separate.length; k += 1) {
    const index = separate[k]!;
    if (bestIndex >= 0 && bestIndex < index && bestStart === startPosition) break;
    let match: ExecutorMatch | null;
    const from = memoFrom[k + 1]!;
    const memo = memoResult[k + 1] as ExecutorMatch | null;
    if (
      plan.separateMemoizable[k] === 1 && from >= 0 && from <= startPosition &&
      (memo === null || (memo.captureIndices[0]?.start ?? -1) >= startPosition)
    ) {
      match = memo;
    } else {
      match = executors[index]!.match(subject, startPosition);
      assertScannerSubjectLive(record, subject);
      if (match !== null && plan.separateMemoizable[k] === 1) shareable(match);
      memoFrom[k + 1] = startPosition;
      memoResult[k + 1] = match;
    }
    if (match === null) continue;
    const captureIndices = match.captureIndices;
    const whole = captureIndices[0];
    const start = whole?.start;
    assertScannerSubjectLive(record, subject);
    if (start === undefined) continue;
    if (
      bestIndex < 0 || start < bestStart ||
      (start === bestStart && index < bestIndex)
    ) {
      bestIndex = index;
      bestStart = start;
      bestCaptures = captureIndices;
    }
  }
  assertScannerSubjectLive(record, subject);
  if (bestCaptures === null) return null;
  // A fresh result object per call; its captures are unfrozen unless they
  // came from the memo (see shareable).
  return { index: bestIndex, captureIndices: bestCaptures };
}

function findNextMatch(
  record: ScannerRecord,
  value: string | LexicalString,
  startPosition: number,
  options: number,
): LexicalMatch | null {
  if (record.disposed || record.executors === null) {
    throw new Error("S3_SCANNER_DISPOSED");
  }
  assertEpochLive(record.epoch);
  if (typeof value !== "string") {
    if (options !== 0) throw new Error("S3_OPTIONS");
    const subject = subjectForOwnedString(value, record.epoch);
    // Bad arguments do not invalidate a caller-owned line. Once execution
    // begins, TextMate may abandon the line without reaching its dispose call.
    validateRequestedStart(subjectContent(subject), startPosition);
    try {
      return findNextMatchForSubject(record, subject, startPosition, options);
    } catch (error) {
      try { disposeOwnedStringAfterFailure(value, record.epoch); } catch {
        // Private cleanup has already cleared references and unregistered the
        // lease. Preserve the original lexical error over observer failures.
      }
      throw error;
    }
  }

  const subjectCreated = record.subjectCreated;
  const subjectDisposed = record.subjectDisposed;
  const subject = createMatchSubject(value);
  try {
    subjectCreated?.();
    return findNextMatchForSubject(record, subject, startPosition, options);
  } finally {
    disposeMatchSubject(subject);
    subjectDisposed?.();
  }
}

export function createSealedLexicalScanner(
  executors: ScannerExecutor[],
  epoch: ProviderEpoch,
  unregister: () => void = () => undefined,
  subjectCreated?: () => void,
  subjectDisposed?: () => void,
  compiledSources?: Set<string>,
): ScannerLease {
  assertEpochLive(epoch);
  const record: ScannerRecord = {
    epoch,
    executors,
    plan: null,
    calls: 0,
    compiledSources: compiledSources ?? null,
    memoSubject: null,
    memoFrom: null,
    memoResult: null,
    subjectCreated: subjectCreated ?? null,
    subjectDisposed: subjectDisposed ?? null,
    unregister,
    disposed: false,
  };
  const handle: LexicalScanner = Object.freeze({
    findNextMatchSync: (
      value: string | LexicalString,
      startPosition: number,
      options: number,
    ) => findNextMatch(record, value, startPosition, options),
    dispose: () => disposeScanner(record),
  });
  scannerRecords.set(handle, record);
  return Object.freeze({
    handle,
    retainedExecutorCount: () => record.executors?.length ?? 0,
    disposeOwned: () => disposeScanner(record),
  });
}

export function inspectScannerRecordForTesting(
  scanner: LexicalScanner,
): ScannerTestingSnapshot {
  const record = scannerRecords.get(scanner);
  if (record === undefined) throw new Error("S4_JS_PROVIDER_FOREIGN");
  return Object.freeze({
    disposed: record.disposed,
    retainedExecutorCount: record.executors?.length ?? 0,
  });
}
