// Asset G's grammar targets as its config and manifests record them, for builds in Node: where each target's
// grammars and asset are, the pin a bundle of it ships, and the identity of every grammar it carries.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AssetPin } from "../src/artifact.ts";
import { renderPin } from "../tools/assetG/pin.ts";

// LUWU_HL_REPO: a bundled copy of a repository tool (the provider's Node exactness run) is not beside this file.
const PROVIDER = process.env["LUWU_HL_REPO"] === undefined ? resolve(import.meta.dirname, "..") : `${process.env["LUWU_HL_REPO"]}/packages/provider`;
export const ASSET_CONFIG = resolve(PROVIDER, "asset-g.config.json").replaceAll("\\", "/");

interface ConfigFile {
  readonly default: string;
  readonly targets: Readonly<Record<string, {
    readonly grammars: readonly { readonly path: string; readonly scopeName: string; readonly root?: boolean }[];
    readonly out: { readonly asset: string; readonly manifest: string };
    readonly omitUnreadFields?: boolean;
  }>>;
}

/** One grammar file as asset G was built from it: what a consumer compares with its own pin. */
export interface GrammarIdentity {
  readonly scopeName: string;
  /**
   * Where it was copied from: repository, commit and path. A grammar written in this repository names it as
   * `luwu-highlight` with an empty commit, as this repository's own commit is what pins it.
   */
  readonly repository: string;
  readonly commit: string;
  readonly path: string;
  /** Git's blob id of the file as committed upstream (LF). */
  readonly gitBlob: string;
  readonly sha256Lf: string;
  readonly bytesLf: number;
}

const CONFIG = JSON.parse(readFileSync(ASSET_CONFIG, "utf8")) as ConfigFile;
export const ASSET_TARGET_NAMES: readonly string[] = Object.keys(CONFIG.targets);
export const DEFAULT_ASSET_TARGET: string = CONFIG.default;

interface ManifestGrammar { readonly scopeName: string; readonly path: string; readonly upstream: string | null; readonly gitBlob: string; readonly sha256Lf: string; readonly bytesLf: number }

/** The repository a grammar written here names as its source. */
export const OWN_REPOSITORY = "luwu-highlight";

export class AssetTarget {
  readonly name: string;
  readonly isDefault: boolean;
  /** The main grammar's scope. */
  readonly scope: string;
  /** Every grammar in the asset, the main one first. */
  readonly scopes: readonly string[];
  /** The grammars a page starts from: the main one, then those its config marks as roots. */
  readonly roots: readonly string[];
  /** Grammar files, the main one first. */
  readonly grammarPaths: readonly string[];
  readonly asset: string;
  readonly manifest: string;
  /** The asset ships its grammars without the fields vscode-textmate never reads. */
  readonly omitUnreadFields: boolean;

  constructor(name: string) {
    const config = CONFIG.targets[name];
    if (config === undefined) throw new Error(`HL_TARGET: unknown target ${name}; use ${ASSET_TARGET_NAMES.join(" or ")}`);
    const at = (relative: string) => resolve(dirname(ASSET_CONFIG), relative).replaceAll("\\", "/");
    this.name = name;
    this.isDefault = name === CONFIG.default;
    this.scope = config.grammars[0]!.scopeName;
    this.scopes = config.grammars.map((g) => g.scopeName);
    this.roots = config.grammars.filter((g, index) => index === 0 || g.root === true).map((g) => g.scopeName);
    this.grammarPaths = config.grammars.map((g) => at(g.path));
    this.asset = at(config.out.asset);
    this.manifest = at(config.out.manifest);
    this.omitUnreadFields = config.omitUnreadFields === true;
  }

  private readManifest(): { readonly pin: AssetPin; readonly grammars: readonly ManifestGrammar[] } {
    return JSON.parse(readFileSync(this.manifest, "utf8"));
  }

  /** The pin of this target's asset G, as its build recorded it. */
  pin(): AssetPin {
    return this.readManifest().pin;
  }

  /** The grammars asset G carries, main first, as its build recorded them (checked by buildAssetG --check). */
  grammars(): GrammarIdentity[] {
    return this.readManifest().grammars.map((g) => {
      if (g.upstream === null) return { scopeName: g.scopeName, repository: OWN_REPOSITORY, commit: "", path: g.path, gitBlob: g.gitBlob, sha256Lf: g.sha256Lf, bytesLf: g.bytesLf };
      const m = /^([^@]+)@([0-9a-f]{40}):(.+)$/.exec(g.upstream);
      if (m === null) throw new Error(`HL_GRAMMAR_UPSTREAM: ${g.upstream}`);
      return { scopeName: g.scopeName, repository: m[1]!, commit: m[2]!, path: m[3]!, gitBlob: g.gitBlob, sha256Lf: g.sha256Lf, bytesLf: g.bytesLf };
    });
  }

  assetBytes(): Uint8Array {
    return new Uint8Array(readFileSync(this.asset));
  }

  /** The grammar texts as git stores them (LF), main first. */
  grammarTexts(): string[] {
    return this.grammarPaths.map((path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n"));
  }
}

export function assetTarget(name: string = DEFAULT_ASSET_TARGET): AssetTarget {
  return new AssetTarget(name);
}

interface PluginBuild {
  onLoad(options: { filter: RegExp }, load: () => { contents: string; loader: "ts" }): void;
}

/**
 * A bundle of a target other than the default ships that target's pin: the provider's generated pin module is
 * replaced by one rendered from the target's manifest. Works as an esbuild plugin and as a Bun.build plugin; none
 * for the default target, whose pin is the module on disk.
 */
export function pinPlugins(target: Pick<AssetTarget, "name" | "isDefault" | "pin">): { name: string; setup(build: PluginBuild): void }[] {
  if (target.isDefault) return [];
  return [{
    name: "luwu-hl-target-pin",
    setup(build) {
      build.onLoad({ filter: /[\\/]provider[\\/]src[\\/]assetGPin\.ts$/ }, () => ({
        contents: renderPin(target.pin(), `the ${target.name} target's manifest`),
        loader: "ts",
      }));
    },
  }];
}

/** The pin module of a target, for a bundler that takes an alias rather than a plugin. */
export function pinModule(target: Pick<AssetTarget, "name" | "pin">): string {
  return renderPin(target.pin(), `the ${target.name} target's manifest`);
}
