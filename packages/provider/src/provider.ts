import type {
  LexicalProvider,
  LexicalProviderFactory,
  LexicalScanner,
  LexicalString,
  SealedEcmascriptProviderIdentity,
  SealedJsProviderInput,
} from "./contract";

import {
  isEngineInitFailure,
  loadPinnedGrammars,
  markEngineInitFailure,
  verifySealedMatcherArtifact,
  type AssetPin,
  type VerifiedSealedArtifact,
} from "./artifact";
import { ASSET_G_PIN } from "./assetGPin";
import { createBoundedExecutor } from "./bounded";
import { addCleanupFailure, cleanupError } from "./cleanup";
import { clearProviderCaches, createProviderCaches } from "./combined";
import { createDynamicEndExecutor } from "./dynamicEnd";
import { guardModeForEngine } from "./engineProbe";
import {
  assertEpochLive,
  beginEpochDisposal,
  createProviderEpoch,
  finishEpochDisposal,
} from "./lifecycle";
import { createNativeExecutor, type ScannerExecutor } from "./nativeExecutor";
import {
  providerRecordFor,
  registerProviderRecord,
  type ProviderRecord,
  type SealedJsTestingHooks,
} from "./providerState";
import { createSealedLexicalScanner, type ScannerLease } from "./scanner";
import { createSealedLexicalString, type StringLease } from "./string";

// Names the artifact the pin names: asset G itself, or the plan it reproduces,
// so a cache keyed on the identity changes whenever the grammars or the plan do.
function identity(verified: VerifiedSealedArtifact): SealedEcmascriptProviderIdentity {
  const { artifact } = verified.pin;
  return Object.freeze({
    kind: "sealed-ecmascript",
    providerId: "@luwu/textmate-regexp-ecmascript/s3",
    artifact: Object.freeze({
      schemaId: verified.identity.schema,
      schemaVersion: verified.identity.schemaVersion,
      artifactSha256: artifact.sha256,
      payloadSha256: artifact.payloadSha256,
      sourceGrammarSha256: verified.identity.grammarSha256,
      lexicalPolicyId: verified.identity.lexicalPolicyId,
    }),
    artifactByteLength: artifact.byteLength,
  });
}

function createExecutor(
  verified: VerifiedSealedArtifact,
  source: string,
  guarded: boolean,
): ScannerExecutor {
  const plan = verified.planForSource(source);
  if (plan !== undefined) {
    return plan.variantSpec === null
      ? createNativeExecutor(plan, guarded)
      : createBoundedExecutor({ ...plan, variantSpec: plan.variantSpec });
  }
  const dynamic = createDynamicEndExecutor(source);
  if (dynamic === null) throw new Error("S3_UNKNOWN_SCANNER_SOURCE");
  return dynamic;
}

function rollbackExecutors(executors: ScannerExecutor[], error: unknown): never {
  let failures = 0;
  for (const executor of executors) {
    try {
      executor.dispose();
    } catch {
      failures = addCleanupFailure(failures);
    }
  }
  executors.length = 0;
  if (failures > 0) throw cleanupError("S4_JS_SCANNER_ROLLBACK", failures);
  throw error;
}

function createScanner(
  provider: LexicalProvider,
  sources: readonly string[],
): LexicalScanner {
  const record = providerRecordFor(provider);
  assertEpochLive(record.epoch);
  const verified = record.verified;
  if (verified === null) throw new Error("S3_PROVIDER_DISPOSED");
  const executors: ScannerExecutor[] = [];

  try {
    const iteratorFactory = sources[Symbol.iterator];
    assertEpochLive(record.epoch);
    const iterator = iteratorFactory.call(sources);
    assertEpochLive(record.epoch);
    while (true) {
      const step = iterator.next();
      assertEpochLive(record.epoch);
      const done = step.done;
      assertEpochLive(record.epoch);
      if (done === true) break;
      const source = step.value;
      try {
        assertEpochLive(record.epoch);
        const createDefault = (): ScannerExecutor => createExecutor(verified, source, record.guarded);
        const executor = record.hooks?.createExecutor === undefined
          ? createDefault()
          : record.hooks.createExecutor(source, createDefault);
        executors.push(executor);
        assertEpochLive(record.epoch);
      } catch (error) {
        // IteratorClose on a thrown loop body preserves the original error,
        // even if reading/calling return fails. Protocol reads stay outside.
        try { iterator.return?.(); } catch { /* Original throw takes priority. */ }
        throw error;
      }
    }
    assertEpochLive(record.epoch);

    let lease: ScannerLease;
    const subjectCreated = record.hooks?.subjectCreated;
    const subjectDisposed = record.hooks?.subjectDisposed;
    lease = createSealedLexicalScanner(
      executors,
      record.epoch,
      () => { record.scanners.delete(lease); },
      subjectCreated === undefined
        ? undefined
        : () => subjectCreated("primitive"),
      subjectDisposed === undefined
        ? undefined
        : () => subjectDisposed("primitive"),
      record.caches,
    );
    record.scanners.add(lease);
    return lease.handle;
  } catch (error) {
    return rollbackExecutors(executors, error);
  }
}

function createString(provider: LexicalProvider, content: string): LexicalString {
  const record = providerRecordFor(provider);
  assertEpochLive(record.epoch);
  const subjectCreated = record.hooks?.subjectCreated;
  const subjectDisposed = record.hooks?.subjectDisposed;
  let lease: StringLease;
  lease = createSealedLexicalString(
    content,
    record.epoch,
    () => { record.strings.delete(lease); },
    subjectCreated === undefined
      ? undefined
      : () => subjectCreated("owned"),
    subjectDisposed === undefined
      ? undefined
      : () => subjectDisposed("owned"),
  );
  assertEpochLive(record.epoch);
  record.strings.add(lease);
  return lease.handle;
}

function disposeProvider(provider: LexicalProvider): void {
  const record = providerRecordFor(provider);
  if (!beginEpochDisposal(record.epoch)) return;
  record.verified = null;
  record.hooks = undefined;

  let failures = 0;
  try {
    while (record.scanners.size > 0) {
      const lease = record.scanners.values().next().value;
      if (lease === undefined) break;
      record.scanners.delete(lease);
      try {
        lease.disposeOwned();
      } catch {
        failures = addCleanupFailure(failures);
      }
    }
    while (record.strings.size > 0) {
      const lease = record.strings.values().next().value;
      if (lease === undefined) break;
      record.strings.delete(lease);
      try {
        lease.disposeOwned();
      } catch {
        failures = addCleanupFailure(failures);
      }
    }
  } finally {
    record.scanners.clear();
    record.strings.clear();
    clearProviderCaches(record.caches);
    finishEpochDisposal(record.epoch);
  }
  if (failures > 0) throw cleanupError("S4_JS_PROVIDER_DISPOSE", failures);
}

function createProvider(
  verified: VerifiedSealedArtifact,
  hooks: SealedJsTestingHooks | undefined,
): LexicalProvider {
  const record: ProviderRecord = {
    epoch: createProviderEpoch(),
    verified,
    scanners: new Set(),
    strings: new Set(),
    hooks,
    caches: createProviderCaches(),
    guarded: (hooks?.guardMode ?? guardModeForEngine()) === "guarded",
  };
  let provider: LexicalProvider;
  provider = Object.freeze({
    identity: identity(verified),
    createOnigScanner: (sources: readonly string[]) => createScanner(provider, sources),
    createOnigString: (content: string) => createString(provider, content),
    dispose: () => disposeProvider(provider),
  });
  registerProviderRecord(provider, record);
  return provider;
}

/** The sealed JS factory: the generic contract plus its failure classifier. */
export interface SealedJsProviderFactory extends LexicalProviderFactory<SealedJsProviderInput> {
  isEngineInitFailure(failure: unknown): boolean;
}

export function createSealedJsProviderFactoryInternal(
  hooks: SealedJsTestingHooks | undefined,
  pin: AssetPin,
): SealedJsProviderFactory {
  return Object.freeze({
    create: async (input: SealedJsProviderInput) => {
      const verified = await verifySealedMatcherArtifact(input.artifactBytes, pin);
      try {
        return createProvider(verified, hooks);
      } catch (cause) {
        throw markEngineInitFailure(cause);
      }
    },
    /**
     * Whether a rejection of `create` came from the JavaScript environment
     * after the artifact hash matched (see artifact.ts). The selector's JS leaf
     * uses it to classify S4_JS_ENGINE_INIT_FAILED; the package root keeps its
     * single export.
     */
    isEngineInitFailure,
  });
}

/** A factory for the asset the pin names; the default is the pin generated beside this package's asset G. */
export function createSealedJsProviderFactory(pin: AssetPin = ASSET_G_PIN): SealedJsProviderFactory {
  return createSealedJsProviderFactoryInternal(undefined, pin);
}

/**
 * Every raw grammar the provider verified with asset G, for the TextMate
 * registry, without a second digest: the main grammar, then the grammars it
 * includes by scope name. Deep-frozen: vscode-textmate clones them
 * (initGrammar). Throws for a foreign or disposed provider.
 */
export function providerGrammars(provider: LexicalProvider): readonly unknown[] {
  const record = providerRecordFor(provider);
  assertEpochLive(record.epoch);
  const verified = record.verified;
  if (verified === null) throw new Error("S3_PROVIDER_DISPOSED");
  return verified.grammars;
}

/**
 * The pinned grammars alone (main first), for a registry that runs on another
 * engine (the Oniguruma fallback). Integrity failures are terminal, as for the
 * provider.
 */
export function loadAssetGrammars(bytes: Uint8Array, pin: AssetPin = ASSET_G_PIN): Promise<readonly unknown[]> {
  return loadPinnedGrammars(bytes, pin);
}
