import type {
  LexicalCapture,
  LexicalMatch,
  LexicalScanner,
  LexicalString,
} from "./contract";

import { addCleanupFailure, cleanupError } from "./cleanup";
import {
  buildCombinedPlan,
  COMBINE_AFTER_CALLS,
  type CombinedPlan,
  findInGroup,
  type GroupWinner,
  type ProviderCaches,
} from "./combined";
import { UNFROZEN_CAPTURES } from "./features";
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
  /** The provider's analysis caches and record of built main alternations, if any. */
  caches: ProviderCaches | null;
  /**
   * Last search on memoSubject: slot 0 is the heavy group, slot 1 + k the
   * k-th separate executor, the last slot the main group. memoFrom is the
   * search start (-1: none).
   */
  memoSubject: MatchSubject | null;
  memoFrom: Float64Array | null;
  memoResult: (GroupWinner | ExecutorMatch | null)[] | null;
  /**
   * Private (start, end, length) copy of a memoized result's captures, taken
   * when they are first returned; null while no caller has seen them.
   */
  memoSnapshot: (Float64Array | null)[] | null;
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
  record.caches = null;
  record.memoSubject = null;
  record.memoFrom = null;
  record.memoResult = null;
  record.memoSnapshot = null;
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
 * Memoized captures stay unfrozen and are never returned twice (B3).
 * The first caller gets the objects the executor built, and a private copy is
 * taken at that moment; a later reuse returns new objects built from the copy.
 * Every result's captures are therefore fresh per call, like Oniguruma's
 * (D-013 item 2), and a caller's change cannot reach another result.
 */
function exposeMemo(
  snapshots: (Float64Array | null)[],
  slot: number,
  captures: LexicalCapture[],
): LexicalCapture[] {
  const snapshot = snapshots[slot] ?? null;
  if (snapshot === null) {
    const copy = new Float64Array(captures.length * 3);
    for (let k = 0, o = 0; k < captures.length; k += 1, o += 3) {
      const capture = captures[k]!;
      copy[o] = capture.start;
      copy[o + 1] = capture.end;
      copy[o + 2] = capture.length;
    }
    snapshots[slot] = copy;
    return captures;
  }
  const fresh = new Array<LexicalCapture>(snapshot.length / 3);
  for (let k = 0, o = 0; o < snapshot.length; k += 1, o += 3) {
    fresh[k] = { start: snapshot[o]!, end: snapshot[o + 1]!, length: snapshot[o + 2]! };
  }
  return fresh;
}

/**
 * Landed behaviour (UNFROZEN_CAPTURES off): a memoized result can be returned
 * by more than one call, so its captures are frozen when stored.
 */
function shareable<T extends { readonly captureIndices: readonly LexicalCapture[] }>(result: T): T {
  for (const capture of result.captureIndices) Object.freeze(capture);
  Object.freeze(result.captureIndices);
  return result;
}

/** Match start of memoized captures, from the private copy once a caller has seen them. */
function memoMatchStart(captures: readonly LexicalCapture[], snapshot: Float64Array | null): number | undefined {
  if (snapshot === null) return captures[0]?.start;
  return snapshot.length > 0 ? snapshot[0] : undefined;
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
    plan = record.plan = buildCombinedPlan(executors, plan !== null, record.caches);
    record.calls = plan.combined ? COMBINE_AFTER_CALLS : 0;
    record.memoSubject = null;
    record.memoFrom = new Float64Array(2 + plan.separate.length).fill(-1);
    record.memoResult = new Array<GroupWinner | ExecutorMatch | null>(2 + plan.separate.length).fill(null);
    record.memoSnapshot = new Array<Float64Array | null>(2 + plan.separate.length).fill(null);
  }
  if (record.calls < COMBINE_AFTER_CALLS) record.calls += 1;
  const memoFrom = record.memoFrom!;
  const memoResult = record.memoResult!;
  const memoSnapshot = record.memoSnapshot!;
  const others = plan.heavy !== null || plan.separate.length > 0;
  if (record.memoSubject !== subject && others) {
    record.memoSubject = subject;
    memoFrom.fill(-1);
  }

  let bestIndex = -1;
  let bestStart = 0;
  let bestCaptures: LexicalMatch["captureIndices"] | null = null;
  // Memo slot the best captures came from, or -1 when they are fresh.
  let bestMemoSlot = -1;
  // Beside other executors the main group can lose a call, and its search then still answers later starts on
  // the line (the rule below). Without this, a line whose matches all come from a bounded executor rescans its
  // rest in the main group on every call. A result is dropped once returned, so its captures are handed out once.
  const mainSlot = memoFrom.length - 1;
  let main: GroupWinner | null = null;
  if (plan.main !== null) {
    const from = others ? memoFrom[mainSlot]! : -1;
    const memo = memoResult[mainSlot] as GroupWinner | null;
    if (from >= 0 && from <= startPosition && (memo === null || memo.start >= startPosition)) {
      main = memo;
    } else {
      main = findInGroup(plan.main, subject, input, startPosition);
      if (others) {
        memoFrom[mainSlot] = startPosition;
        memoResult[mainSlot] = main;
      }
    }
  }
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
      if (!UNFROZEN_CAPTURES && winner !== null) shareable(winner);
      memoFrom[0] = startPosition;
      memoResult[0] = winner;
      memoSnapshot[0] = null;
    }
    if (
      winner !== null &&
      (bestIndex < 0 || winner.start < bestStart || (winner.start === bestStart && winner.slot < bestIndex))
    ) {
      bestIndex = winner.slot;
      bestStart = winner.start;
      bestCaptures = winner.captureIndices;
      bestMemoSlot = 0;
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
      (memo === null || (memoMatchStart(memo.captureIndices, memoSnapshot[k + 1]!) ?? -1) >= startPosition)
    ) {
      match = memo;
    } else {
      match = executors[index]!.match(subject, startPosition);
      assertScannerSubjectLive(record, subject);
      if (!UNFROZEN_CAPTURES && match !== null && plan.separateMemoizable[k] === 1) shareable(match);
      memoFrom[k + 1] = startPosition;
      memoResult[k + 1] = match;
      memoSnapshot[k + 1] = null;
    }
    if (match === null) continue;
    const captureIndices = match.captureIndices;
    const start = memoMatchStart(captureIndices, memoSnapshot[k + 1]!);
    assertScannerSubjectLive(record, subject);
    if (start === undefined) continue;
    if (
      bestIndex < 0 || start < bestStart ||
      (start === bestStart && index < bestIndex)
    ) {
      bestIndex = index;
      bestStart = start;
      bestCaptures = captureIndices;
      bestMemoSlot = plan.separateMemoizable[k] === 1 ? k + 1 : -1;
    }
  }
  assertScannerSubjectLive(record, subject);
  if (bestCaptures === null) return null;
  if (main !== null && bestCaptures === main.captureIndices) memoFrom[mainSlot] = -1;
  if (UNFROZEN_CAPTURES && bestMemoSlot >= 0) bestCaptures = exposeMemo(memoSnapshot, bestMemoSlot, bestCaptures);
  // A fresh result object and fresh captures per call (see exposeMemo).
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
  caches?: ProviderCaches,
): ScannerLease {
  assertEpochLive(epoch);
  const record: ScannerRecord = {
    epoch,
    executors,
    plan: null,
    calls: 0,
    caches: caches ?? null,
    memoSubject: null,
    memoFrom: null,
    memoResult: null,
    memoSnapshot: null,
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
