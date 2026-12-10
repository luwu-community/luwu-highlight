// The build itself, a pure function of the loaded inputs and the pinned tools:
// keys, closure, translation, bounded binding, per-line ends, gates, then the
// asset, its manifest and its pin.
import { createHash } from "node:crypto";

import { decodeAsset, type AssetG, type AssetPin, type DecodedAsset, type RuntimePlan } from "../../src/artifact.ts";
import { keyListHash, scannerKeys } from "../../src/assetKeys.ts";
import { boundedBinding, type BoundedBinding } from "./bounded.ts";
import { analysisFacts, differential, makeSubjects, type GateTarget } from "./gates.ts";
import { BuildError, rootsOf, type LoadedInputs } from "./inputs.ts";
import { onigLib, ONIG_PREFIX, ONIG_WASM_SHA256, packageVersion, sourceInventory, type DynamicRule } from "./textmate.ts";
import { CONVERSION_POLICY, translate } from "./translate.ts";
import { UNREAD_GRAMMAR_FIELDS, UNREAD_RULE_FIELDS, withoutUnreadFields } from "./unread.ts";

type Entry = 0 | 1 | string | [0 | string, number] | null;

export interface Fallback { readonly key: string; readonly reason: string }

export interface BuildResult {
  readonly asset: Uint8Array;
  readonly manifest: string;
  readonly pin: AssetPin;
  readonly fallback: readonly Fallback[];
  readonly summary: Record<string, unknown>;
}

/**
 * Per-line end families the provider resolves (src/dynamicEnd.ts accepts the
 * resolved \]=*\]): the end is \]\N\] and the begin's group N is (=*), so
 * every resolution is a plain literal of that shape.
 */
const DYNAMIC_FAMILIES = [{ id: "long-bracket-close", end: /^\\\]\\([1-9])\\\]$/, group: "(=*)" }] as const;
const RESOLVED_SAMPLES = ["\\]\\]", "\\]=\\]", "\\]==\\]", "\\]===\\]"];

const escapedAt = (text: string, index: number): boolean => {
  let slashes = 0;
  for (let k = index - 1; k >= 0 && text[k] === "\\"; k -= 1) slashes += 1;
  return slashes % 2 === 1;
};

/** Source text of capturing group n (1-based) of an Oniguruma pattern, or null. */
function groupSource(pattern: string, n: number): string | null {
  let count = 0;
  let inClass = 0;
  const opens: { group: number; at: number }[] = [];
  for (let index = 0; index < pattern.length; index += 1) {
    const unit = pattern[index];
    if (unit === "\\") { index += 1; continue; }
    if (inClass > 0) { if (unit === "[") inClass += 1; else if (unit === "]" && !escapedAt(pattern, index)) inClass -= 1; continue; }
    if (unit === "[") { inClass = 1; continue; }
    if (unit === "(") {
      const capturing = pattern[index + 1] !== "?" || /^\(\?<[A-Za-z_]/.test(pattern.slice(index, index + 4));
      opens.push({ group: capturing ? ++count : 0, at: index });
    } else if (unit === ")") {
      const open = opens.pop();
      if (open !== undefined && open.group === n) return pattern.slice(open.at, index + 1);
    }
  }
  return null;
}

function dynamicFamilyOf(rules: readonly DynamicRule[]): string | null {
  for (const family of DYNAMIC_FAMILIES) {
    if (rules.every((rule) => {
      const match = family.end.exec(rule.end);
      return rule.component === "end" && match !== null && groupSource(rule.begin, Number(match[1])) === family.group;
    })) return family.id;
  }
  return null;
}

const sha256 = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");
const encode = (asset: AssetG): Uint8Array => new TextEncoder().encode(`${JSON.stringify(asset)}\n`);
const decode = (bytes: Uint8Array, binding: BoundedBinding): DecodedAsset => {
  const asset = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as AssetG;
  return decodeAsset(asset, { identity: asset.i, ...binding.pinFields() });
};

type KeyKind =
  | { readonly kind: "plan"; readonly pattern: string }
  | { readonly kind: "perLine"; readonly family: string }
  | { readonly kind: "unreachable" }
  | { readonly kind: "fallback" };

export async function buildAssetG(inputs: LoadedInputs): Promise<BuildResult> {
  const { config } = inputs;
  // The grammars as shipped: what the runtime derives keys from and tokenizes with.
  const raws = config.omitUnreadFields ? inputs.grammars.map((g) => withoutUnreadFields(g.raw)) : inputs.grammars.map((g) => g.raw);
  const keys = scannerKeys(raws);
  if (new Set(keys).size !== keys.length) throw new BuildError("scannerKeys returned a duplicate");
  if (config.omitUnreadFields && keyListHash(scannerKeys(inputs.grammars.map((g) => g.raw))) !== keyListHash(keys)) {
    throw new BuildError("omitting unread fields changed the scanner keys");
  }

  // 1. Closure: every source release vscode-textmate can scan is a key the runtime derives.
  const inventory = await sourceInventory(raws, rootsOf(inputs.grammars).map((g) => g.input.scopeName));
  const keySet = new Set(keys);
  const outside = [...inventory.static, ...inventory.dynamic.keys()].filter((source) => !keySet.has(source));
  if (outside.length > 0) {
    const shown = outside.map((s) => JSON.stringify(s).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`));
    throw new BuildError(`vscode-textmate can scan sources that src/assetKeys.ts does not derive (\\uffff is a begin rule without an end): ${shown.join(", ")}`);
  }

  // 2. What each key needs: a translation, a per-line family, nothing, or the fallback.
  const reasons = new Map<number, string>();
  const kinds: KeyKind[] = keys.map((key, index): KeyKind => {
    const dynamicRules = inventory.dynamic.get(key);
    if (!inventory.static.has(key)) {
      if (dynamicRules === undefined) return { kind: "unreachable" };
      const family = dynamicFamilyOf(dynamicRules);
      if (family !== null) return { kind: "perLine", family };
      reasons.set(index, "back-referencing end outside the per-line families the provider resolves");
      return { kind: "fallback" };
    }
    const translation = translate(key);
    if (translation.ok) return { kind: "plan", pattern: translation.pattern };
    reasons.set(index, translation.reason);
    return { kind: "fallback" };
  });

  const main = inputs.grammars[0]!;
  const legacy = config.legacyVariants;
  const absent = legacy?.filter((source) => !keySet.has(source)) ?? [];
  if (absent.length > 0) throw new BuildError(`legacyVariants names sources that are not keys: ${absent.map((s) => JSON.stringify(s)).join(", ")}`);
  const assemble = (failed: ReadonlyMap<number, string>): { asset: AssetG; entries: Entry[]; binding: BoundedBinding } => {
    const binding = boundedBinding(legacy);
    const entries = keys.map((key, index): Entry => {
      const kind = kinds[index]!;
      if (failed.has(index)) return 1;
      if (kind.kind !== "plan") return null;
      const stored = kind.pattern === key ? 0 : kind.pattern;
      const variant = binding.variantFor(key);
      return variant < 0 ? stored : [stored, variant];
    });
    // Without included grammars or a variant table this is exactly the single-grammar layout.
    const asset: AssetG = {
      g: raws[0],
      ...(raws.length > 1 ? { x: raws.slice(1) } : {}),
      i: [config.identity.schema, config.identity.schemaVersion, main.sha256, config.identity.lexicalPolicyId],
      k: keyListHash(keys),
      p: entries,
      ...binding.assetFields(),
    };
    return { asset, entries, binding };
  };

  // 3. Gates, on plans exactly as the runtime decoder builds them. A failing key goes to the
  // fallback; the other keys' results do not depend on it.
  const first = assemble(reasons);
  const provisional = decode(encode(first.asset), first.binding);
  const indexOfKey = new Map(keys.map((key, index) => [key, index]));
  const targets: GateTarget[] = provisional.plans.map((plan) => ({
    keyIndex: indexOfKey.get(plan.scannerSource)!,
    plan: { ...plan, expression: new RegExp(plan.pattern, plan.flags) } as RuntimePlan,
    resolved: inventory.dynamic.has(plan.scannerSource) ? RESOLVED_SAMPLES : [],
  }));
  kinds.forEach((kind, index) => { if (kind.kind === "perLine") targets.push({ keyIndex: index, plan: null, resolved: RESOLVED_SAMPLES }); });
  const subjects = makeSubjects(keys, inputs.subjectLines, config.subjects.seed, config.subjects.random);
  const diff = differential(targets, subjects.scannable, await onigLib());
  const facts = analysisFacts(targets, subjects.all);
  for (const failure of [...diff.failures, ...facts.failures]) {
    if (!reasons.has(failure.keyIndex)) reasons.set(failure.keyIndex, failure.reason);
  }
  const fallback: Fallback[] = [...reasons].sort((a, b) => a[0] - b[0]).map(([index, reason]) => ({ key: keys[index]!, reason }));

  // 4. The asset, and a round trip through the runtime decoder.
  const { asset, entries, binding } = assemble(reasons);
  const bytes = encode(asset);
  const decoded = decode(bytes, binding);
  const planEntries = entries.flatMap((entry, index) => (entry === null || entry === 1 ? [] : [{ index, entry }]));
  if (
    decoded.keys.length !== keys.length || decoded.keys.some((key, index) => key !== keys[index]) ||
    decoded.plans.length !== planEntries.length ||
    decoded.fallback.length !== fallback.length || decoded.fallback.some((key, index) => key !== fallback[index]!.key)
  ) throw new BuildError("round trip: keys, plan count or fallback list differ");
  decoded.plans.forEach((plan, index) => {
    const { index: keyIndex, entry } = planEntries[index]!;
    const stored = Array.isArray(entry) ? entry[0] : entry;
    const variant = Array.isArray(entry) ? entry[1] : -1;
    if (plan.scannerSource !== keys[keyIndex] || plan.pattern !== (stored === 0 ? keys[keyIndex] : stored) || plan.variant !== variant) {
      throw new BuildError(`round trip: ${JSON.stringify(keys[keyIndex])}`);
    }
  });

  // 5. Pin and manifest.
  const assetSha256 = sha256(bytes);
  const artifact = config.identity.providerArtifact ?? {
    sha256: assetSha256,
    payloadSha256: sha256(JSON.stringify({ k: asset.k, p: asset.p, ...(asset.v === undefined ? {} : { v: asset.v }) })),
    byteLength: bytes.byteLength,
  };
  const pin: AssetPin = { sha256: assetSha256, byteLength: bytes.byteLength, identity: asset.i, artifact, ...binding.pinFields() };
  const bounded = entries.flatMap((entry, index) => Array.isArray(entry)
    ? [{ variant: entry[1], familyId: binding.familyOf(entry[1]), key: keys[index] }]
    : []);
  const perLine = kinds.flatMap((kind, index) => kind.kind === "perLine" && !reasons.has(index) ? [{ key: keys[index], family: kind.family }] : []);
  const counts = {
    keys: keys.length,
    native: entries.filter((entry) => entry === 0 || typeof entry === "string").length,
    bounded: bounded.length,
    dynamic: perLine.length,
    unreachable: kinds.filter((kind) => kind.kind === "unreachable").length,
    fallback: fallback.length,
    sameAsKey: entries.filter((entry) => entry === 0 || (Array.isArray(entry) && entry[0] === 0)).length,
  };
  const manifest = `${JSON.stringify({
    target: inputs.target,
    assetG: { file: config.out.asset.split("/").pop(), keyListHash: asset.k },
    pin,
    grammars: inputs.grammars.map((g) => ({
      scopeName: g.input.scopeName, path: g.input.path, upstream: g.input.upstream ?? null, ...(g.input.root === true ? { root: true } : {}),
      sha256Lf: g.sha256, gitBlob: g.gitBlob, bytesLf: g.bytes,
    })),
    ...(config.omitUnreadFields ? { omittedFields: { grammar: UNREAD_GRAMMAR_FIELDS, rule: UNREAD_RULE_FIELDS } } : {}),
    tools: {
      "oniguruma-to-es": packageVersion("oniguruma-to-es"),
      "vscode-textmate": packageVersion("vscode-textmate"),
      "vscode-oniguruma": packageVersion("vscode-oniguruma"),
      onigWasmSha256: ONIG_WASM_SHA256,
      onigPrefix: ONIG_PREFIX,
      conversionPolicy: CONVERSION_POLICY,
    },
    plans: counts,
    bounded,
    dynamic: perLine,
    fallback,
    closure: { rulesCreated: inventory.rules, scannedSources: inventory.static.size, perLineSources: inventory.dynamic.size },
    facts: {
      alternatives: facts.alternatives, byMode: facts.byMode, wholeAccepted: facts.wholeAccepted,
      literals: facts.literals, digest: facts.digest,
    },
    gates: {
      subjects: { seed: config.subjects.seed, all: subjects.all.length, scannable: subjects.scannable.length },
      differential: { tests: diff.tests, matches: diff.matches, failures: diff.failures.length },
      analysis: { tests: facts.tests, matches: facts.matches, failures: facts.failures.length },
    },
  }, null, 1)}\n`;
  return {
    asset: bytes,
    manifest,
    pin,
    fallback,
    summary: { target: inputs.target, assetSha256, bytes: bytes.byteLength, keyListHash: asset.k, ...counts, facts: facts.digest },
  };
}
