import type {
  SealedMatcherArtifact,
  SealedModeBinding,
  SealedOccurrence,
  SealedStaticPlan,
} from "@luwu/lexical-contract";

import {
  PAYLOAD_SHA256,
  parseCanonicalSealedArtifact,
  validateSealedMatcherArtifactStructure,
} from "./artifactStructure";

export const ARTIFACT_SHA256 =
  "0b5b68acdd32bdbdc2517b0da96baf12ac1f2603c10b32842d698283c1595ec2";
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const typedArrayByteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")!.get!;
const typedArrayByteOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset")!.get!;
const typedArrayBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")!.get!;
declare const verifiedArtifactBrand: unique symbol;

export interface VerifiedSealedArtifact {
  readonly [verifiedArtifactBrand]: true;
  readonly artifactSha256: typeof ARTIFACT_SHA256;
  readonly payloadSha256: typeof PAYLOAD_SHA256;
  readonly artifact: SealedMatcherArtifact;
  readonly planForSource: (source: string) => SealedStaticPlan | undefined;
  readonly bindingsForPlan: (planId: string) => readonly SealedModeBinding[];
  readonly ownersForPlan: (planId: string) => readonly string[];
}

const EMPTY_BINDINGS: readonly SealedModeBinding[] = Object.freeze([]);
const EMPTY_OWNERS: readonly string[] = Object.freeze([]);

interface StaticArtifactIndexes {
  readonly bindingsByPlan: ReadonlyMap<string, readonly SealedModeBinding[]>;
  readonly ownersByPlan: ReadonlyMap<string, readonly string[]>;
}

export function groupStaticBindingsByPlan(
  plans: readonly SealedStaticPlan[],
  bindings: readonly SealedModeBinding[],
): ReadonlyMap<string, readonly SealedModeBinding[]> {
  const groups = new Map<string, SealedModeBinding[]>();
  for (const plan of plans) {
    if (groups.has(plan.planId)) fail("S3_ARTIFACT_BINDINGS");
    groups.set(plan.planId, []);
  }
  for (const binding of bindings) {
    if (binding.bindingKind !== "static") continue;
    const group = groups.get(binding.planId);
    if (group === undefined) fail("S3_ARTIFACT_BINDINGS");
    group.push(binding);
  }
  for (const group of groups.values()) Object.freeze(group);
  return groups;
}

export function buildStaticArtifactIndexes(
  plans: readonly SealedStaticPlan[],
  occurrences: readonly SealedOccurrence[],
  bindings: readonly SealedModeBinding[],
): StaticArtifactIndexes {
  const occurrenceById = new Map<string, SealedOccurrence>();
  for (const occurrence of occurrences) {
    if (occurrenceById.has(occurrence.occurrenceId)) {
      fail("S3_ARTIFACT_OCCURRENCES");
    }
    occurrenceById.set(occurrence.occurrenceId, occurrence);
  }

  const bindingsByPlan = groupStaticBindingsByPlan(plans, bindings);
  const ownersByPlan = new Map<string, readonly string[]>();
  const bindingIds = new Set<string>();
  for (const plan of plans) {
    const owners = new Set<string>();
    for (const binding of bindingsByPlan.get(plan.planId) ?? EMPTY_BINDINGS) {
      if (binding.bindingKind !== "static" || bindingIds.has(binding.bindingId)) {
        fail("S3_ARTIFACT_BINDINGS");
      }
      bindingIds.add(binding.bindingId);
      const occurrence = occurrenceById.get(binding.occurrenceId);
      if (
        occurrence === undefined ||
        occurrence.sourceKind !== "static" ||
        occurrence.occurrenceIndex !== binding.occurrenceIndex
      ) fail("S3_ARTIFACT_BINDINGS");
      owners.add(
        `${occurrence.jsonPointer}|${occurrence.owningRulePointer}|${occurrence.component}`,
      );
    }
    ownersByPlan.set(plan.planId, Object.freeze([...owners].sort()));
  }
  return Object.freeze({ bindingsByPlan, ownersByPlan });
}

function fail(code: string): never {
  throw new Error(code);
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined) return fail("S3_WEB_CRYPTO_UNAVAILABLE");
  const digest = await subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, "0")).join("");
}

function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return;
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  Object.freeze(value);
}

// Shared with build admission so both callers hash and parse one bounded copy.
// Source-internal only; never exported by the provider package root.
export function copySealedArtifactBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  // Read the real view length, not an extensible instance's shadowing property.
  let byteLength: number;
  try { byteLength = Reflect.apply(typedArrayByteLength, bytes, []); }
  catch { return fail("S3_ARTIFACT_SIZE"); }
  if (byteLength !== 339478) fail("S3_ARTIFACT_SIZE");
  // Own one bounded snapshot across the asynchronous digest. Caller views,
  // including Buffer and shared storage, must never supply the later parse.
  // Fix the view length before copying: a length-tracking shared buffer can
  // grow concurrently after the gate, but must not enlarge our allocation.
  let fixed: Uint8Array;
  try {
    fixed = new Uint8Array(
      Reflect.apply(typedArrayBuffer, bytes, []),
      Reflect.apply(typedArrayByteOffset, bytes, []),
      339478,
    );
  } catch { return fail("S3_ARTIFACT_SIZE"); }
  const owned = new Uint8Array(fixed);
  if (owned.byteLength !== 339478) fail("S3_ARTIFACT_SIZE");
  return owned;
}

// Failures raised after the artifact hash matched. The input is then the
// fixed sealed artifact, so such a failure comes from the JavaScript
// environment (parse, schema check, RegExp construction), never from the
// bytes: the selector may treat it as a JS engine failure and restart with
// Oniguruma (S4_JS_ENGINE_INIT_FAILED). Size, hash and anything before them
// are never marked, so integrity failures stay terminal.
const engineInitFailures = new WeakSet<object>();

export function markEngineInitFailure(cause: unknown): object {
  const failure = typeof cause === "object" && cause !== null ? cause : new Error("S3_ENGINE_INIT");
  engineInitFailures.add(failure);
  return failure;
}

export function isEngineInitFailure(value: unknown): boolean {
  return typeof value === "object" && value !== null && engineInitFailures.has(value);
}

export async function verifySealedMatcherArtifact(
  bytes: Uint8Array,
): Promise<VerifiedSealedArtifact> {
  const owned = copySealedArtifactBytes(bytes);
  if (await sha256(owned) !== ARTIFACT_SHA256) fail("S3_ARTIFACT_HASH");
  try {
    const value = parseCanonicalSealedArtifact(owned);
    const artifact = await validateSealedMatcherArtifactStructure(value);
    deepFreeze(artifact);
    return buildVerifiedSealedArtifact(artifact);
  } catch (cause) {
    throw markEngineInitFailure(cause);
  }
}

// Keep accessors in an artifact-only scope, separate from all caller/snapshot
// bytes and the asynchronous verification frame.
function buildVerifiedSealedArtifact(artifact: SealedMatcherArtifact): VerifiedSealedArtifact {
  const planBySource = new Map(
    artifact.payload.staticPlans.map((plan) => [plan.scannerSource, plan]),
  );
  const indexes = buildStaticArtifactIndexes(
    artifact.payload.staticPlans,
    artifact.payload.occurrences,
    artifact.payload.modeBindings,
  );

  const verified = {
    artifactSha256: ARTIFACT_SHA256,
    payloadSha256: PAYLOAD_SHA256,
    artifact,
    planForSource: (source: string) => planBySource.get(source),
    bindingsForPlan: (planId: string) =>
      indexes.bindingsByPlan.get(planId) ?? EMPTY_BINDINGS,
    ownersForPlan: (planId: string) =>
      indexes.ownersByPlan.get(planId) ?? EMPTY_OWNERS,
  } as VerifiedSealedArtifact;
  return Object.freeze(verified);
}
