import type { ProviderIdentity } from "./identity";

export interface LexicalCapture {
  readonly start: number;
  readonly end: number;
  readonly length: number;
}

export interface LexicalMatch {
  readonly index: number;
  readonly captureIndices: LexicalCapture[];
}

export interface LexicalString {
  readonly content: string;
  dispose(): void;
}

export interface LexicalScanner {
  findNextMatchSync(
    input: string | LexicalString,
    startPosition: number,
    options: number,
  ): LexicalMatch | null;
  dispose(): void;
}

export interface LexicalProvider {
  readonly identity: ProviderIdentity;
  createOnigScanner(sources: readonly string[]): LexicalScanner;
  createOnigString(content: string): LexicalString;
  dispose(): void;
}

export interface LexicalProviderFactory<Input = SealedJsProviderInput> {
  readonly create: (input: Input) => Promise<LexicalProvider>;
}

export interface SealedJsProviderInput {
  readonly artifactBytes: Uint8Array;
}

declare const verifiedCompiledWasm: unique symbol;

export interface CompiledWasmProviderInput {
  readonly compiledModule: WebAssembly.Module;
  readonly authorityKey: string;
  readonly [verifiedCompiledWasm]: true;
}
