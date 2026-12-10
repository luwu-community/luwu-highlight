export interface SealedArtifactIdentity {
  readonly schemaId: string;
  readonly schemaVersion: number;
  readonly artifactSha256: string;
  readonly payloadSha256: string;
  readonly sourceGrammarSha256: string;
  readonly lexicalPolicyId: string;
}

export type BoundedFamilyId =
  | "luwu-complex-type-scope-end-v1"
  | "luwu-declaration-end-v1"
  | "luwu-identifier-before-colon-v1";

export type ExecutionRequirement =
  | Readonly<{
      kind: "native-regexp";
      status: "proof-required";
    }>
  | Readonly<{
      kind: "deterministic-bounded";
      familyId: BoundedFamilyId;
      status: "proof-required";
    }>;

export interface SealedStaticPlan {
  readonly executionRequirement: ExecutionRequirement;
  readonly flags: "dgv";
  readonly kind: "native-regexp-candidate";
  readonly options: null;
  readonly pattern: string;
  readonly planId: string;
  readonly runtimeAdmission: "not-admitted";
  readonly scannerSource: string;
  readonly scannerSourceSha256: string;
}

export interface SealedOccurrence {
  readonly component: "match" | "begin" | "end" | "while";
  readonly jsonPointer: string;
  readonly occurrenceId: string;
  readonly occurrenceIndex: number;
  readonly owningRulePointer: string;
  readonly postZSource: string;
  readonly postZSourceSha256: string;
  readonly rawSource: string;
  readonly rawSourceSha256: string;
  readonly sourceKind: "static" | "captured-dynamic";
}

export type AnchorMode = "A0G0" | "A0G1" | "A1G0" | "A1G1";

interface SealedModeBindingBase {
  readonly anchorMode: AnchorMode;
  readonly bindingId: string;
  readonly occurrenceId: string;
  readonly occurrenceIndex: number;
}

export type SealedModeBinding =
  | (SealedModeBindingBase & Readonly<{
      bindingKind: "static";
      planId: string;
    }>)
  | (SealedModeBindingBase & Readonly<{
      bindingKind: "derived";
      ownerId: string;
    }>);

export interface SealedDynamicFamily {
  readonly captureSource: "(=*)";
  readonly familyId: "luwu-long-bracket-close-v1";
  readonly qualification: "unqualified-proof-required-in-s2b";
  readonly rawEndSource: "\\]\\1\\]";
  readonly referenceVersion: "9.3.2";
  readonly resolution: "vscode-textmate-capture-substitution";
  readonly runtimeAdmission: "not-admitted";
}

export interface SealedDynamicOwner {
  readonly authorityOwnerId: string;
  readonly beginJsonPointer: string;
  readonly beginOccurrenceId: string;
  readonly beginOccurrenceIndex: number;
  readonly beginRawSourceSha256: string;
  readonly captureGroupIndex: 1;
  readonly captureSource: "(=*)";
  readonly endJsonPointer: string;
  readonly endOccurrenceId: string;
  readonly endOccurrenceIndex: number;
  readonly endPostZSourceSha256: string;
  readonly endRawSourceSha256: string;
  readonly familyId: "luwu-long-bracket-close-v1";
  readonly ownerId: string;
  readonly runtimeAdmission: "not-admitted";
}

export interface SealedClosure {
  readonly boundedFamilyPlanCount: number;
  readonly derivedModeBindingCount: number;
  readonly dynamicOccurrenceCount: number;
  readonly dynamicOwnerCount: number;
  readonly nativeRegexpPlanCount: number;
  readonly rawOccurrenceCount: number;
  readonly runtimeAdmittedPlanCount: number;
  readonly staticModeBindingCount: number;
  readonly staticOccurrenceCount: number;
  readonly staticPlanCount: number;
  readonly totalModeBindingCount: number;
  readonly uniqueRawSourceCount: number;
  readonly uniqueStaticRawSourceCount: number;
}

export interface SealedMatcherPayload {
  readonly authorityConfigSha256: string;
  readonly closure: SealedClosure;
  readonly conversionPolicySha256: string;
  readonly discoveryAggregateSha256: string;
  readonly discoverySha256: string;
  readonly dynamicFamilies: readonly SealedDynamicFamily[];
  readonly dynamicInventorySha256: string;
  readonly dynamicOwners: readonly SealedDynamicOwner[];
  readonly generatorGraphSha256: string;
  readonly grammarSha256: string;
  readonly javascriptConversionFlags: "WDS";
  readonly lexicalPolicyId: "luwu-ascii-lexical-v1";
  readonly lexicalPolicySha256: string;
  readonly modeBindingInventorySha256: string;
  readonly modeBindings: readonly SealedModeBinding[];
  readonly occurrenceInventorySha256: string;
  readonly occurrences: readonly SealedOccurrence[];
  readonly onigurumaScannerPrefix: "(?WDS)";
  readonly productEngineDecision: "INSUFFICIENT_EVIDENCE";
  readonly qualificationStatus: "candidate-unqualified";
  readonly s0ReceiptSha256: string;
  readonly s2StopReceiptSha256: string;
  readonly s3Admission: "denied";
  readonly schema: "stage-a0-r2a-resealed-matcher-plan";
  readonly schemaVersion: 2;
  readonly staticPlanInventorySha256: string;
  readonly staticPlans: readonly SealedStaticPlan[];
  readonly stoppedS1Sha256: string;
}

export interface SealedMatcherArtifact {
  readonly payload: SealedMatcherPayload;
  readonly payloadSha256: string;
}
