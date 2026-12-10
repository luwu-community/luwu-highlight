import type { LexicalProvider } from "./contract";

import type { VerifiedSealedArtifact } from "./artifact";
import type { ProviderCaches } from "./combined";
import type { ProviderEpoch } from "./lifecycle";
import type { ScannerExecutor } from "./nativeExecutor";
import type { ScannerLease } from "./scanner";
import type { StringLease } from "./string";

export interface SealedJsTestingHooks {
  readonly createExecutor?: (
    source: string,
    createDefault: () => ScannerExecutor,
  ) => ScannerExecutor;
  readonly subjectCreated?: (kind: "owned" | "primitive") => void;
  readonly subjectDisposed?: (kind: "owned" | "primitive") => void;
  /**
   * Forces the lookbehind strategy instead of the engine probe, so one test
   * process can check both exact paths (guarded on JavaScriptCore, native on
   * V8 and SpiderMonkey).
   */
  readonly guardMode?: "guarded" | "native";
}

export interface ProviderRecord {
  readonly epoch: ProviderEpoch;
  verified: VerifiedSealedArtifact | null;
  readonly scanners: Set<ScannerLease>;
  readonly strings: Set<StringLease>;
  hooks: SealedJsTestingHooks | undefined;
  /** Built main alternations and source analyses (bounded; see combined.ts). */
  readonly caches: ProviderCaches;
  /** Lookbehind strategy, fixed at creation (engineProbe.ts). */
  readonly guarded: boolean;
}

const providerRecords = new WeakMap<LexicalProvider, ProviderRecord>();

export function registerProviderRecord(
  provider: LexicalProvider,
  record: ProviderRecord,
): void {
  if (providerRecords.has(provider)) throw new Error("S4_JS_PROVIDER_FOREIGN");
  providerRecords.set(provider, record);
}

export function providerRecordFor(provider: LexicalProvider): ProviderRecord {
  const record = providerRecords.get(provider);
  if (record === undefined) throw new Error("S4_JS_PROVIDER_FOREIGN");
  return record;
}
