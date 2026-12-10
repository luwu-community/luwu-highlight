// Builds the assembled demo site: the build function (build/index.ts) writes the worker chunk and its assets, the
// prerender is checked against the Oniguruma oracle, then Astro builds the page from a scratch copy of apps/demo.
// Nothing is written inside the repository: the site goes to --out, everything else to scratch.
//   bun tools/build.ts [--out dir] [--deps node_modules] [--no-isolate] [--no-provisional] [--define name=value ...] [--no-astro] [--tm-full]
//     [--extra-assets name,name]
// --out: the site (default <scratch>/loader/dist, where serve, check and sizes look). --deps: the dependency root,
// the node_modules holding esbuild, terser, vscode-oniguruma, Astro and CodeMirror (default LUWU_HL_NODE_MODULES,
// else the repository's). LUWU_HL_TARGET names the grammar target (default: the provider's default target).
// --define takes a loader feature (persistedCache=false) or another package's switch, prefixed with the package:
// provider.dispatch=false, textmate.incremental=false, engine.statesOnly=false, editor.syncCall=false.
// --no-provisional compiles guessed colours out (engine provisional, editor provisionalPaint and mapStale); the
// shipped build keeps them and the page can turn them off at run time (the page function's guess option, ?guess=0).
// --extra-assets: more asset G targets the page carries after the target's own, each started on its first view.
// --no-astro stops after the generated inputs (the worker files land in <scratch>/loader/site/public/_astro/lexical).
import { cpSync, existsSync, lstatSync, mkdirSync, realpathSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const value = (name: string): string | undefined => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value`);
  return v;
};
const slash = (p: string) => p.replaceAll("\\", "/");
// Before the shared paths are read: they take the dependency root from the environment.
const depsFlag = value("--deps");
if (depsFlag !== undefined) process.env["LUWU_HL_NODE_MODULES"] = slash(resolve(depsFlag));

const { ASTRO_CLI, DIST, GENERATED, LOADER, NODE_MODULES, PUBLIC_LEXICAL, SCRATCH, SITE, WORK } = await import("./paths");
const { buildHighlighter, dependencies } = await import("../build/index");
const { ownPackagesAliases } = await import("../build/resolve");
const { featureDefaults } = await import("../src/features");
const { renderHeaders } = await import("../src/headers");
const { ROLE_COLORS, roleCss } = await import("../src/theme");
const { DEFAULT_CODE, loadOracle, sameSpans } = await import("./oracle");
const { TARGET } = await import("../../../tools/shared/targets.ts");
type FeatureName = keyof typeof featureDefaults;

const features: Partial<Record<FeatureName, boolean | number>> = {};
const packageSwitches: Record<string, boolean | number> = {};
for (let i = 0; i < args.length; i++) if (args[i] === "--define") {
  const [key, raw] = args[++i]!.split("=") as [string, string];
  if (raw !== "true" && raw !== "false" && !Number.isFinite(Number(raw))) throw new Error(`bad value for ${key}: ${raw}`);
  const parsed = raw === "true" ? true : raw === "false" ? false : Number(raw);
  if (key.includes(".")) packageSwitches[key] = parsed;
  else if (key in featureDefaults) features[key as FeatureName] = parsed;
  else throw new Error(`unknown feature ${key}`);
}
const crossOriginIsolation = !args.includes("--no-isolate");
const provisional = !args.includes("--no-provisional");
const tmFull = args.includes("--tm-full");
const extraAssets = value("--extra-assets")?.split(",") ?? [];
const outDir = slash(resolve(value("--out") ?? DIST));
const deps = dependencies(NODE_MODULES);

// 1. A scratch copy of the Astro page, its node_modules a junction to the dependency root.
const removeLink = (path: string) => {
  try { if (!lstatSync(path).isSymbolicLink()) return; } catch { return; }
  try { unlinkSync(path); } catch { rmdirSync(path); }
};
removeLink(`${WORK}/node_modules`);
rmSync(WORK, { recursive: true, force: true });
const skip = new Set(["node_modules", "dist", ".astro", "generated", "_astro", "_headers"]);
cpSync(SITE, WORK, { recursive: true, filter: (src) => !skip.has(slash(src).split("/").pop()!) });
symlinkSync(deps.root, `${WORK}/node_modules`, "junction");
mkdirSync(GENERATED, { recursive: true });

// 2. The highlighter's files and what the page embeds.
const build = await buildHighlighter({
  outDir: PUBLIC_LEXICAL, publicPath: "/_astro/lexical/", defaultDocument: DEFAULT_CODE, asset: TARGET.name,
  dependencyRoot: deps.root, scratchDir: `${SCRATCH}/build`, features, packageSwitches, provisional, crossOriginIsolation, tmFull,
  documents: ["/", "/index.html"], assets: ["/_astro/*"], clean: true, extraAssets,
});
const prerender = build.defaultPrerender!;

// 3. The prerender, checked: the core tier must equal the Oniguruma oracle span for span.
const oracle = (await loadOracle()).tokenize(DEFAULT_CODE);
const { seedLines } = await import("../src/seed");
const shipped = seedLines(prerender.seed);
const prerenderExact = oracle.spans.length === shipped.length && oracle.spans.every((s, i) => sameSpans(s, shipped[i]!));
if (!prerenderExact) throw new Error("HL_PRERENDER_NOT_EXACT");

// 4. The page supervisor alone (it ships inside the page bundle), minified the same way, for the download table.
{
  const esbuild: any = await import(`file:///${deps.esbuild}`);
  const terser: any = await import(`file:///${deps.terser}`);
  const r = await esbuild.build({ entryPoints: [`${LOADER}/src/product/worker/supervisor.ts`], bundle: true, write: false, format: "esm", platform: "browser", target: "es2022", minify: false, legalComments: "none", logLevel: "error" });
  const min = await terser.minify(r.outputFiles[0].text, { module: true, toplevel: true, compress: { passes: 3 }, mangle: true, format: { comments: false } });
  writeFileSync(`${GENERATED}/supervisor.min.js`, min.code);
}

// 5. Generated inputs for the Astro page. #editor raises the demo palette above ED's default one.
const pageCss = `html,body{margin:0;background:#1e1e1e}#editor{height:100vh}#editor .cm-editor{height:100%}#editor .cm-scroller,#lw-static{font:14px/20px ui-monospace,Consolas,monospace}`
  + `#lw-static{padding:4px 6px}[data-lw-noprerender] #lw-static span{color:inherit}#editor .cm-content{color:${ROLE_COLORS[0]}}` + build.stylesheet + roleCss("#editor");
writeFileSync(`${GENERATED}/manifest.json`, JSON.stringify({
  identity: build.identity.key, workerUrl: build.workerUrl, modulepreload: build.modulepreload !== null, headScript: build.head.script, css: pageCss,
  staticHtml: prerender.html, seedJson: JSON.stringify(prerender.seed),
}, null, 1));
const astroOut = args.includes("--no-astro") ? `${WORK}/dist` : outDir;
writeFileSync(`${GENERATED}/vite.json`, JSON.stringify({
  define: build.defines,
  // Regex sources: the target's pin first, then the highlighter's packages from this tree.
  alias: [...Object.entries(build.alias).map(([find, replacement]) => ({ find: `^${find.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`, replacement })), ...ownPackagesAliases()],
  outDir: astroOut, cacheDir: `${WORK}/.astro-cache`, viteCacheDir: `${WORK}/.vite`,
}, null, 1));
mkdirSync(`${WORK}/public`, { recursive: true });
writeFileSync(`${WORK}/public/_headers`, renderHeaders(build.headers));

// 6. Astro build, from the native-case directory (Astro 7.2.9 drops CSS otherwise).
if (!args.includes("--no-astro")) {
  rmSync(outDir, { recursive: true, force: true });
  const r = spawnSync("node", [ASTRO_CLI, "build"], { cwd: realpathSync.native(WORK), encoding: "utf8", env: { ...process.env, ASTRO_TELEMETRY_DISABLED: "1" } });
  if (r.status !== 0) throw new Error(`HL_ASTRO_BUILD ${r.status}\n${r.stdout}${r.stderr}`);
  if (!existsSync(`${outDir}/_headers`)) throw new Error("HL_ASTRO_BUILD: the site has no _headers");
}

const report = {
  builtAt: new Date().toISOString(), target: TARGET.name, identity: build.identity.key, features: build.features, crossOriginIsolation, provisional, packageSwitches,
  outDir: args.includes("--no-astro") ? null : outDir, dependencyRoot: deps.root, tm: tmFull ? "index (full) in the entry" : "core in the entry, full lazy", prerenderExact,
  headHash: build.head.sha256, headHashWithoutPaintCache: build.headWithoutPaintCache.sha256, roleColors: ROLE_COLORS.length, files: build.files, workerUrl: build.workerUrl,
  grammars: build.identity.grammars, mangledProps: build.mangledProps,
};
writeFileSync(`${GENERATED}/build-report.json`, JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
