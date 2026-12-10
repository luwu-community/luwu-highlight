// The build's inputs: the config file, its targets and the grammar set each
// one names. Grammars are hashed as LF bytes, the form git stores, so a
// Windows checkout (CRLF) pins the same SHA-256 as the upstream blob.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { parseRawGrammar } from "./textmate.ts";

export interface GrammarInput {
  /** Relative to the config file. */
  readonly path: string;
  readonly scopeName: string;
  /** Provenance, copied to the manifest (repository, commit, path). */
  readonly upstream?: string;
  /** A page starts from it as well as from the main grammar, so nothing has to include it. */
  readonly root?: boolean;
}

export interface ProviderArtifact {
  readonly sha256: string;
  readonly payloadSha256: string;
  readonly byteLength: number;
}

/** One target: a grammar set and the asset built from it. */
export interface AssetGConfig {
  /** The main grammar first, then every grammar it includes by scope name. */
  readonly grammars: readonly GrammarInput[];
  readonly identity: {
    readonly schema: string;
    readonly schemaVersion: number;
    readonly lexicalPolicyId: string;
    /** What provider.identity names instead of asset G itself (the landed sealed plan, for a reproduction). */
    readonly providerArtifact?: ProviderArtifact;
  };
  /** Deterministic test subjects for the differential and soundness gates; they decide fallback marks, so they live here, not on the command line. */
  readonly subjects: {
    readonly seed: number;
    readonly random: number;
    /** Text files whose lines join the subjects (relative to the config file). */
    readonly files?: readonly string[];
  };
  /**
   * Bounded sources in the variant order of an asset built before variant
   * specs moved into the asset. Entries then keep those numbers and the specs
   * go to the pin, which reproduces such an asset byte for byte.
   */
  readonly legacyVariants?: readonly string[];
  /** Ship the grammars without the fields vscode-textmate never reads (tools/assetG/unread.ts). */
  readonly omitUnreadFields?: boolean;
  /** Relative to the config file. */
  readonly out: { readonly asset: string; readonly manifest: string };
}

export interface AssetGConfigFile {
  /** The target whose pin is written as source, for the provider's default. */
  readonly default: string;
  /** The default target's pin module, relative to the config file. */
  readonly pin: string;
  readonly targets: Readonly<Record<string, AssetGConfig>>;
}

export interface LoadedGrammar {
  readonly input: GrammarInput;
  readonly raw: Record<string, unknown>;
  readonly sha256: string;
  readonly gitBlob: string;
  readonly bytes: number;
  readonly normalizedCrlf: boolean;
}

export interface LoadedInputs {
  readonly configPath: string;
  readonly target: string;
  readonly config: AssetGConfig;
  readonly grammars: readonly LoadedGrammar[];
  readonly subjectLines: readonly string[];
  readonly resolvePath: (relative: string) => string;
}

export class BuildError extends Error {}

function fail(message: string): never {
  throw new BuildError(message);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

function checkTarget(value: unknown): AssetGConfig {
  if (!isRecord(value)) fail("config: a target is not an object");
  const { grammars, identity, subjects, out, legacyVariants, omitUnreadFields } = value;
  if (!Array.isArray(grammars) || grammars.length === 0) fail("config: grammars must be a non-empty array");
  for (const grammar of grammars) {
    if (!isRecord(grammar) || !isText(grammar.path) || !isText(grammar.scopeName)) fail("config: each grammar needs path and scopeName");
    if (grammar.upstream !== undefined && !isText(grammar.upstream)) fail("config: upstream must be text");
    if (grammar.root !== undefined && grammar.root !== true) fail("config: root is true or absent");
  }
  if ((grammars[0] as Record<string, unknown>).root !== undefined) fail("config: the main grammar is a root already");
  if (new Set(grammars.map((g: Record<string, unknown>) => g.scopeName)).size !== grammars.length) fail("config: duplicate scopeName");
  if (!isRecord(identity) || !isText(identity.schema) || !Number.isInteger(identity.schemaVersion) || !isText(identity.lexicalPolicyId)) {
    fail("config: identity needs schema, schemaVersion and lexicalPolicyId");
  }
  const artifact = identity.providerArtifact;
  if (artifact !== undefined && (!isRecord(artifact) || !/^[0-9a-f]{64}$/.test(String(artifact.sha256)) ||
    !/^[0-9a-f]{64}$/.test(String(artifact.payloadSha256)) || !Number.isInteger(artifact.byteLength))) {
    fail("config: providerArtifact needs sha256, payloadSha256 and byteLength");
  }
  if (!isRecord(subjects) || !Number.isInteger(subjects.seed) || !Number.isInteger(subjects.random) || (subjects.random as number) < 0) {
    fail("config: subjects needs integer seed and random");
  }
  if (subjects.files !== undefined && (!Array.isArray(subjects.files) || !subjects.files.every(isText))) fail("config: subjects.files must be paths");
  if (legacyVariants !== undefined && (!Array.isArray(legacyVariants) || !legacyVariants.every(isText) || new Set(legacyVariants).size !== legacyVariants.length)) {
    fail("config: legacyVariants must be distinct sources");
  }
  if (omitUnreadFields !== undefined && typeof omitUnreadFields !== "boolean") fail("config: omitUnreadFields must be a boolean");
  if (!isRecord(out) || !isText(out.asset) || !isText(out.manifest)) fail("config: out needs asset and manifest");
  return value as unknown as AssetGConfig;
}

function checkConfigFile(value: unknown): AssetGConfigFile {
  if (!isRecord(value) || !isRecord(value.targets) || !isText(value.default) || !isText(value.pin)) {
    fail("config: needs default, pin and targets");
  }
  if (!(value.default in value.targets)) fail(`config: default target ${value.default} is not listed`);
  for (const target of Object.values(value.targets)) checkTarget(target);
  return value as unknown as AssetGConfigFile;
}

const sha256 = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");
const gitBlob = (bytes: Uint8Array): string =>
  createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");

function readLf(path: string): { text: string; normalizedCrlf: boolean } {
  const raw = readFileSync(path, "utf8");
  if (raw.charCodeAt(0) === 0xfeff) fail(`${path}: byte order mark`);
  const text = raw.replaceAll("\r\n", "\n");
  if (text.includes("\r")) fail(`${path}: lone carriage return`);
  return { text, normalizedCrlf: text.length !== raw.length };
}

function parseJson(path: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    return fail(`${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const canonical = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) =>
  isRecord(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v);

/** Scope names a grammar includes from other grammars ("source.x" or "source.x#rule"). */
function externalScopes(grammar: unknown): Set<string> {
  const scopes = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) walk(item); return; }
    if (!isRecord(value)) return;
    for (const key in value) {
      const child = value[key];
      if (key === "include" && typeof child === "string") {
        if (!child.startsWith("#") && !child.startsWith("$")) scopes.add(child.split("#")[0]!);
      } else walk(child);
    }
  };
  walk(grammar);
  return scopes;
}

/** Where a page starts: the main grammar, then every grammar marked as a root. */
export const rootsOf = <T extends { readonly input: GrammarInput }>(grammars: readonly T[]): T[] =>
  grammars.filter((grammar, index) => index === 0 || grammar.input.root === true);

/** The config file, checked, with a resolver for the paths it names. */
export function loadConfigFile(configPath: string): { readonly path: string; readonly file: AssetGConfigFile; readonly resolvePath: (relative: string) => string } {
  const absolute = resolve(configPath);
  const base = dirname(absolute);
  return {
    path: absolute.replaceAll("\\", "/"),
    file: checkConfigFile(parseJson(absolute, readLf(absolute).text)),
    resolvePath: (relative) => resolve(base, relative).replaceAll("\\", "/"),
  };
}

export function loadInputs(configPath: string, target: string): LoadedInputs {
  const { path: absolute, file, resolvePath } = loadConfigFile(configPath);
  const config = file.targets[target];
  if (config === undefined) fail(`config: no target ${target}`);
  const grammars = config.grammars.map((input): LoadedGrammar => {
    const path = resolvePath(input.path);
    const { text, normalizedCrlf } = readLf(path);
    const bytes = new TextEncoder().encode(text);
    const raw = parseJson(path, text);
    if (!isRecord(raw)) fail(`${input.path}: not a grammar object`);
    if (raw.scopeName !== input.scopeName) fail(`${input.path}: scopeName ${String(raw.scopeName)}, config says ${input.scopeName}`);
    // The lean registry throws for injections; a grammar that needs them cannot run there.
    if ("injections" in raw || "injectionSelector" in raw) fail(`${input.path}: injections are not supported`);
    // Asset G ships JSON.parse output, so it must be what vscode-textmate itself reads.
    if (canonical(raw) !== canonical(parseRawGrammar(text, path))) fail(`${input.path}: JSON.parse differs from parseRawGrammar`);
    return { input, raw, sha256: sha256(bytes), gitBlob: gitBlob(bytes), bytes: bytes.byteLength, normalizedCrlf };
  });

  // Every external include must resolve inside the set (the lean registry fails closed), and every
  // other grammar must be reachable from the main one or a root (otherwise it only adds bytes).
  const byScope = new Map(grammars.map((g) => [g.input.scopeName, g]));
  const starts = rootsOf(grammars);
  const reached = new Set<string>(starts.map((g) => g.input.scopeName));
  const queue = [...starts];
  while (queue.length > 0) {
    const grammar = queue.shift()!;
    for (const scope of externalScopes(grammar.raw)) {
      const target = byScope.get(scope);
      if (target === undefined) fail(`${grammar.input.path} includes ${scope}, which the config does not list`);
      if (!reached.has(scope)) { reached.add(scope); queue.push(target); }
    }
  }
  const unreached = grammars.filter((g) => !reached.has(g.input.scopeName)).map((g) => g.input.scopeName);
  if (unreached.length > 0) fail(`never included from ${starts.map((g) => g.input.scopeName).join(" or ")}: ${unreached.join(", ")}`);

  const subjectLines: string[] = [];
  for (const file of config.subjects.files ?? []) subjectLines.push(...readLf(resolvePath(file)).text.split("\n"));
  return { configPath: absolute, target, config, grammars, subjectLines, resolvePath };
}
