import type { SealedArtifactIdentity } from "./artifact";

export interface SealedEcmascriptProviderIdentity {
  readonly kind: "sealed-ecmascript";
  readonly providerId: "@luwu/textmate-regexp-ecmascript/s3";
  readonly artifact: SealedArtifactIdentity;
  /** Exact byte length of the named artifact, as the Oniguruma identity carries wasmBytes. */
  readonly artifactByteLength: number;
}

export interface OnigurumaWasmProviderIdentity {
  readonly kind: "oniguruma-wasm";
  readonly providerId: "@luwu/lexical-oniguruma/2.0.1";
  readonly packageVersion: "2.0.1";
  readonly sourceCommit: "184a6e2d4603c5a31efc0a33f544be1545d9ec6b";
  readonly glueSha256:
    "d49f2bfcbffca8732aac82fb84db5aab2521bcf0acb612f27454dc75cab85b82";
  readonly wasmSha256:
    "76ebc1f0d87b2e7449a45ff3cd1a1546a9f05f54bdac44ee03e8a2b8348897be";
  readonly wasmBytes: 473151;
}

export type ProviderIdentity =
  | SealedEcmascriptProviderIdentity
  | OnigurumaWasmProviderIdentity;
