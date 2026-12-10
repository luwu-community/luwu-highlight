import type { LexicalString } from "@luwu/lexical-contract";

import { addCleanupFailure, cleanupError } from "./cleanup";
import { assertEpochLive, type ProviderEpoch } from "./lifecycle";
import {
  createMatchSubject,
  disposeMatchSubject,
  type MatchSubject,
  subjectContent,
  subjectRetainedBoundaryBytes,
} from "./subject";

interface StringRecord {
  readonly epoch: ProviderEpoch;
  subject: MatchSubject | null;
  subjectDisposed: (() => void) | null;
  unregister: (() => void) | null;
  disposed: boolean;
}

export interface StringLease {
  readonly handle: LexicalString;
  readonly subject: MatchSubject;
  readonly retainedContentCodeUnits: () => number;
  readonly retainedBoundaryBytes: () => number;
  readonly disposeOwned: () => void;
}

export interface StringTestingSnapshot {
  readonly disposed: boolean;
  readonly retainedContentCodeUnits: number;
  readonly retainedBoundaryBytes: number;
}

/**
 * The frozen handle carries its record in a private field instead of a
 * WeakMap entry: forged, proxied and foreign objects still fail the brand
 * check. `content` is a prototype getter; `dispose` stays an own closure so a
 * detached call keeps working.
 */
class OwnedString implements LexicalString {
  readonly #record: StringRecord;
  readonly dispose: () => void;

  constructor(record: StringRecord) {
    this.#record = record;
    this.dispose = () => disposeString(record);
    Object.freeze(this);
  }

  get content(): string {
    const record = OwnedString.recordOf(this);
    if (record === undefined) throw new Error("S3_STRING_FOREIGN");
    if (record.disposed || record.subject === null) {
      throw new Error("S3_STRING_DISPOSED");
    }
    assertEpochLive(record.epoch);
    return subjectContent(record.subject);
  }

  static recordOf(value: unknown): StringRecord | undefined {
    return typeof value === "object" && value !== null && #record in value
      ? (value as OwnedString).#record
      : undefined;
  }
}


function disposeString(record: StringRecord): void {
  if (record.disposed) return;
  record.disposed = true;
  const subject = record.subject;
  const subjectDisposed = record.subjectDisposed;
  const unregister = record.unregister;
  record.subject = null;
  record.subjectDisposed = null;
  record.unregister = null;

  let failures = 0;
  if (subject !== null) {
    try {
      disposeMatchSubject(subject);
    } catch {
      failures = addCleanupFailure(failures);
    }
    try {
      subjectDisposed?.();
    } catch {
      failures = addCleanupFailure(failures);
    }
  }
  try {
    unregister?.();
  } catch {
    failures = addCleanupFailure(failures);
  }
  if (failures > 0) throw cleanupError("S4_JS_STRING_DISPOSE", failures);
}

export function createSealedLexicalString(
  content: string,
  epoch: ProviderEpoch,
  unregister: () => void = () => undefined,
  subjectCreated?: () => void,
  subjectDisposed?: () => void,
): StringLease {
  assertEpochLive(epoch);
  const subject = createMatchSubject(content);
  try {
    subjectCreated?.();
    assertEpochLive(epoch);
  } catch (error) {
    let failures = 0;
    try {
      disposeMatchSubject(subject);
    } catch {
      failures = addCleanupFailure(failures);
    }
    try {
      subjectDisposed?.();
    } catch {
      failures = addCleanupFailure(failures);
    }
    if (failures > 0) {
      throw cleanupError("S4_JS_STRING_CONSTRUCTION", failures);
    }
    throw error;
  }
  const record: StringRecord = {
    epoch,
    subject,
    subjectDisposed: subjectDisposed ?? null,
    unregister,
    disposed: false,
  };
  const handle: LexicalString = new OwnedString(record);
  return Object.freeze({
    handle,
    subject,
    retainedContentCodeUnits: () =>
      record.subject === null ? 0 : subjectContent(record.subject).length,
    retainedBoundaryBytes: () =>
      record.subject === null ? 0 : subjectRetainedBoundaryBytes(record.subject),
    disposeOwned: () => disposeString(record),
  });
}

export function subjectForOwnedString(
  value: LexicalString,
  epoch: ProviderEpoch,
): MatchSubject {
  const record = OwnedString.recordOf(value);
  if (record === undefined || record.epoch !== epoch) {
    throw new Error("S3_STRING_FOREIGN");
  }
  if (record.disposed || record.subject === null) {
    throw new Error("S3_STRING_DISPOSED");
  }
  assertEpochLive(epoch);
  subjectContent(record.subject);
  return record.subject;
}

export function disposeOwnedStringAfterFailure(

  value: LexicalString,
  epoch: ProviderEpoch,
): void {
  const record = OwnedString.recordOf(value);
  // Use the private lease, never a caller's public cleanup callback. Disposal
  // remains idempotent if execution already retired the line or provider.
  if (record?.epoch === epoch) disposeString(record);
}

export function inspectStringRecordForTesting(
  value: LexicalString,
): StringTestingSnapshot {
  const record = OwnedString.recordOf(value);
  if (record === undefined) throw new Error("S4_JS_PROVIDER_FOREIGN");
  return Object.freeze({
    disposed: record.disposed,
    retainedContentCodeUnits: record.subject === null
      ? 0
      : subjectContent(record.subject).length,
    retainedBoundaryBytes: record.subject === null
      ? 0
      : subjectRetainedBoundaryBytes(record.subject),
  });
}
