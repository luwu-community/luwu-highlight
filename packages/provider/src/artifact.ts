import { keyListHash, scannerKeys } from "./assetKeys";
import { renderVariant } from "./bounded/familySources";
import type { VariantSpec } from "./bounded/variants";
import { LIGHT_CHECKS } from "./features";

// Asset G: the grammars and a plan indexed by their own scanner sources, in
// one file whose SHA-256 a pin fixes. tools/buildAssetG.ts derives,
// translates, checks and writes it for any grammar set, with its pin. At run
// time the pin fixes the bytes, so only what bytes cannot fix stays: the owned
// snapshot, the digest, the key-list binding and the per-engine compile of
// every pattern.

/** What the code knows about one asset G before reading it. */
export interface AssetPin {
  readonly sha256: string;
  readonly byteLength: number;
  /** Schema, schema version, SHA-256 of the main grammar's LF bytes, lexical policy. */
  readonly identity: readonly [string, number, string, string];
  /** The artifact provider.identity names: asset G itself, or the plan it reproduces. */
  readonly artifact: {
    readonly sha256: string;
    readonly payloadSha256: string;
    readonly byteLength: number;
  };
  /** The variant table of an asset that carries none in field v. */
  readonly variants?: readonly VariantSpec[];
}

export interface RuntimePlan {
  /** Position in the asset's plan (stable per asset; keys the analysis caches). */
  readonly index: number;
  readonly scannerSource: string;
  readonly pattern: string;
  readonly flags: "dgv";
  /** -1 for a native RegExp, else the bounded variant's index in the variant table. */
  readonly variant: number;
  /** The bounded variant's spec (bounded/variants.ts); null for a native RegExp. */
  readonly variantSpec: VariantSpec | null;
  /** The "dgv" RegExp the compile check built; shared, so lastIndex is set before every use. */
  readonly expression: RegExp;
}

export interface AssetIdentity {
  readonly schema: string;
  readonly schemaVersion: number;
  /** SHA-256 of the main grammar's LF bytes. */
  readonly grammarSha256: string;
  readonly lexicalPolicyId: string;
}

declare const verifiedArtifactBrand: unique symbol;

export interface VerifiedSealedArtifact {
  readonly [verifiedArtifactBrand]: true;
  readonly pin: AssetPin;
  readonly identity: AssetIdentity;
  /** The main grammar, then every grammar it includes by scope name; all deep-frozen. */
  readonly grammars: readonly unknown[];
  readonly planForSource: (source: string) => RuntimePlan | undefined;
}

/**
 * Asset G entry per key: 0 native equal to the key, a string native
 * translation, [pattern or 0, variant] bounded, null no plan (an end
 * resolved per line, or a key no rule can scan), 1 no exact JavaScript form
 * (the asset routes to the Oniguruma provider).
 */
type AssetEntry = 0 | 1 | string | readonly [0 | string, number] | null;

export interface AssetG {
  /** The main grammar. */
  readonly g: unknown;
  /** Grammars the main grammar includes by scope name, when there are any. */
  readonly x?: readonly unknown[];
  readonly i: readonly [string, number, string, string];
  readonly k: string;
  readonly p: readonly AssetEntry[];
  /** Bounded variant specs, indexed by the second element of a bounded entry; absent when the grammar has none. */
  readonly v?: readonly VariantSpec[];
}

function fail(code: string): never {
  throw new Error(code);
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined) return fail("S3_WEB_CRYPTO_UNAVAILABLE");
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  let hex = "";
  for (let index = 0; index < digest.length; index += 1) hex += digest[index]!.toString(16).padStart(2, "0");
  return hex;
}

function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return;
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  Object.freeze(value);
}

const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const typedArrayByteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")!.get!;
const typedArrayByteOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset")!.get!;
const typedArrayBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")!.get!;

// Source-internal only; never exported by the provider package root.
export function copySealedArtifactBytes(bytes: Uint8Array, expectedLength: number): Uint8Array<ArrayBuffer> {
  // Read the real view length, not an extensible instance's shadowing property.
  let byteLength: number;
  try { byteLength = Reflect.apply(typedArrayByteLength, bytes, []); }
  catch { return fail("S3_ARTIFACT_SIZE"); }
  if (byteLength !== expectedLength) fail("S3_ARTIFACT_SIZE");
  // Own one bounded snapshot across the asynchronous digest. Caller views,
  // including Buffer and shared storage, must never supply the later parse.
  // Fix the view length before copying: a length-tracking shared buffer can
  // grow concurrently after the gate, but must not enlarge our allocation.
  let fixed: Uint8Array;
  try {
    fixed = new Uint8Array(
      Reflect.apply(typedArrayBuffer, bytes, []),
      Reflect.apply(typedArrayByteOffset, bytes, []),
      expectedLength,
    );
  } catch { return fail("S3_ARTIFACT_SIZE"); }
  const owned = new Uint8Array(fixed);
  if (owned.byteLength !== expectedLength) fail("S3_ARTIFACT_SIZE");
  return owned;
}

// Failures raised after the asset hash matched. The input is then the fixed
// asset, so such a failure comes from the JavaScript environment (decode,
// parse, key derivation, RegExp construction) or from the asset's own
// routing to Oniguruma, never from tampered bytes: the selector may treat it
// as a JS engine failure and restart with Oniguruma (S4_JS_ENGINE_INIT_FAILED).
// Size, hash and anything before them are never marked, so integrity
// failures stay terminal.
const engineInitFailures = new WeakSet<object>();

export function markEngineInitFailure(cause: unknown): object {
  const failure = typeof cause === "object" && cause !== null ? cause : new Error("S3_ENGINE_INIT");
  engineInitFailures.add(failure);
  return failure;
}

export function isEngineInitFailure(value: unknown): boolean {
  return typeof value === "object" && value !== null && engineInitFailures.has(value);
}

function parseAsset(bytes: Uint8Array): AssetG {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return fail("S3_ARTIFACT_UTF8");
  }
  try {
    return JSON.parse(text) as AssetG;
  } catch {
    return fail("S3_ARTIFACT_JSON");
  }
}

/** The main grammar first, then the included ones: the order keys are derived in. */
export function assetGrammars(asset: Pick<AssetG, "g" | "x">): readonly unknown[] {
  return asset.x === undefined ? [asset.g] : [asset.g, ...asset.x];
}

export interface DecodedAsset {
  readonly identity: AssetIdentity;
  readonly grammars: readonly unknown[];
  readonly keys: readonly string[];
  /** Plans in key order; null and fallback entries have none. */
  readonly plans: readonly Omit<RuntimePlan, "expression">[];
  /** Keys the build found no exact JavaScript form for. */
  readonly fallback: readonly string[];
}

/** Decodes a parsed asset; also the build step's round-trip decoder. Checks only the binding the pin cannot give. */
export function decodeAsset(asset: AssetG, pin: Pick<AssetPin, "identity" | "variants">): DecodedAsset {
  const grammars = assetGrammars(asset);
  const keys = scannerKeys(grammars);
  if (keyListHash(keys) !== asset.k || keys.length !== asset.p.length) fail("S3_ARTIFACT_KEYS");
  const [schema, schemaVersion, grammarSha256, lexicalPolicyId] = asset.i;
  const identity: AssetIdentity = Object.freeze({ schema, schemaVersion, grammarSha256, lexicalPolicyId });
  if (!LIGHT_CHECKS && asset.i.some((part, index) => part !== pin.identity[index])) fail("S3_ARTIFACT_POLICY");
  const variants = asset.v ?? pin.variants;
  const plans: Omit<RuntimePlan, "expression">[] = [];
  const fallback: string[] = [];
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index]!;
    const entry = asset.p[index]!;
    if (entry === null) continue;
    if (entry === 1) {
      fallback.push(key);
      continue;
    }
    const isBounded = Array.isArray(entry);
    const stored = isBounded ? (entry as readonly [0 | string, number])[0] : entry as 0 | string;
    const variant = isBounded ? (entry as readonly [0 | string, number])[1] : -1;
    const variantSpec = isBounded ? variants?.[variant] ?? null : null;
    if (isBounded && variantSpec === null) fail("S3_ARTIFACT_SHAPE");
    plans.push(Object.freeze({
      index: plans.length,
      scannerSource: key,
      pattern: stored === 0 ? key : stored,
      flags: "dgv" as const,
      variant,
      variantSpec,
    }));
  }
  return { identity, grammars, keys, plans, fallback };
}

/** Size, pin and parse: what a caller needs to read the grammars, with no RegExp compile. */
async function pinnedAsset(bytes: Uint8Array, pin: AssetPin): Promise<AssetG> {
  const owned = copySealedArtifactBytes(bytes, pin.byteLength);
  if (await sha256(owned) !== pin.sha256) fail("S3_ARTIFACT_HASH");
  try {
    return parseAsset(owned);
  } catch (cause) {
    throw markEngineInitFailure(cause);
  }
}

/**
 * The pinned grammars alone (main first), for a registry that runs on another
 * engine (the Oniguruma fallback). Integrity failures are terminal, as for the
 * provider.
 */
export async function loadPinnedGrammars(bytes: Uint8Array, pin: AssetPin): Promise<readonly unknown[]> {
  const asset = await pinnedAsset(bytes, pin);
  try {
    const grammars = assetGrammars(asset);
    deepFreeze(grammars);
    if (!LIGHT_CHECKS) decodeAsset(asset, pin);
    return grammars;
  } catch (cause) {
    throw markEngineInitFailure(cause);
  }
}

export async function verifySealedMatcherArtifact(
  bytes: Uint8Array,
  pin: AssetPin,
): Promise<VerifiedSealedArtifact> {
  const asset = await pinnedAsset(bytes, pin);
  try {
    const decoded = decodeAsset(asset, pin);
    // The build marked a pattern it could not translate exactly: the whole
    // provider declines at init, where the selector still restarts with
    // Oniguruma, instead of failing on that scanner mid-document.
    if (decoded.fallback.length > 0) fail("S3_ARTIFACT_FALLBACK");
    // The pin binds each bounded spec to its source (checked at build time).
    if (!LIGHT_CHECKS && decoded.plans.some((plan) => plan.variantSpec !== null && renderVariant(plan.variantSpec) !== plan.scannerSource)) {
      fail("S3_BOUNDED_SHAPE");
    }
    // Depends on this realm's RegExp, not on the bytes, so the pin cannot replace it.
    const plans: RuntimePlan[] = [];
    for (const plan of decoded.plans) {
      let expression: RegExp;
      try {
        expression = new RegExp(plan.pattern, plan.flags);
      } catch {
        return fail("S3_ARTIFACT_PLAN");
      }
      plans.push(Object.freeze({ ...plan, expression }));
    }
    deepFreeze(decoded.grammars);
    return buildVerifiedSealedArtifact(decoded, plans, pin);
  } catch (cause) {
    throw markEngineInitFailure(cause);
  }
}

// Keep accessors in an artifact-only scope, separate from all caller/snapshot
// bytes and the asynchronous verification frame.
function buildVerifiedSealedArtifact(
  decoded: DecodedAsset,
  plans: readonly RuntimePlan[],
  pin: AssetPin,
): VerifiedSealedArtifact {
  const planBySource = new Map(plans.map((plan) => [plan.scannerSource, plan]));
  const verified = {
    pin,
    identity: decoded.identity,
    grammars: decoded.grammars,
    planForSource: (source: string) => planBySource.get(source),
  } as VerifiedSealedArtifact;
  return Object.freeze(verified);
}
