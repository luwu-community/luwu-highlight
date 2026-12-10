import type { LexicalProvider, OnigurumaWasmProviderIdentity } from "@luwu/lexical-contract";
import { NativeOwner } from "./lifecycle";
import { createOwnedScanner } from "./scanner";
import { createOwnedString } from "./string";

const IDENTITY: OnigurumaWasmProviderIdentity = Object.freeze({
  kind: "oniguruma-wasm",
  providerId: "@luwu/lexical-oniguruma/2.0.1",
  packageVersion: "2.0.1",
  sourceCommit: "184a6e2d4603c5a31efc0a33f544be1545d9ec6b",
  glueSha256: "d49f2bfcbffca8732aac82fb84db5aab2521bcf0acb612f27454dc75cab85b82",
  wasmSha256: "76ebc1f0d87b2e7449a45ff3cd1a1546a9f05f54bdac44ee03e8a2b8348897be",
  wasmBytes: 473151,
});

export function createOnigurumaProvider(): LexicalProvider {
  const owner = new NativeOwner();
  return Object.freeze({
    identity: IDENTITY,
    createOnigScanner: (sources: readonly string[]) => createOwnedScanner(sources, owner),
    createOnigString: (content: string) => createOwnedString(content, owner),
    dispose: () => owner.dispose(),
  });
}
