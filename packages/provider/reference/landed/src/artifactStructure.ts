import type { SealedMatcherArtifact, SealedStaticPlan } from "@luwu/lexical-contract";

export const PAYLOAD_SHA256 =
  "69292b2ebf2751a12aed3295ca4af7629b208125b479698f95296cb02bbf77c7";
const GRAMMAR_SHA256 =
  "4d865e6baf6dede4962e5e0e7da0e00c6d5cbb2a0314ddf79a10a7d8ebd7286f";
const HASH = /^[0-9a-f]{64}$/u;
const ANCHOR_MODES = ["A0G0", "A0G1", "A1G0", "A1G1"] as const;
const PAYLOAD_KEYS = [
  "authorityConfigSha256", "closure", "conversionPolicySha256",
  "discoveryAggregateSha256", "discoverySha256", "dynamicFamilies",
  "dynamicInventorySha256", "dynamicOwners", "generatorGraphSha256",
  "grammarSha256", "javascriptConversionFlags", "lexicalPolicyId",
  "lexicalPolicySha256", "modeBindingInventorySha256", "modeBindings",
  "occurrenceInventorySha256", "occurrences", "onigurumaScannerPrefix",
  "productEngineDecision", "qualificationStatus", "s0ReceiptSha256",
  "s2StopReceiptSha256", "s3Admission", "schema", "schemaVersion",
  "staticPlanInventorySha256", "staticPlans", "stoppedS1Sha256",
] as const;

type UnknownRecord = Record<string, unknown>;

function fail(code: string): never {
  throw new Error(code);
}

function record(value: unknown, code = "S3_ARTIFACT_SCHEMA"): UnknownRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return fail(code);
  }
  return value as UnknownRecord;
}

function array(value: unknown, code = "S3_ARTIFACT_SCHEMA"): unknown[] {
  if (!Array.isArray(value)) return fail(code);
  return value;
}

function exactKeys(
  value: UnknownRecord,
  expected: readonly string[],
  code = "S3_ARTIFACT_SCHEMA",
): void {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (
    actual.length !== wanted.length ||
    actual.some((key, index) => key !== wanted[index])
  ) fail(code);
}

function hash(value: unknown, code = "S3_ARTIFACT_SCHEMA"): string {
  if (typeof value !== "string" || !HASH.test(value)) return fail(code);
  return value;
}

function integer(value: unknown, code = "S3_ARTIFACT_SCHEMA"): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) return fail(code);
  return value as number;
}

export function canonicalArtifactJson(value: unknown, ancestors = new Set<object>()): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) return fail("S3_ARTIFACT_CANONICAL");
    return JSON.stringify(value);
  }
  if (typeof value !== "object" || ancestors.has(value)) {
    return fail("S3_ARTIFACT_CANONICAL");
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const children: string[] = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index)) return fail("S3_ARTIFACT_CANONICAL");
        children.push(canonicalArtifactJson(value[index], ancestors));
      }
      return `[${children.join(",")}]`;
    }
    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    ) return fail("S3_ARTIFACT_CANONICAL");
    const item = value as UnknownRecord;
    return `{${Object.keys(item).sort().map((key) => {
      if (item[key] === undefined) return fail("S3_ARTIFACT_CANONICAL");
      return `${JSON.stringify(key)}:${canonicalArtifactJson(item[key], ancestors)}`;
    }).join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}

function validateClosure(payload: UnknownRecord): void {
  const closure = record(payload.closure, "S3_ARTIFACT_CLOSURE");
  exactKeys(closure, [
    "boundedFamilyPlanCount", "derivedModeBindingCount", "dynamicOccurrenceCount",
    "dynamicOwnerCount", "nativeRegexpPlanCount", "rawOccurrenceCount",
    "runtimeAdmittedPlanCount", "staticModeBindingCount", "staticOccurrenceCount",
    "staticPlanCount", "totalModeBindingCount", "uniqueRawSourceCount",
    "uniqueStaticRawSourceCount",
  ], "S3_ARTIFACT_CLOSURE");
  const expected: Readonly<Record<string, number>> = {
    boundedFamilyPlanCount: 8,
    derivedModeBindingCount: 8,
    dynamicOccurrenceCount: 2,
    dynamicOwnerCount: 2,
    nativeRegexpPlanCount: 97,
    rawOccurrenceCount: 162,
    runtimeAdmittedPlanCount: 0,
    staticModeBindingCount: 640,
    staticOccurrenceCount: 160,
    staticPlanCount: 105,
    totalModeBindingCount: 648,
    uniqueRawSourceCount: 105,
    uniqueStaticRawSourceCount: 104,
  };
  for (const [key, wanted] of Object.entries(expected)) {
    if (closure[key] !== wanted) fail("S3_ARTIFACT_CLOSURE");
  }
}

function validateStaticPlans(payload: UnknownRecord): {
  readonly plans: SealedStaticPlan[];
  readonly planIds: Set<string>;
  readonly sources: Set<string>;
} {
  const values = array(payload.staticPlans, "S3_ARTIFACT_CLOSURE");
  if (values.length !== 105) fail("S3_ARTIFACT_CLOSURE");
  const planIds = new Set<string>();
  const sources = new Set<string>();
  let nativeCount = 0;
  let boundedCount = 0;
  const boundedFamilies = new Set<string>();

  for (const value of values) {
    const plan = record(value, "S3_ARTIFACT_PLAN");
    exactKeys(plan, [
      "executionRequirement", "flags", "kind", "options", "pattern", "planId",
      "runtimeAdmission", "scannerSource", "scannerSourceSha256",
    ], "S3_ARTIFACT_PLAN");
    const planId = hash(plan.planId, "S3_ARTIFACT_PLAN");
    hash(plan.scannerSourceSha256, "S3_ARTIFACT_PLAN");
    if (
      plan.kind !== "native-regexp-candidate" ||
      plan.options !== null ||
      plan.flags !== "dgv" ||
      plan.runtimeAdmission !== "not-admitted" ||
      typeof plan.pattern !== "string" ||
      typeof plan.scannerSource !== "string" ||
      planIds.has(planId) ||
      sources.has(plan.scannerSource)
    ) fail("S3_ARTIFACT_PLAN");
    try {
      new RegExp(plan.pattern, plan.flags);
    } catch {
      fail("S3_ARTIFACT_PLAN");
    }

    const requirement = record(plan.executionRequirement, "S3_ARTIFACT_EXECUTION");
    if (requirement.kind === "native-regexp") {
      exactKeys(requirement, ["kind", "status"], "S3_ARTIFACT_EXECUTION");
      if (requirement.status !== "proof-required") fail("S3_ARTIFACT_EXECUTION");
      nativeCount += 1;
    } else if (requirement.kind === "deterministic-bounded") {
      exactKeys(requirement, ["familyId", "kind", "status"], "S3_ARTIFACT_EXECUTION");
      if (
        requirement.status !== "proof-required" ||
        ![
          "luwu-complex-type-scope-end-v1",
          "luwu-declaration-end-v1",
          "luwu-identifier-before-colon-v1",
        ].includes(String(requirement.familyId))
      ) fail("S3_ARTIFACT_EXECUTION");
      boundedFamilies.add(String(requirement.familyId));
      boundedCount += 1;
    } else fail("S3_ARTIFACT_EXECUTION");
    planIds.add(planId);
    sources.add(plan.scannerSource);
  }
  if (nativeCount !== 97 || boundedCount !== 8 || boundedFamilies.size !== 3) {
    fail("S3_ARTIFACT_CLOSURE");
  }
  return {
    plans: values as SealedStaticPlan[],
    planIds,
    sources,
  };
}

function validateDynamic(payload: UnknownRecord): Set<string> {
  const families = array(payload.dynamicFamilies, "S3_ARTIFACT_DYNAMIC");
  if (families.length !== 1) fail("S3_ARTIFACT_DYNAMIC");
  const family = record(families[0], "S3_ARTIFACT_DYNAMIC");
  exactKeys(family, [
    "captureSource", "familyId", "qualification", "rawEndSource",
    "referenceVersion", "resolution", "runtimeAdmission",
  ], "S3_ARTIFACT_DYNAMIC");
  if (
    family.captureSource !== "(=*)" ||
    family.familyId !== "luwu-long-bracket-close-v1" ||
    family.qualification !== "unqualified-proof-required-in-s2b" ||
    family.rawEndSource !== "\\]\\1\\]" ||
    family.referenceVersion !== "9.3.2" ||
    family.resolution !== "vscode-textmate-capture-substitution" ||
    family.runtimeAdmission !== "not-admitted"
  ) fail("S3_ARTIFACT_DYNAMIC");

  const ownerIds = new Set<string>();
  const owners = array(payload.dynamicOwners, "S3_ARTIFACT_DYNAMIC");
  if (owners.length !== 2) fail("S3_ARTIFACT_DYNAMIC");
  for (const value of owners) {
    const owner = record(value, "S3_ARTIFACT_DYNAMIC");
    exactKeys(owner, [
      "authorityOwnerId", "beginJsonPointer", "beginOccurrenceId",
      "beginOccurrenceIndex", "beginRawSourceSha256", "captureGroupIndex",
      "captureSource", "endJsonPointer", "endOccurrenceId", "endOccurrenceIndex",
      "endPostZSourceSha256", "endRawSourceSha256", "familyId", "ownerId",
      "runtimeAdmission",
    ], "S3_ARTIFACT_DYNAMIC");
    const ownerId = hash(owner.ownerId, "S3_ARTIFACT_DYNAMIC");
    hash(owner.authorityOwnerId, "S3_ARTIFACT_DYNAMIC");
    hash(owner.beginOccurrenceId, "S3_ARTIFACT_DYNAMIC");
    hash(owner.endOccurrenceId, "S3_ARTIFACT_DYNAMIC");
    hash(owner.beginRawSourceSha256, "S3_ARTIFACT_DYNAMIC");
    hash(owner.endRawSourceSha256, "S3_ARTIFACT_DYNAMIC");
    hash(owner.endPostZSourceSha256, "S3_ARTIFACT_DYNAMIC");
    integer(owner.beginOccurrenceIndex, "S3_ARTIFACT_DYNAMIC");
    integer(owner.endOccurrenceIndex, "S3_ARTIFACT_DYNAMIC");
    if (
      ownerIds.has(ownerId) ||
      owner.captureGroupIndex !== 1 ||
      owner.captureSource !== "(=*)" ||
      owner.familyId !== "luwu-long-bracket-close-v1" ||
      owner.runtimeAdmission !== "not-admitted" ||
      typeof owner.beginJsonPointer !== "string" ||
      typeof owner.endJsonPointer !== "string"
    ) fail("S3_ARTIFACT_DYNAMIC");
    ownerIds.add(ownerId);
  }
  return ownerIds;
}

function validateOccurrencesAndBindings(
  payload: UnknownRecord,
  planIds: ReadonlySet<string>,
  ownerIds: ReadonlySet<string>,
): void {
  const occurrences = array(payload.occurrences, "S3_ARTIFACT_OCCURRENCES");
  if (occurrences.length !== 162) fail("S3_ARTIFACT_OCCURRENCES");
  const occurrenceIds = new Set<string>();
  let staticCount = 0;
  let dynamicCount = 0;
  for (const [index, value] of occurrences.entries()) {
    const occurrence = record(value, "S3_ARTIFACT_OCCURRENCES");
    exactKeys(occurrence, [
      "component", "jsonPointer", "occurrenceId", "occurrenceIndex",
      "owningRulePointer", "postZSource", "postZSourceSha256", "rawSource",
      "rawSourceSha256", "sourceKind",
    ], "S3_ARTIFACT_OCCURRENCES");
    const id = hash(occurrence.occurrenceId, "S3_ARTIFACT_OCCURRENCES");
    if (
      occurrenceIds.has(id) || occurrence.occurrenceIndex !== index ||
      !["match", "begin", "end", "while"].includes(String(occurrence.component)) ||
      !["static", "captured-dynamic"].includes(String(occurrence.sourceKind)) ||
      typeof occurrence.jsonPointer !== "string" ||
      typeof occurrence.owningRulePointer !== "string" ||
      typeof occurrence.rawSource !== "string" ||
      typeof occurrence.postZSource !== "string"
    ) fail("S3_ARTIFACT_OCCURRENCES");
    hash(occurrence.rawSourceSha256, "S3_ARTIFACT_OCCURRENCES");
    hash(occurrence.postZSourceSha256, "S3_ARTIFACT_OCCURRENCES");
    occurrenceIds.add(id);
    if (occurrence.sourceKind === "static") staticCount += 1;
    else dynamicCount += 1;
  }
  if (staticCount !== 160 || dynamicCount !== 2) fail("S3_ARTIFACT_CLOSURE");

  // Membership and shape alone do not prove that an owner's paired endpoints
  // refer to these occurrences. Keep that proof structural, not hash-derived.
  const ownersById = new Map<string, UnknownRecord>();
  for (const value of array(payload.dynamicOwners)) {
    const owner = record(value, "S3_ARTIFACT_DYNAMIC");
    const begin = record(occurrences[owner.beginOccurrenceIndex as number], "S3_ARTIFACT_DYNAMIC");
    const end = record(occurrences[owner.endOccurrenceIndex as number], "S3_ARTIFACT_DYNAMIC");
    if (
      begin.occurrenceId !== owner.beginOccurrenceId || end.occurrenceId !== owner.endOccurrenceId ||
      begin.jsonPointer !== owner.beginJsonPointer || end.jsonPointer !== owner.endJsonPointer ||
      begin.rawSourceSha256 !== owner.beginRawSourceSha256 ||
      end.rawSourceSha256 !== owner.endRawSourceSha256 || end.postZSourceSha256 !== owner.endPostZSourceSha256 ||
      begin.sourceKind !== "static" || end.sourceKind !== "captured-dynamic" ||
      begin.component !== "begin" || end.component !== "end" || begin.owningRulePointer !== end.owningRulePointer
    ) fail("S3_ARTIFACT_DYNAMIC");
    ownersById.set(owner.ownerId as string, owner);
  }

  const bindings = array(payload.modeBindings, "S3_ARTIFACT_BINDINGS");
  if (bindings.length !== occurrences.length * ANCHOR_MODES.length) {
    fail("S3_ARTIFACT_BINDINGS");
  }
  const bindingIds = new Set<string>();
  let staticBindings = 0;
  let derivedBindings = 0;
  for (const [occurrenceIndex, occurrenceValue] of occurrences.entries()) {
    const occurrence = record(occurrenceValue, "S3_ARTIFACT_BINDINGS");
    for (const [modeIndex, anchorMode] of ANCHOR_MODES.entries()) {
      const binding = record(
        bindings[occurrenceIndex * ANCHOR_MODES.length + modeIndex],
        "S3_ARTIFACT_BINDINGS",
      );
      const common = [
        "anchorMode", "bindingId", "bindingKind", "occurrenceId", "occurrenceIndex",
      ];
      if (binding.bindingKind === "static") {
        exactKeys(binding, [...common, "planId"], "S3_ARTIFACT_BINDINGS");
        if (!planIds.has(String(binding.planId)) || occurrence.sourceKind !== "static") fail("S3_ARTIFACT_BINDINGS");
        staticBindings += 1;
      } else if (binding.bindingKind === "derived") {
        exactKeys(binding, [...common, "ownerId"], "S3_ARTIFACT_BINDINGS");
        if (!ownerIds.has(String(binding.ownerId))) fail("S3_ARTIFACT_BINDINGS");
        const owner = ownersById.get(String(binding.ownerId));
        if (occurrence.sourceKind !== "captured-dynamic" || owner === undefined ||
            owner.endOccurrenceId !== occurrence.occurrenceId || owner.endOccurrenceIndex !== occurrenceIndex) {
          fail("S3_ARTIFACT_BINDINGS");
        }
        derivedBindings += 1;
      } else fail("S3_ARTIFACT_BINDINGS");
      const bindingId = hash(binding.bindingId, "S3_ARTIFACT_BINDINGS");
      if (
        bindingIds.has(bindingId) || binding.anchorMode !== anchorMode ||
        binding.occurrenceIndex !== occurrenceIndex ||
        binding.occurrenceId !== occurrence.occurrenceId
      ) fail("S3_ARTIFACT_BINDINGS");
      bindingIds.add(bindingId);
    }
  }
  if (staticBindings !== 640 || derivedBindings !== 8) fail("S3_ARTIFACT_CLOSURE");
}

export async function validateSealedMatcherArtifactStructure(
  value: unknown,
): Promise<SealedMatcherArtifact> {
  const artifact = record(value);
  exactKeys(artifact, ["payload", "payloadSha256"]);
  const payload = record(artifact.payload);
  exactKeys(payload, PAYLOAD_KEYS);
  if (
    payload.schema !== "stage-a0-r2a-resealed-matcher-plan" ||
    payload.schemaVersion !== 2 ||
    payload.grammarSha256 !== GRAMMAR_SHA256 ||
    payload.lexicalPolicyId !== "luwu-ascii-lexical-v1" ||
    payload.javascriptConversionFlags !== "WDS" ||
    payload.onigurumaScannerPrefix !== "(?WDS)" ||
    payload.qualificationStatus !== "candidate-unqualified" ||
    payload.productEngineDecision !== "INSUFFICIENT_EVIDENCE" ||
    payload.s3Admission !== "denied"
  ) fail("S3_ARTIFACT_POLICY");
  for (const key of PAYLOAD_KEYS.filter((key) => key.endsWith("Sha256"))) {
    hash(payload[key]);
  }
  validateClosure(payload);
  const { planIds } = validateStaticPlans(payload);
  const ownerIds = validateDynamic(payload);
  validateOccurrencesAndBindings(payload, planIds, ownerIds);
  if (artifact.payloadSha256 !== PAYLOAD_SHA256) fail("S3_ARTIFACT_PAYLOAD");
  return artifact as unknown as SealedMatcherArtifact;
}

export function parseCanonicalSealedArtifact(bytes: Uint8Array): unknown {
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return fail("S3_ARTIFACT_UTF8");
  }
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return fail("S3_ARTIFACT_JSON");
  }
  if (`${canonicalArtifactJson(value)}\n` !== source) fail("S3_ARTIFACT_CANONICAL");
  return value;
}
