// The build function and the prerender, for a host's build (Bun). buildHighlighter writes the worker chunk, its lazy
// chunks and the data assets to a folder the host serves at a public path, and returns what a page needs to use
// them: the inline head script (with and without the paint cache), the stylesheet, the defines for the page bundle,
// the header rules, the identity and a prerender, which serves the lazy targets too. createPrerenderer is the same
// prerender without an output folder.
// Nothing is written inside the highlighter's tree: intermediate files go to the scratch folder.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ASSET_TARGET_NAMES, assetTarget, pinModule, pinPlugins, type AssetTarget, type GrammarIdentity } from "../../provider/build/targets.ts";
import { ROLE_CLASSIFIER_VERSION } from "../../textmate/src/roles.ts";
import { defaultSiteOptions, defineName, featureDefaults, type FeatureName } from "../src/features";
import { checkHeaders, headerRules, type HeaderRule } from "../src/headers";
import { writeLazyFile } from "../src/lazyFile";
import { joinLines, type PrerenderSeed } from "../src/seed";
import { staticBlock, staticHtml } from "../src/staticBlock";
import { roleCss } from "../src/theme";
import { ownPackagesPlugin } from "./resolve";
import { entryModuleCurrent, entryModuleText, entryOverridePlugin, scanVendorImports, vendorFromEntryPlugin } from "./tmVendor";

export type { GrammarIdentity, HeaderRule, PrerenderSeed };

const LOADER = resolve(import.meta.dirname, "..").replaceAll("\\", "/");
const slash = (p: string) => p.replaceAll("\\", "/");
const sha256 = (data: string | Uint8Array, encoding: "hex" | "base64" = "hex") => createHash("sha256").update(data).digest(encoding);

/** vscode-oniguruma 2.0.1's onig.wasm, the one every check and the S4 identity pin. */
export const ONIG_WASM_SHA256 = "76ebc1f0d87b2e7449a45ff3cd1a1546a9f05f54bdac44ee03e8a2b8348897be";
/** The start-up deadline the page's supervisor gives a worker, in active milliseconds. */
export const S4_DEADLINE_MS = 20_000;

// Dependencies

export interface Dependencies {
  /** The node_modules folder they were found in. */
  readonly root: string;
  readonly esbuild: string;
  readonly terser: string;
  readonly onigWasm: string;
}

/** The build's tools in `root`, or in the node_modules this package resolves esbuild from (hoisted or not). */
export function dependencies(root?: string): Dependencies {
  const base = slash(root ?? dirname(dirname(createRequire(import.meta.url).resolve("esbuild/package.json"))));
  const found = { root: base, esbuild: `${base}/esbuild/lib/main.js`, terser: `${base}/terser/main.js`, onigWasm: `${base}/vscode-oniguruma/release/onig.wasm` };
  for (const path of [found.esbuild, found.terser, found.onigWasm]) if (!existsSync(path)) throw new Error(`HL_DEPENDENCY_MISSING: ${path}`);
  return found;
}

const defaultScratch = () => slash(`${tmpdir()}/luwu-highlight-build`);

// Identity

/** vscode-textmate's build as the fork ships it: its sources and vendored interpreter. */
function textmateHash(): string {
  const h = createHash("sha256");
  const walk = (dir: string) => {
    for (const f of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (f.isDirectory()) walk(`${dir}/${f.name}`); else h.update(f.name).update(readFileSync(`${dir}/${f.name}`));
    }
  };
  walk(`${LOADER}/../textmate/src`);
  walk(`${LOADER}/../textmate/vendor`);
  return h.digest("hex").slice(0, 12);
}

/** The highlighter's stylesheet: static blocks and the default palette as plain class rules (a page's own rules replace the palette). */
export const STYLESHEET = `.lw-static{margin:0;white-space:pre}${roleCss()}`;

export interface BuildIdentity {
  /** Asset G (grammars and scanner plan), TM's build, the role classifier and the stylesheet: every paint seed and cache record carries it. */
  readonly key: string;
  /** Per view target, every grammar file its colours come from (its own and those it includes), by git blob, its own first. */
  readonly grammars: Readonly<Record<string, readonly GrammarIdentity[]>>;
}

/** A target's grammar and the asset's grammars it reaches through includes (the Luwu and Luau pair include each other). */
function grammarsByTarget(asset: AssetTarget): Record<string, GrammarIdentity[]> {
  const files = asset.grammars();
  const all = asset.grammarTexts();
  const texts = new Map(asset.scopes.map((scope, i) => [scope, all[i]!]));
  const out: Record<string, GrammarIdentity[]> = {};
  for (const root of asset.scopes) {
    const seen = [root];
    for (let i = 0; i < seen.length; i++) {
      for (const m of texts.get(seen[i]!)!.matchAll(/"include"\s*:\s*"(source\.[\w.-]+?)(?:#[^"]*)?"/g)) {
        if (texts.has(m[1]!) && !seen.includes(m[1]!)) seen.push(m[1]!);
      }
    }
    out[root.replace(/^source\./, "")] = seen.map(scope => files.find(f => f.scopeName === scope)!);
  }
  return out;
}

/** The identity of a data file's colours: its bytes, with the asset or assets whose grammar files it carries. */
function identityOf(assets: AssetTarget | readonly AssetTarget[], bytes: Uint8Array): BuildIdentity {
  return {
    key: `g${sha256(bytes).slice(0, 16)}.t${textmateHash()}.${ROLE_CLASSIFIER_VERSION}.s${sha256(STYLESHEET).slice(0, 8)}`,
    grammars: Object.assign({}, ...(Array.isArray(assets) ? assets : [assets]).map(a => grammarsByTarget(a))),
  };
}

/** View targets an asset serves: its grammars' scopes without "source." ("luwu", "luau"). */
const targetsOf = (asset: AssetTarget): string[] => asset.scopes.map(s => s.replace(/^source\./, ""));

/** An asset's bytes, which must be the ones its pin names, or every tier would refuse them at run time. */
function pinnedBytes(asset: AssetTarget): Uint8Array {
  const bytes = asset.assetBytes();
  if (sha256(bytes) !== asset.pin().sha256) throw new Error(`HL_ASSET_PIN: ${asset.asset} is not the asset its manifest pins; run packages/provider/tools/buildAssetG.ts`);
  return bytes;
}

/** The lazy assets' targets, each served by one lazy asset and by none of the assets the page starts workers for. */
function lazyTargetsOf(eager: readonly AssetTarget[], lazy: readonly AssetTarget[]): string[] {
  const names = [...eager, ...lazy].map(a => a.name);
  if (new Set(names).size !== names.length) throw new Error(`HL_ASSETS: ${names.join(", ")} names an asset twice`);
  const eagerTargets = new Set(eager.flatMap(targetsOf));
  const lazyTargets = lazy.flatMap(targetsOf);
  if (new Set(lazyTargets).size !== lazyTargets.length || lazyTargets.some(t => eagerTargets.has(t))) {
    throw new Error(`HL_LAZY_TARGETS: the lazy targets ${lazyTargets.join(", ")} must be served by one lazy asset each and by no other asset`);
  }
  return lazyTargets;
}

/** The lazy file's bytes and the identity its targets' colours carry. */
function lazyFileOf(lazy: readonly AssetTarget[]): { bytes: Uint8Array; identity: BuildIdentity } {
  const bytes = writeLazyFile(lazy.map(a => ({ pin: a.pin(), bytes: pinnedBytes(a) })));
  return { bytes, identity: identityOf(lazy, bytes) };
}

export interface AssetReport {
  readonly name: string;
  /** The asset a build uses when it names none. */
  readonly isDefault: boolean;
  /** The view targets it serves, its main grammar's first. */
  readonly targets: readonly string[];
  readonly identity: BuildIdentity;
}

/** Every asset G the highlighter has, with the identity a build of it carries, read from the generated files without bundling. */
export function highlighterAssets(): AssetReport[] {
  return ASSET_TARGET_NAMES.map(name => {
    const asset = assetTarget(name);
    return { name, isDefault: asset.isDefault, targets: targetsOf(asset), identity: identityOf(asset, asset.assetBytes()) };
  });
}

// Prerender

export interface PrerenderOptions {
  /** The view target ("luwu", "luau"); default: the asset's main grammar. */
  readonly target?: string;
  /** Roles the page draws as plain text: bare text in the markup. The seed keeps every span. */
  readonly plainRoles?: readonly number[];
}

export interface Prerender {
  readonly target: string;
  /** The text as prerendered: line breaks normalized to "\n", as CodeMirror's document gives it back. */
  readonly text: string;
  /** The static block's inner markup (src/staticBlock.ts). */
  readonly html: string;
  /** The whole static block: `<pre class="lw-static" data-lw-target="..." data-lw-identity="...">html</pre>`. */
  readonly block: string;
  /** The same colours for a view of this text: the page function's seed takes it. */
  readonly seed: PrerenderSeed;
}

export interface Prerenderer {
  readonly identity: BuildIdentity;
  /** The view targets it can prerender: its asset's, then the lazy assets'. */
  readonly targets: readonly string[];
  prerender(text: string, options?: PrerenderOptions): Prerender;
}

export interface PrerendererOptions {
  /** Which asset G: "luwu" (default) serves the targets luwu and luau. */
  readonly asset?: string;
  /** A build's lazy assets: their targets' prerenders carry the lazy file's identity, as that build's do (default none). */
  readonly lazyAssets?: readonly string[];
  readonly dependencyRoot?: string;
  readonly scratchDir?: string;
}

interface PackedGrammar { tokenizeLinePacked(line: string, state: unknown): { pairs: Uint32Array; wide: boolean; endState: unknown } }

/** The minimal exact core, as the worker's first tier runs it, bundled once into the scratch folder and imported. */
async function loadCore(asset: AssetTarget, assetBytes: Uint8Array, deps: Dependencies, scratch: string): Promise<{ initial: unknown; grammars: Map<string, PackedGrammar> }> {
  // Bundled first: the lean vscode-textmate re-exports types without `type`, which only a bundler accepts.
  const esbuild: any = await import(pathToFileURL(deps.esbuild).href);
  const r = await esbuild.build({
    entryPoints: [`${LOADER}/src/assembly.ts`], bundle: true, write: false, format: "esm", platform: "neutral", target: "es2022", logLevel: "error",
    nodePaths: [deps.root], plugins: [...pinPlugins(asset), ownPackagesPlugin()], tsconfigRaw: { compilerOptions: { useDefineForClassFields: false } },
  });
  const code: string = r.outputFiles[0].text;
  const file = `${scratch}/core-${sha256(code).slice(0, 12)}.mjs`;
  mkdirSync(scratch, { recursive: true });
  if (!existsSync(file)) writeFileSync(file, code);
  const asm: any = await import(pathToFileURL(file).href);
  const core = await asm.createCoreLib(assetBytes, true);
  const registry = new asm.Registry({ onigLib: Promise.resolve(core.lib), loadGrammar: asm.supplyGrammars(core.grammars) });
  const grammars = new Map<string, PackedGrammar>();
  for (const scope of asset.scopes) {
    const g = await registry.loadGrammar(scope);
    if (g === null) throw new Error(`HL_PRERENDER_GRAMMAR: ${scope}`);
    grammars.set(scope.replace(/^source\./, ""), g);
  }
  return { initial: asm.INITIAL, grammars };
}

/** A target's grammar as its asset's core tier runs it, and the identity its colours carry. */
interface PrerenderTarget {
  readonly identity: BuildIdentity;
  readonly initial: unknown;
  readonly grammar: PackedGrammar;
}

/** The asset's targets under its identity, then each lazy asset's under the lazy file's, every one on its own asset's core. */
async function prerenderTargets(
  asset: AssetTarget, identity: BuildIdentity, lazy: { assets: readonly AssetTarget[]; identity: BuildIdentity } | null, deps: Dependencies, scratch: string,
): Promise<Map<string, PrerenderTarget>> {
  const out = new Map<string, PrerenderTarget>();
  const add = (core: { initial: unknown; grammars: Map<string, PackedGrammar> }, id: BuildIdentity): void => {
    for (const [target, grammar] of core.grammars) out.set(target, { identity: id, initial: core.initial, grammar });
  };
  add(await loadCore(asset, pinnedBytes(asset), deps, scratch), identity);
  for (const a of lazy?.assets ?? []) add(await loadCore(a, pinnedBytes(a), deps, scratch), lazy!.identity);
  return out;
}

function prerenderWith(targets: ReadonlyMap<string, PrerenderTarget>, main: string) {
  return (text: string, options: PrerenderOptions = {}): Prerender => {
    const target = options.target ?? main;
    const served = targets.get(target);
    if (served === undefined) throw new Error(`HL_NO_TARGET: no grammar for ${target}; use ${[...targets.keys()].join(" or ")}`);
    const { identity, grammar } = served;
    const normalized = text.replace(/\r\n?/g, "\n");
    const lines = normalized.split("\n");
    const spans: Uint32Array[] = new Array(lines.length);
    let state = served.initial;
    for (let i = 0; i < lines.length; i++) {
      const r = grammar.tokenizeLinePacked(lines[i]!, state);
      if (r.wide) throw new RangeError(`HL_PRERENDER_WIDE_LINE: line ${i + 1} has 2^24 code units or more`);
      spans[i] = r.pairs;
      state = r.endState;
    }
    const html = staticHtml(lines, spans, options.plainRoles);
    const { prefix, pairs } = joinLines(spans);
    return {
      target, text: normalized, html, block: staticBlock(html, target, identity.key),
      seed: { identity: `${identity.key}#${target}`, text: normalized, lineCount: lines.length, prefix: [...prefix], pairs: [...pairs] },
    };
  };
}

/** The prerender alone: a documentation build colours static blocks with it and needs no output folder. */
export async function createPrerenderer(options: PrerendererOptions = {}): Promise<Prerenderer> {
  const asset = assetTarget(options.asset);
  const identity = identityOf(asset, pinnedBytes(asset));
  const lazyAssets = (options.lazyAssets ?? []).map(name => assetTarget(name));
  const lazyTargets = lazyTargetsOf([asset], lazyAssets);
  const lazy = lazyAssets.length === 0 ? null : { assets: lazyAssets, identity: lazyFileOf(lazyAssets).identity };
  const targets = await prerenderTargets(asset, identity, lazy, dependencies(options.dependencyRoot), slash(options.scratchDir ?? defaultScratch()));
  return { identity, targets: [...targetsOf(asset), ...lazyTargets], prerender: prerenderWith(targets, targetsOf(asset)[0]!) };
}

// Build

export interface BuildOptions {
  /** Where the worker chunk, its lazy chunks and the data assets are written (made if missing). */
  readonly outDir: string;
  /** The URL path outDir is served at, starting and ending with "/". */
  readonly publicPath: string;
  /** The text the page opens first; its prerender is the result's defaultPrerender. */
  readonly defaultDocument?: string;
  /** The view target of the default document (default: the asset's main grammar). */
  readonly defaultTarget?: string;
  /** Which asset G: "luwu" (default) serves the targets luwu and luau. */
  readonly asset?: string;
  /** Further assets G the page can colour views from, each with its own worker, started when a view first names it (default none). */
  readonly extraAssets?: readonly string[];
  /**
   * Assets G whose targets the first asset's worker adds on first need, from one lazy file it fetches then (default
   * none). Their targets must be served by no other asset.
   */
  readonly lazyAssets?: readonly string[];
  /** The node_modules holding esbuild, terser and vscode-oniguruma (default: where this package resolves esbuild). */
  readonly dependencyRoot?: string;
  /** Intermediate files (default: luwu-highlight-build in the OS temp folder). */
  readonly scratchDir?: string;
  /** Loader features by name (src/features.ts), over their production defaults. */
  readonly features?: Partial<Record<FeatureName, boolean | number>>;
  /** Other packages' switches as `<package>.<name>`: provider.dispatch, textmate.incremental, engine.statesOnly, editor.syncCall, ... */
  readonly packageSwitches?: Readonly<Record<string, boolean | number>>;
  /** Guessed colours compiled in (default true; the page can still turn them off at run time). */
  readonly provisional?: boolean;
  /** COOP and COEP on the documents, CORP on the assets: turns on the editor's SharedArrayBuffer path (default true). */
  readonly crossOriginIsolation?: boolean;
  /** TM's full interpreter in the worker entry instead of a lazy chunk (a size variant). */
  readonly tmFull?: boolean;
  /** Document paths the page headers apply to (default ["/", "/index.html"]). */
  readonly documents?: readonly string[];
  /** Path patterns of the page's own assets, which get the asset headers too (default none). */
  readonly assets?: readonly string[];
  /** Remove outDir's files first (default false). */
  readonly clean?: boolean;
}

export interface HeadScript {
  /** A classic script for an inline <script> in the document head, before any module. */
  readonly script: string;
  /** Its base64 SHA-256, for a CSP script-src 'sha256-...' source. */
  readonly sha256: string;
}

export type BuildFile = "worker" | "asset-g" | "accel" | "tm-full" | "onig-fallback" | "onig" | "lazy";

/** The lazy file: the lazy assets' targets, which the first asset's worker serves once it has fetched the file. */
export interface LazyBuild {
  readonly assets: readonly string[];
  readonly targets: readonly string[];
  /** Its file in outDir, and the URL and SHA-256 the worker fetches and checks it by. */
  readonly file: string;
  readonly url: string;
  readonly sha256: string;
  /** One identity for every lazy target's paint seeds: the file, TM's build, the role classifier and the stylesheet. */
  readonly identity: BuildIdentity;
}

/** One asset G of a build: its worker and the files only that worker reads. */
export interface AssetBuild {
  readonly name: string;
  readonly targets: readonly string[];
  readonly identity: BuildIdentity;
  readonly workerUrl: string;
  readonly assetUrl: string;
  /** Its own files in outDir; the tm-full, onig-fallback and onig files are shared. */
  readonly files: Readonly<Record<"worker" | "asset-g" | "accel", string>>;
}

export interface HighlighterBuild extends Prerenderer {
  readonly asset: string;
  /** Every asset G the page carries: `asset` first, then `extraAssets` in order. */
  readonly assetBuilds: readonly AssetBuild[];
  /** The lazy file, or null without lazyAssets. */
  readonly lazy: LazyBuild | null;
  /** Files written to outDir, by role (tm-full is absent with tmFull). */
  readonly files: Readonly<Partial<Record<BuildFile, string>>>;
  readonly workerUrl: string;
  readonly assetUrl: string;
  /** Starts the worker, fetches asset G, opens the paint cache. */
  readonly head: HeadScript;
  /** The same without the paint cache: the embed's (item 14). */
  readonly headWithoutPaintCache: HeadScript;
  /** The worker chunk to <link rel="modulepreload">, or null with the feature off. */
  readonly modulepreload: string | null;
  readonly stylesheet: string;
  /** Defines for the page bundle (vite define / esbuild define), every value JSON. */
  readonly defines: Readonly<Record<string, string>>;
  /** Module aliases for the page bundle: an asset other than the default ships its own pin. */
  readonly alias: Readonly<Record<string, string>>;
  /** Response headers by path pattern (Cloudflare Pages `_headers` semantics; renderHeaders writes the file). */
  readonly headers: readonly HeaderRule[];
  readonly defaultPrerender: Prerender | null;
  readonly features: Readonly<Record<FeatureName, boolean | number>>;
  readonly mangledProps: number;
}

const PACKAGE_PREFIX: Record<string, string> = { provider: "PROVIDER", textmate: "TEXTMATE", engine: "ENGINE", editor: "EDITOR" };
const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();

/** Every package switch, defined: an undefined `typeof __LUWU_HL_X__` is a runtime check no minifier can fold. */
function switchDefines(features: Record<FeatureName, boolean | number>, provisional: boolean, packageSwitches: Readonly<Record<string, boolean | number>>): Record<string, string> {
  const out: Record<string, string> = Object.fromEntries(Object.entries(features).map(([k, v]) => [defineName(k as FeatureName), JSON.stringify(v)]));
  const read = (pkg: string) => readFileSync(`${LOADER}/../${pkg}/src/features.ts`, "utf8");
  let found = 0;
  for (const pkg of ["provider", "textmate"]) {
    for (const m of read(pkg).matchAll(/typeof (__LUWU_HL_[A-Z0-9_]+__) [!=]== "(?:boolean|undefined)" \? \1 : (true|false)/g)) { out[m[1]!] = m[2]!; found++; }
  }
  if (found < 14) throw new Error(`HL_MODULE_SWITCHES: found ${found}`);
  found = 0;
  for (const pkg of ["engine", "codemirror"]) {
    for (const m of read(pkg).matchAll(/(__LUWU_HL_(?:ENGINE|EDITOR)_[A-Z0-9_]+__) === "undefined" \? undefined : \1, (true|false)\)/g)) { out[m[1]!] = m[2]!; found++; }
  }
  if (found < 12) throw new Error(`HL_ENGINE_EDITOR_SWITCHES: found ${found}`);
  out["__LUWU_HL_EDITOR_DEBUG__"] = "false";
  if (!provisional) for (const name of ["__LUWU_HL_ENGINE_PROVISIONAL__", "__LUWU_HL_EDITOR_PROVISIONAL_PAINT__", "__LUWU_HL_EDITOR_MAP_STALE__"]) out[name] = "false";
  for (const [key, value] of Object.entries(packageSwitches)) {
    const dot = key.indexOf(".");
    const prefix = dot > 0 ? PACKAGE_PREFIX[key.slice(0, dot)] : undefined;
    if (prefix === undefined) throw new Error(`HL_SWITCH: ${key}; use <package>.<name> with package ${Object.keys(PACKAGE_PREFIX).join(", ")}`);
    const name = `__LUWU_HL_${prefix}_${snake(key.slice(dot + 1))}__`;
    if (!(name in out)) throw new Error(`HL_SWITCH: unknown package switch ${name}`);
    out[name] = JSON.stringify(value);
  }
  return out;
}

export async function buildHighlighter(options: BuildOptions): Promise<HighlighterBuild> {
  const { publicPath } = options;
  if (!/^\/(.*\/)?$/.test(publicPath)) throw new Error(`HL_PUBLIC_PATH: ${publicPath} must start and end with "/"`);
  const outDir = slash(resolve(options.outDir));
  const scratch = slash(options.scratchDir ?? defaultScratch());
  const deps = dependencies(options.dependencyRoot);
  const asset = assetTarget(options.asset);
  const assets = [asset, ...(options.extraAssets ?? []).map(name => assetTarget(name))];
  const lazyAssets = (options.lazyAssets ?? []).map(name => assetTarget(name));
  const lazyTargets = lazyTargetsOf(assets, lazyAssets);
  const provisional = options.provisional ?? true;
  const site = { ...defaultSiteOptions, crossOriginIsolation: options.crossOriginIsolation ?? defaultSiteOptions.crossOriginIsolation };
  for (const key of Object.keys(options.features ?? {})) if (!(key in featureDefaults)) throw new Error(`HL_FEATURE: unknown feature ${key}`);
  const features = { ...featureDefaults, ...options.features } as Record<FeatureName, boolean | number>;
  const defines = switchDefines(features, provisional, options.packageSwitches ?? {});
  const esbuild: any = await import(pathToFileURL(deps.esbuild).href);
  const terser: any = await import(pathToFileURL(deps.terser).href);

  if (options.clean) rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  mkdirSync(`${scratch}/build`, { recursive: true });
  const emit = (role: BuildFile, data: string | Uint8Array, ext: string): string => {
    const name = `${role}-${sha256(data).slice(0, 10)}.${ext}`;
    writeFileSync(`${outDir}/${name}`, data);
    return name;
  };

  // 1. Data assets, each the one its pin names.
  const data = assets.map(a => {
    const bytes = pinnedBytes(a);
    const file = emit("asset-g", bytes, "json");
    return { bytes, file, url: `${publicPath}${file}`, identity: identityOf(a, bytes) };
  });
  const lazyData = lazyAssets.length === 0 ? null : lazyFileOf(lazyAssets);
  const lazyFile = lazyData === null ? "" : emit("lazy", lazyData.bytes, "json");
  const lazy: LazyBuild | null = lazyData === null ? null : {
    assets: lazyAssets.map(a => a.name), targets: lazyTargets, file: lazyFile, url: `${publicPath}${lazyFile}`, sha256: sha256(lazyData.bytes),
    identity: lazyData.identity,
  };
  const wasm = readFileSync(deps.onigWasm);
  if (sha256(wasm) !== ONIG_WASM_SHA256) throw new Error(`HL_WASM_IDENTITY: ${deps.onigWasm} is not vscode-oniguruma 2.0.1's onig.wasm`);
  const wasmFile = emit("onig", wasm, "wasm");
  const { url: assetUrl, identity } = data[0]!;

  // 2. Worker chunks. Lazy chunks are separate builds that import nothing back, so the entry stays one flat module
  // (and WebKit never re-evaluates it); one mangle cache keeps property names consistent across all of them, every
  // asset's included. A worker and its accelerator read their asset's pin; the other lazy chunks are shared.
  const tmPlugin = {
    name: "tm-full",
    setup(b: any) {
      if (options.tmFull) b.onResolve({ filter: /textmate\/src\/core$/ }, (a: any) => ({ path: slash(`${a.resolveDir}/${a.path.replace(/core$/, "index")}.ts`) }));
    },
  };
  let mangleCache: Record<string, string | false> = {};
  async function bundle(entry: string, pinned: AssetTarget, extra: Record<string, string>, banner = "", mangle = true, plugins: unknown[] = []): Promise<string> {
    const r = await esbuild.build({
      entryPoints: [`${LOADER}/${entry}`], bundle: true, write: false, format: "esm", platform: "browser", target: "es2022",
      ...(mangle ? { mangleProps: /^_[A-Za-z]/, mangleCache } : {}), minify: false, minifySyntax: true, legalComments: "none", logLevel: "error",
      define: { ...defines, ...extra }, tsconfigRaw: { compilerOptions: { useDefineForClassFields: false } },
      nodePaths: [deps.root], plugins: [tmPlugin, ...pinPlugins(pinned), ownPackagesPlugin(), ...plugins],
      // The product RegistryEpoch (src/product) opens a TextMate registry: TM's, never a second interpreter.
      alias: { "vscode-textmate": `${LOADER}/../textmate/src/core.ts` },
    });
    if (mangle) mangleCache = r.mangleCache;
    const plain: string = r.outputFiles[0].text;
    writeFileSync(`${scratch}/build/${pinned === asset ? "" : `${pinned.name}_`}${entry.replace(/[\\/]/g, "_")}.plain.mjs`, plain);
    const min = await terser.minify(plain, { module: true, toplevel: true, compress: { passes: 3 }, mangle: true, format: { comments: false } });
    return banner + min.code;
  }
  const accelFiles = [emit("accel", await bundle("src/worker/accelerator.ts", asset, {}), "js")];
  // Never property-mangled: Emscripten's Wasm import object uses keys like _embind_register_constant.
  const onigFile = emit("onig-fallback", await bundle("src/worker/oniguruma.ts", asset, {}, "", false), "js");
  // TM's full interpreter, lazy: its vendor imports read the entry's instances (build/tmVendor.ts).
  const vendorImports = scanVendorImports();
  const entryText = entryModuleText(vendorImports);
  const entryPlugins: unknown[] = entryModuleCurrent(entryText) ? [] : [entryOverridePlugin(entryText)];
  if (entryPlugins.length > 0) console.warn("luwu-highlight: src/worker/generated/tmVendor.ts is stale; the bundle uses a fresh one (run tools/regenerate.ts)");
  const tmFullFile = options.tmFull ? "" : emit("tm-full", await bundle("src/worker/tmFull.ts", asset, {}, "", true, [vendorFromEntryPlugin(vendorImports)]), "js");
  // ENG's warm-up text (about 2.8 KB) leaves the entry: it ships in the tm-full chunk, which sets globalThis.__hlWarmText.
  const lazyWarmText = {
    name: "lazy-warm-text",
    setup(b: any) {
      if (options.tmFull) return;
      b.onResolve({ filter: /\/warmText(\.ts)?$/ }, () => ({ path: "warm-text", namespace: "lw-lazy-warm" }));
      b.onLoad({ filter: /.*/, namespace: "lw-lazy-warm" }, () => ({ loader: "js", contents: "export function warmText() { return globalThis.__hlWarmText ?? null; }\n" }));
    },
  };
  const workerFile = async (a: AssetTarget, i: number, accelFile: string): Promise<string> =>
    // S2 F19: the compile hint survives only as a post-minify first line.
    emit("worker", await bundle("src/worker/main.ts", a, {
      __LUWU_HL_LOADER_IDENTITY__: JSON.stringify(data[i]!.identity.key), __LUWU_HL_ACCEL_FILE__: JSON.stringify(`./${accelFile}`), __LUWU_HL_ONIG_FILE__: JSON.stringify(`./${onigFile}`),
      __LUWU_HL_TMFULL_FILE__: JSON.stringify(tmFullFile ? `./${tmFullFile}` : ""),
      __LUWU_HL_ASSET_PATH__: JSON.stringify(data[i]!.url), __LUWU_HL_WASM_PATH__: JSON.stringify(`${publicPath}${wasmFile}`),
      // Only the first asset's worker serves the lazy targets, so the file is fetched and compiled once per page.
      __LUWU_HL_LAZY_PATH__: JSON.stringify(i === 0 && lazy !== null ? lazy.url : ""), __LUWU_HL_LAZY_SHA256__: JSON.stringify(i === 0 && lazy !== null ? lazy.sha256 : ""),
      // The lazy file is fetched and compiled as the start-up's asset is, so its fetch has the same deadline.
      __LUWU_HL_LAZY_DEADLINE_MS__: String(S4_DEADLINE_MS),
    }, features.compileHints ? "//# allFunctionsCalledOnLoad\n" : "", true, [lazyWarmText, ...entryPlugins]), "js");
  const workerFiles = [await workerFile(asset, 0, accelFiles[0]!)];
  for (const [i, a] of assets.entries()) {
    if (i === 0) continue;
    accelFiles.push(emit("accel", await bundle("src/worker/accelerator.ts", a, {}), "js"));
    workerFiles.push(await workerFile(a, i, accelFiles[i]!));
  }
  const workerUrl = `${publicPath}${workerFiles[0]}`;
  writeFileSync(`${scratch}/build/mangle-cache.json`, JSON.stringify(mangleCache, null, 1));
  const files: Partial<Record<BuildFile, string>> = { "asset-g": data[0]!.file, onig: wasmFile, accel: accelFiles[0]!, "onig-fallback": onigFile, worker: workerFiles[0]! };
  if (tmFullFile) files["tm-full"] = tmFullFile;
  if (lazy !== null) files.lazy = lazy.file;
  const assetBuilds: AssetBuild[] = assets.map((a, i) => ({
    name: a.name, targets: targetsOf(a), identity: data[i]!.identity, workerUrl: `${publicPath}${workerFiles[i]}`, assetUrl: data[i]!.url,
    files: { worker: workerFiles[i]!, "asset-g": data[i]!.file, accel: accelFiles[i]! },
  }));

  // 3. Inline head scripts: the page's, and the embed's without the paint cache. They start the first asset's worker.
  async function headScript(paintCache: boolean): Promise<HeadScript> {
    const head = await esbuild.build({
      entryPoints: [`${LOADER}/src/page/head.ts`], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022",
      minify: false, legalComments: "none", logLevel: "error", nodePaths: [deps.root], plugins: [ownPackagesPlugin()],
      define: {
        ...defines, __LUWU_HL_LOADER_WORKER_URL__: JSON.stringify(workerUrl), __LUWU_HL_LOADER_ASSET_URL__: JSON.stringify(assetUrl),
        ...(paintCache ? {} : { [defineName("persistedCache")]: "false" }),
      },
    });
    const script: string = (await terser.minify(head.outputFiles[0].text, { toplevel: true, compress: { passes: 3 }, mangle: true, format: { comments: false } })).code.trim();
    return { script, sha256: sha256(script, "base64") };
  }
  const head = await headScript(true);
  const headWithoutPaintCache = await headScript(false);

  // 4. Prerender: the core tier of the first asset and of each lazy asset, as the first worker runs it first.
  const eager = targetsOf(asset);
  const targets = [...eager, ...lazyTargets];
  const defaultTarget = options.defaultTarget ?? eager[0]!;
  if (!eager.includes(defaultTarget)) throw new Error(`HL_NO_TARGET: asset ${asset.name} has no grammar for ${defaultTarget}`);
  const prerender = prerenderWith(await prerenderTargets(asset, identity, lazy === null ? null : { assets: lazyAssets, identity: lazy.identity }, deps, scratch), eager[0]!);
  const defaultPrerender = options.defaultDocument === undefined ? null : prerender(options.defaultDocument, { target: defaultTarget });

  // 5. The page bundle's defines; an asset's S4 identity is what its supervisor sends in `initialize`, validated by its worker.
  const oniguruma = { assetId: `onig-wasm-${sha256(wasm).slice(0, 16)}`, decodedBytes: wasm.byteLength, sha256: sha256(wasm) };
  const pageAssets = assets.map((a, i) => ({
    name: a.name, identity: data[i]!.identity.key, targets: targetsOf(a), workerUrl: assetBuilds[i]!.workerUrl, assetUrl: data[i]!.url, pin: a.pin(),
    s4: { javascript: { assetId: `luwu-asset-g-${sha256(data[i]!.bytes).slice(0, 16)}`, decodedBytes: data[i]!.bytes.byteLength }, oniguruma },
  }));
  const pageDefines = {
    ...defines,
    __LUWU_HL_LOADER_ASSETS__: JSON.stringify(pageAssets), __LUWU_HL_LOADER_S4_DEADLINE_MS__: String(S4_DEADLINE_MS),
    __LUWU_HL_LOADER_TARGET__: JSON.stringify(defaultTarget),
    __LUWU_HL_LOADER_LAZY__: JSON.stringify(lazy === null ? null : { url: lazy.url, sha256: lazy.sha256, identity: lazy.identity.key, targets: lazy.targets }),
  };
  // The page bundle of another asset ships that asset's pin in place of the provider's default pin module.
  const alias: Record<string, string> = {};
  if (!asset.isDefault) {
    const pinFile = `${scratch}/assetGPin-${asset.name}.ts`;
    writeFileSync(pinFile, pinModule(asset));
    alias["./assetGPin"] = pinFile;
  }

  // 6. Header rules, checked against the Pages merge rules.
  const documents = options.documents ?? ["/", "/index.html"];
  const headers = headerRules(site, [head.sha256, headWithoutPaintCache.sha256], { documents, assets: options.assets ?? [], worker: `${publicPath}*` });
  const problems = checkHeaders(headers, [...documents, ...assetBuilds.flatMap(b => [b.workerUrl, b.assetUrl]), `${publicPath}${wasmFile}`, ...(lazy === null ? [] : [lazy.url]), "/favicon.ico", "/other/page"]);
  if (problems.length > 0) throw new Error(`HL_HEADERS:\n${problems.join("\n")}`);

  return {
    identity, targets, asset: asset.name, assetBuilds, lazy, files, workerUrl, assetUrl, head, headWithoutPaintCache,
    modulepreload: features.modulepreload ? workerUrl : null, stylesheet: STYLESHEET, defines: pageDefines, alias, headers,
    defaultPrerender, prerender, features, mangledProps: Object.keys(mangleCache).length,
  };
}
