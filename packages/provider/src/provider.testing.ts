import type {
  LexicalProvider,
  LexicalProviderFactory,
  LexicalScanner,
  LexicalString,
  SealedJsProviderInput,
} from "./contract";

import type { AssetPin } from "./artifact";
import { ASSET_G_PIN } from "./assetGPin";
import { createSealedJsProviderFactoryInternal } from "./provider";
import {
  providerRecordFor,
  type SealedJsTestingHooks,
} from "./providerState";
import { inspectScannerRecordForTesting } from "./scanner";
import { inspectStringRecordForTesting } from "./string";

export type { SealedJsTestingHooks } from "./providerState";

export interface SealedJsTestingSnapshot {
  readonly verifiedArtifactCount: number;
  readonly liveScannerCount: number;
  readonly liveStringCount: number;
  readonly retainedExecutorCount: number;
  readonly retainedContentCodeUnits: number;
  readonly retainedBoundaryBytes: number;
}

export interface SealedJsStringTestingSnapshot {
  readonly disposed: boolean;
  readonly retainedContentCodeUnits: number;
  readonly retainedBoundaryBytes: number;
}

export interface SealedJsScannerTestingSnapshot {
  readonly disposed: boolean;
  readonly retainedExecutorCount: number;
}

function normalizeHooks(hooks: SealedJsTestingHooks): SealedJsTestingHooks {
  const normalized: {
    createExecutor?: NonNullable<SealedJsTestingHooks["createExecutor"]>;
    subjectCreated?: NonNullable<SealedJsTestingHooks["subjectCreated"]>;
    subjectDisposed?: NonNullable<SealedJsTestingHooks["subjectDisposed"]>;
    guardMode?: NonNullable<SealedJsTestingHooks["guardMode"]>;
  } = {};
  if (hooks.createExecutor !== undefined) {
    normalized.createExecutor = hooks.createExecutor;
  }
  if (hooks.subjectCreated !== undefined) {
    normalized.subjectCreated = hooks.subjectCreated;
  }
  if (hooks.subjectDisposed !== undefined) {
    normalized.subjectDisposed = hooks.subjectDisposed;
  }
  if (hooks.guardMode === "guarded" || hooks.guardMode === "native") {
    normalized.guardMode = hooks.guardMode;
  } else if (hooks.guardMode !== undefined) {
    throw new Error("S4_JS_TESTING_GUARD_MODE");
  }
  return Object.freeze(normalized);
}

export function createSealedJsProviderFactoryForTesting(
  hooks: SealedJsTestingHooks,
  pin: AssetPin = ASSET_G_PIN,
): LexicalProviderFactory<SealedJsProviderInput> {
  return createSealedJsProviderFactoryInternal(normalizeHooks(hooks), pin);
}

export function inspectSealedJsProviderForTesting(
  provider: LexicalProvider,
): SealedJsTestingSnapshot {
  const record = providerRecordFor(provider);
  let retainedExecutorCount = 0;
  let retainedContentCodeUnits = 0;
  let retainedBoundaryBytes = 0;
  for (const scanner of record.scanners) {
    retainedExecutorCount += scanner.retainedExecutorCount();
  }
  for (const string of record.strings) {
    retainedContentCodeUnits += string.retainedContentCodeUnits();
    retainedBoundaryBytes += string.retainedBoundaryBytes();
  }
  return Object.freeze({
    verifiedArtifactCount: record.verified === null ? 0 : 1,
    liveScannerCount: record.scanners.size,
    liveStringCount: record.strings.size,
    retainedExecutorCount,
    retainedContentCodeUnits,
    retainedBoundaryBytes,
  });
}

export function inspectSealedJsStringForTesting(
  value: LexicalString,
): SealedJsStringTestingSnapshot {
  return inspectStringRecordForTesting(value);
}

export function inspectSealedJsScannerForTesting(
  scanner: LexicalScanner,
): SealedJsScannerTestingSnapshot {
  return inspectScannerRecordForTesting(scanner);
}
