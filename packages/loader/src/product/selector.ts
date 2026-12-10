import type {
  CompiledWasmProviderInput, LexicalProvider, LexicalProviderFactory, SealedJsProviderInput,
} from "@luwu/lexical-contract";
import { readExactAsset, type AssetCacheMode } from "./assetReader";
import { createAssetAuthority, createWasmAssetAuthority } from "./authority";
import type { LexicalCanaryAuthority } from "./canary";
import { isOwnedLexicalFailure, LexicalStartupFailure, type LexicalStartupFailureCode } from "./failure";
import { openRegistryEpoch, type RegistryEpoch } from "./registryEpoch";
import {
  ASSET_CACHE_MODES, LEXICAL_SELECTION_POLICIES, type LexicalFallbackCode, type LexicalSelectionPolicy,
} from "./selection";
import { loadVerifiedWasm } from "./wasmLoader";

export type { LexicalFallbackCode, LexicalSelectionPolicy };
/** Resolved outcomes. A terminal failure or disposal rejects with a LexicalStartupFailure. */
export type LexicalSelection =
  | Readonly<{ kind: "ready"; epoch: RegistryEpoch }>
  | Readonly<{ kind: "restart-with-oniguruma"; code: LexicalFallbackCode }>;

/** Nested provider-only leaf. `isEngineInitFailure` is an optional provider-owned
 * classifier (for example a WeakSet check); the selector never inspects the value. */
export interface LexicalProviderLeaf<Input> {
  readonly createProviderFactory: () => LexicalProviderFactory<Input>;
  readonly isEngineInitFailure?: (failure: unknown) => boolean;
}
/** Tiny authority branch: one build-emitted absolute asset URL and one nested leaf thunk. */
export interface LexicalProviderBranch<Input> {
  readonly assetUrl: string;
  readonly loadProvider: () => Promise<LexicalProviderLeaf<Input>>;
}
export interface LexicalSelectorDependencies {
  readonly origin: string;
  readonly branches: Readonly<{
    javascript: () => Promise<LexicalProviderBranch<SealedJsProviderInput>>;
    oniguruma: () => Promise<LexicalProviderBranch<CompiledWasmProviderInput>>;
  }>;
  /** Page-supplied bounded identity; combined with the branch URL after import. */
  readonly assets: Readonly<{
    javascript: Readonly<{ assetId: string; decodedBytes: number }>;
    oniguruma: Readonly<{ assetId: string; decodedBytes: number; sha256: string }>;
  }>;
  readonly canary: LexicalCanaryAuthority;
  /** Called as a method of the dependency object; browsers need a bound fetch. */
  readonly fetch: typeof globalThis.fetch;
  /** Must be this realm's own RegExp and crypto: the sealed JS provider uses the globals. */
  readonly RegExp: RegExpConstructor;
  readonly crypto: { readonly subtle: Pick<SubtleCrypto, "digest"> };
  readonly webAssembly: Pick<typeof WebAssembly, "compile">;
}
export interface LexicalSelector {
  /** Non-async: a duplicate returns the stored promise itself. */
  select(policy: LexicalSelectionPolicy, assetCacheMode: AssetCacheMode): Promise<LexicalSelection>;
  /** Terminal and idempotent. Throws only S4_REGISTRY_CLEANUP, after becoming disposed. */
  dispose(): void;
}

// Key = policy index + 3 * cache-mode index, or -1. Strict equality on primitives
// never runs caller code, so a duplicate call reads no caller-controlled property.
const POLICIES: readonly unknown[] = LEXICAL_SELECTION_POLICIES;
const MODES: readonly unknown[] = ASSET_CACHE_MODES;
function selectionKey(policy: unknown, mode: unknown): number {
  const p = POLICIES.indexOf(policy), m = MODES.indexOf(mode);
  return p < 0 || m < 0 ? -1 : p + 3 * m;
}

interface Selecting {
  readonly kind: "selecting";
  readonly key: number;
  readonly promise: Promise<LexicalSelection>;
  readonly resolve: (value: LexicalSelection) => void;
  readonly reject: (failure: LexicalStartupFailure) => void;
  readonly controller: AbortController;
}
type Settled =
  | Readonly<{ kind: "ready"; key: number; promise: Promise<LexicalSelection>; epoch: RegistryEpoch }>
  | Readonly<{ kind: "restart-requested" | "failed"; key: number; promise: Promise<LexicalSelection> }>;
type State = Readonly<{ kind: "idle" }> | Selecting | Settled | Readonly<{ kind: "disposed" }>;
const IDLE: State = Object.freeze({ kind: "idle" });
const DISPOSED: State = Object.freeze({ kind: "disposed" });
type Outcome<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: unknown }>;

function ownedCode(value: unknown, fallback: LexicalStartupFailureCode): LexicalStartupFailureCode {
  return isOwnedLexicalFailure(value) ? value.code : fallback;
}
function disposeQuietly(resource: { dispose(): void }): void {
  try { resource.dispose(); } catch { /* Late resource: best effort only. */ }
}
function hasDigest(crypto: LexicalSelectorDependencies["crypto"]): boolean {
  try { return typeof crypto.subtle.digest === "function"; } catch { return false; }
}
// Fixed probe of the admitted sealed-JS requirements: flags d/g/v, variable-length
// negative lookbehind with alternation, lookahead, capture indices, lastIndex resume.
// Never built from downloaded patterns.
function javascriptRegExpCapable(RegExpConstructor: RegExpConstructor): boolean {
  try {
    const probe = new RegExpConstructor("(?<![^.]\\.|:)\\b([a-z]+)\\b(?=[\\t ])", "dgv");
    probe.lastIndex = 1;
    const group = probe.exec("a.no :no yes ")?.indices?.[1];
    return probe.flags === "dgv" && probe.lastIndex === 12 &&
      group !== undefined && group[0] === 9 && group[1] === 12;
  } catch { return false; }
}

export function createLexicalSelector(dependencies: LexicalSelectorDependencies): LexicalSelector {
  let deps: Readonly<{
    origin: string; fetch: typeof globalThis.fetch; RegExp: RegExpConstructor;
    crypto: LexicalSelectorDependencies["crypto"]; webAssembly: LexicalSelectorDependencies["webAssembly"];
    canary: LexicalCanaryAuthority; javascript: LexicalSelectorDependencies["branches"]["javascript"];
    oniguruma: LexicalSelectorDependencies["branches"]["oniguruma"];
    jsAsset: LexicalSelectorDependencies["assets"]["javascript"];
    wasmAsset: LexicalSelectorDependencies["assets"]["oniguruma"];
  }>;
  try {
    // Read host fields once; the Task 5 authority constructors validate the values.
    const { origin, fetch, RegExp, crypto, webAssembly, canary, branches, assets } = dependencies;
    const { javascript, oniguruma } = branches;
    const js = assets.javascript, wasm = assets.oniguruma;
    deps = Object.freeze({
      origin, fetch, RegExp, crypto, webAssembly, canary, javascript, oniguruma,
      jsAsset: Object.freeze({ assetId: js.assetId, decodedBytes: js.decodedBytes }),
      wasmAsset: Object.freeze({ assetId: wasm.assetId, decodedBytes: wasm.decodedBytes, sha256: wasm.sha256 }),
    });
  } catch { throw new LexicalStartupFailure("S4_AUTHORITY_INVALID"); }

  let state: State = IDLE;

  /** The one liveness rule: start no side effect after disposal, never publish a
   * late result, and dispose a late resource exactly once. Never rejects. */
  async function step<T>(op: Selecting, run: () => T | PromiseLike<T>, late?: (value: T) => void): Promise<Outcome<T> | undefined> {
    if (state !== op) return undefined;
    let outcome: Outcome<T>;
    try { outcome = { ok: true, value: await run() }; } catch (error) { outcome = { ok: false, error }; }
    if (state === op) return outcome;
    if (outcome.ok) late?.(outcome.value);
    return undefined;
  }
  function restart(op: Selecting, code: LexicalFallbackCode): void {
    if (state !== op) return;
    state = Object.freeze({ kind: "restart-requested", key: op.key, promise: op.promise });
    op.resolve(Object.freeze({ kind: "restart-with-oniguruma", code }));
  }
  function fail(op: Selecting, code: LexicalStartupFailureCode): void {
    if (state !== op) return;
    state = Object.freeze({ kind: "failed", key: op.key, promise: op.promise });
    op.reject(new LexicalStartupFailure(code));
  }
  /** Consume-on-entry transfer; RegistryEpoch runs the only canary. A late epoch
   * (disposal won, for example from inside the canary) is disposed exactly once. */
  function adopt(op: Selecting, provider: LexicalProvider, prefer: boolean): void {
    const epoch = openRegistryEpoch(provider, { canary: deps.canary });
    if (typeof epoch === "string") {
      if (prefer && epoch === "S4_CANARY_MISMATCH") restart(op, epoch);
      else fail(op, epoch);
    } else if (state === op) {
      state = Object.freeze({ kind: "ready", key: op.key, promise: op.promise, epoch });
      op.resolve(Object.freeze({ kind: "ready", epoch }));
    } else disposeQuietly(epoch);
  }

  async function runJavaScript(op: Selecting, prefer: boolean, mode: AssetCacheMode): Promise<void> {
    const eligible = (code: LexicalFallbackCode) => prefer ? restart(op, code) : fail(op, code);
    if (!javascriptRegExpCapable(deps.RegExp)) return eligible("S4_JS_CAPABILITY_UNAVAILABLE");
    const branch = await step(op, deps.javascript);
    if (branch === undefined) return;
    if (!branch.ok) return eligible("S4_JS_MODULE_IMPORT_FAILED");
    let authority, loadProvider;
    try {
      authority = createAssetAuthority({ ...deps.jsAsset, url: branch.value.assetUrl, mediaType: "application/json" }, deps.origin);
      loadProvider = branch.value.loadProvider;
      if (typeof loadProvider !== "function") throw new LexicalStartupFailure("S4_AUTHORITY_INVALID");
    } catch (cause) { return fail(op, ownedCode(cause, "S4_AUTHORITY_INVALID")); }
    // Parallel start; wait for both so classification never depends on timing.
    let bytes: Uint8Array<ArrayBuffer> | undefined;
    const [leaf, read] = await Promise.all([
      step(op, loadProvider),
      step(op, async () => { bytes = await readExactAsset(authority, deps, op.controller.signal, mode); }),
    ]);
    if (leaf === undefined || read === undefined) return;
    // Transport evidence outranks an import failure: never fall back over it.
    if (!read.ok) return fail(op, ownedCode(read.error, "S4_ASSET_READ"));
    if (!leaf.ok) return eligible("S4_JS_MODULE_IMPORT_FAILED");
    const leafModule = leaf.value;
    const pending = step(op, () => leafModule.createProviderFactory().create({ artifactBytes: bytes! }), disposeQuietly);
    bytes = undefined; // The factory holds its own input; the selector keeps no byte reference.
    const created = await pending;
    if (created === undefined) return;
    if (created.ok) return adopt(op, created.value, prefer);
    // Unclassified factory failures stay terminal (integrity, schema, unknown).
    let engineInit = false;
    try { engineInit = leafModule.isEngineInitFailure?.(created.error) === true; } catch { /* terminal */ }
    return engineInit ? eligible("S4_JS_ENGINE_INIT_FAILED") : fail(op, "S4_PROVIDER_INIT");
  }

  async function runOniguruma(op: Selecting, mode: AssetCacheMode): Promise<void> {
    const branch = await step(op, deps.oniguruma);
    if (branch === undefined) return;
    if (!branch.ok) return fail(op, "S4_IMPORT_FAILED");
    let authority, loadProvider;
    try {
      authority = createWasmAssetAuthority({ ...deps.wasmAsset, url: branch.value.assetUrl, mediaType: "application/wasm" }, deps.origin);
      loadProvider = branch.value.loadProvider;
      if (typeof loadProvider !== "function") throw new LexicalStartupFailure("S4_AUTHORITY_INVALID");
    } catch (cause) { return fail(op, ownedCode(cause, "S4_AUTHORITY_INVALID")); }
    const loader = { fetch: deps.fetch, crypto: deps.crypto, webAssembly: deps.webAssembly, assetCacheMode: mode };
    const verified = await step(op, () => loadVerifiedWasm(authority, loader, op.controller.signal));
    if (verified === undefined) return;
    if (!verified.ok) return fail(op, ownedCode(verified.error, "S4_WASM_COMPILE"));
    // The runtime leaf is imported only after the exact bytes verified and compiled.
    const leaf = await step(op, loadProvider);
    if (leaf === undefined) return;
    if (!leaf.ok) return fail(op, "S4_IMPORT_FAILED");
    const leafModule = leaf.value, compiled = verified.value;
    const created = await step(op, () => leafModule.createProviderFactory().create(compiled), disposeQuietly);
    if (created === undefined) return;
    if (!created.ok) return fail(op, "S4_PROVIDER_INIT");
    adopt(op, created.value, false);
  }

  async function run(op: Selecting): Promise<void> {
    try {
      // WebCrypto is shared by both branches, so its absence is terminal, not a fallback.
      if (!hasDigest(deps.crypto)) return fail(op, "S4_DIGEST_FAILED");
      const policy = op.key % 3, mode = MODES[(op.key - policy) / 3] as AssetCacheMode;
      await (policy === 2 ? runOniguruma(op, mode) : runJavaScript(op, policy === 0, mode));
    } catch {
      // Unreachable by design (every foreign step runs inside step); still settle once.
      fail(op, "S4_PROVIDER_INIT");
    }
  }

  return Object.freeze({
    select(policy: LexicalSelectionPolicy, assetCacheMode: AssetCacheMode): Promise<LexicalSelection> {
      const current = state;
      if (current.kind === "disposed") return Promise.reject(new LexicalStartupFailure("S4_SELECTOR_DISPOSED"));
      const key = selectionKey(policy, assetCacheMode);
      if (current.kind !== "idle") {
        return key === current.key ? current.promise
          : Promise.reject(new LexicalStartupFailure(key < 0 ? "S4_POLICY_UNSUPPORTED" : "S4_SELECTION_CONFLICT"));
      }
      if (key < 0) return Promise.reject(new LexicalStartupFailure("S4_POLICY_UNSUPPORTED"));
      let resolve!: Selecting["resolve"], reject!: Selecting["reject"];
      const promise = new Promise<LexicalSelection>((yes, no) => { resolve = yes; reject = no; });
      // Installed before any dependency runs, so synchronous reentry sees this flight.
      const op: Selecting = Object.freeze({ kind: "selecting", key, promise, resolve, reject, controller: new AbortController() });
      state = op;
      void run(op);
      return promise;
    },
    dispose(): void {
      const current = state;
      if (current.kind === "disposed") return;
      state = DISPOSED; // Terminal first: reentrant calls see disposed.
      if (current.kind === "selecting") {
        current.reject(new LexicalStartupFailure("S4_SELECTOR_DISPOSED"));
        current.controller.abort();
      } else if (current.kind === "ready") {
        try { current.epoch.dispose(); } catch { throw new LexicalStartupFailure("S4_REGISTRY_CLEANUP"); }
      }
    },
  });
}
