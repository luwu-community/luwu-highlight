// Controls for the asset G build, on small made-up grammars written to the scratch folder: what the build must
// refuse, what it must mark for the Oniguruma fallback, and that its Oniguruma differential catches a wrong plan.
//   bun tools/builderControls.ts
// Prints one JSON summary; exit 1 when any control behaves differently.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

import { isEngineInitFailure, type AssetG, type RuntimePlan } from "../src/artifact.ts";
import { recognizeVariant } from "../src/bounded/familySources.ts";
import { createSealedJsProviderFactory, loadAssetGrammars } from "../src/index.ts";
import { buildAssetG, type BuildResult } from "./assetG/build.ts";
import { differential, makeSubjects } from "./assetG/gates.ts";
import { BuildError, loadInputs } from "./assetG/inputs.ts";
import { onigLib } from "./assetG/textmate.ts";
import { SCRATCH } from "../../../tools/shared/paths.ts";

const DIR = `${SCRATCH}/provider/builder-controls`;
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });

type Grammar = Record<string, unknown> & { scopeName: string };
const grammar = (scopeName: string, patterns: unknown[], extra: Record<string, unknown> = {}): Grammar => ({ scopeName, patterns, ...extra });
/**
 * Builds a one-target config over the grammars (the first is the main one); `listed` overrides which scopes the config
 * names, and `roots` gives the root field of the scopes it names.
 */
async function build(name: string, grammars: Grammar[], listed: Grammar[] = grammars, roots: Readonly<Record<string, unknown>> = {}): Promise<BuildResult | BuildError> {
  for (const g of grammars) writeFileSync(`${DIR}/${name}.${g.scopeName}.json`, JSON.stringify(g, null, 1));
  writeFileSync(`${DIR}/${name}.config.json`, JSON.stringify({
    default: "t", pin: `${name}.pin.ts`,
    targets: { t: {
      grammars: listed.map((g) => ({ path: `${name}.${g.scopeName}.json`, scopeName: g.scopeName, ...(g.scopeName in roots ? { root: roots[g.scopeName] } : {}) })),
      identity: { schema: "control", schemaVersion: 1, lexicalPolicyId: "luwu-ascii-lexical-v1" },
      subjects: { seed: 7, random: 300 },
      out: { asset: `${name}.asset.json`, manifest: `${name}.manifest.json` },
    } },
  }));
  try {
    return await buildAssetG(loadInputs(`${DIR}/${name}.config.json`, "t"));
  } catch (error) {
    if (error instanceof BuildError) return error;
    throw error;
  }
}

const results: Record<string, { ok: boolean; detail: unknown }> = {};
const expect = (name: string, ok: boolean, detail: unknown) => { results[name] = { ok, detail }; };
const refused = (r: BuildResult | BuildError) => (r instanceof BuildError ? r.message.slice(0, 160) : "built");
const marks = (r: BuildResult | BuildError) => (r instanceof BuildError ? `refused: ${r.message}` : r.fallback.map((f) => `${f.key}: ${f.reason.slice(0, 80)}`));
const assetOf = (r: BuildResult): AssetG => JSON.parse(new TextDecoder().decode(r.asset));

const ident = { match: "\\b[a-z]+\\b", name: "variable.t" };

// 1. A plain grammar builds with no mark, the same bytes twice, and no variant table.
const plain = await build("plain", [grammar("source.t", [ident, { begin: "\"", end: "\"", name: "string.t" }])]);
const again = await build("plain", [grammar("source.t", [ident, { begin: "\"", end: "\"", name: "string.t" }])]);
expect("a plain grammar builds natively and reproduces", !(plain instanceof BuildError) && !(again instanceof BuildError) &&
  plain.fallback.length === 0 && Buffer.compare(Buffer.from(plain.asset), Buffer.from(again.asset)) === 0 && plain.manifest === again.manifest &&
  !("v" in assetOf(plain)) && !("x" in assetOf(plain)), marks(plain));

// 2. A source a family owns becomes a bounded entry with its spec in the asset.
const boundedSource = "[a-zA-Z_][a-zA-Z0-9_]*(?=\\s*:)";
const bounded = await build("bounded", [grammar("source.t", [{ match: boundedSource, name: "variable.t" }, ident])]);
const boundedEntry = bounded instanceof BuildError ? null : assetOf(bounded).p[0];
expect("a family's source is bound, with its spec in the asset", !(bounded instanceof BuildError) && bounded.fallback.length === 0 &&
  JSON.stringify(assetOf(bounded).v) === JSON.stringify([recognizeVariant(boundedSource)]) &&
  Array.isArray(boundedEntry) && typeof boundedEntry[0] === "string" && boundedEntry[1] === 0, { entry: boundedEntry, marks: marks(bounded) });

// 3. An included grammar travels in the asset.
const outer = grammar("source.t", [{ include: "source.u" }, ident]);
const inner = grammar("source.u", [{ match: "\\d+", name: "constant.numeric.u" }]);
const included = await build("included", [outer, inner]);
expect("an included grammar travels in the asset", !(included instanceof BuildError) && included.fallback.length === 0 && assetOf(included).x?.length === 1, marks(included));

// 3b. A root nothing includes travels too, and its own patterns are plans: the build scans from every root.
const second = grammar("source.u", [{ match: "[0-9]+", name: "constant.numeric.u" }]);
const rooted = await build("rooted", [grammar("source.t", [ident]), second], undefined, { "source.u": true });
const rootedManifest = rooted instanceof BuildError ? null : JSON.parse(rooted.manifest);
expect("a root travels in the asset, its patterns are plans and the manifest names it", !(rooted instanceof BuildError) && rooted.fallback.length === 0 &&
  assetOf(rooted).x?.length === 1 && rootedManifest.plans.unreachable === 0 && rootedManifest.plans.native === rootedManifest.plans.keys &&
  rootedManifest.grammars[0].root === undefined && rootedManifest.grammars[1].root === true, rooted instanceof BuildError ? refused(rooted) : rootedManifest.plans);

// 4. Patterns with no exact JavaScript form are marked, never dropped.
const possessive = await build("possessive", [grammar("source.t", [{ match: "a++b", name: "keyword.t" }, ident])]);
expect("a possessive quantifier is marked for the fallback", !(possessive instanceof BuildError) && possessive.fallback.length === 1 && possessive.fallback[0]!.key === "a++b", marks(possessive));
const backref = await build("backref", [grammar("source.t", [{ begin: "(['\"])", end: "\\1", name: "string.t" }])]);
expect("an end that refers back to its begin outside the long-bracket family is marked", !(backref instanceof BuildError) && backref.fallback.length === 1 && backref.fallback[0]!.key === "\\1", marks(backref));

// 5. A marked asset makes the provider decline at init, and its grammars stay readable.
if (!(possessive instanceof BuildError)) {
  let failure: unknown = null;
  try { await createSealedJsProviderFactory(possessive.pin).create({ artifactBytes: possessive.asset }); } catch (error) { failure = error; }
  const grammars = await loadAssetGrammars(possessive.asset, possessive.pin);
  expect("a marked asset: create() rejects as engine-init, loadAssetGrammars still reads it",
    failure instanceof Error && failure.message === "S3_ARTIFACT_FALLBACK" && isEngineInitFailure(failure) && grammars.length === 1, String(failure));
}

// 6. Sets the build must refuse.
const noEnd = await build("no-end", [grammar("source.t", [{ begin: "\\(", name: "meta.t" }])]);
expect("a begin without an end is refused", noEnd instanceof BuildError && noEnd.message.includes("does not derive"), refused(noEnd));
const unreached = await build("unreached", [grammar("source.t", [ident]), inner]);
expect("a listed grammar nothing includes is refused", unreached instanceof BuildError && unreached.message.includes("never included"), refused(unreached));
const rootNoEnd = await build("root-no-end", [grammar("source.t", [ident]), grammar("source.u", [{ begin: "\\(", name: "meta.u" }])], undefined, { "source.u": true });
expect("a root's begin without an end is refused", rootNoEnd instanceof BuildError && rootNoEnd.message.includes("does not derive"), refused(rootNoEnd));
const rootFalse = await build("root-false", [grammar("source.t", [ident]), second], undefined, { "source.u": false });
expect("a root field other than true is refused", rootFalse instanceof BuildError && rootFalse.message.includes("root is true or absent"), refused(rootFalse));
const rootMain = await build("root-main", [grammar("source.t", [ident]), second], undefined, { "source.t": true, "source.u": true });
expect("a root field on the main grammar is refused", rootMain instanceof BuildError && rootMain.message.includes("main grammar is a root already"), refused(rootMain));
const unlisted = await build("unlisted", [outer, inner], [outer]);
expect("an include of an unlisted scope is refused", unlisted instanceof BuildError && unlisted.message.includes("does not list"), refused(unlisted));
const injections = await build("injections", [grammar("source.t", [ident], { injections: { "L:source.t": { patterns: [ident] } } })]);
expect("a grammar with injections is refused", injections instanceof BuildError && injections.message.includes("injections"), refused(injections));

// 7. The differential has teeth: a wrong translation and a variant bound to the wrong source both fail it.
{
  const lib = await onigLib();
  const subjects = makeSubjects(["a", boundedSource], [], 7, 300).scannable;
  const plan = (scannerSource: string, pattern: string, source: string | null): RuntimePlan => ({
    index: 0, scannerSource, pattern, flags: "dgv", expression: new RegExp(pattern, "dgv"),
    variant: source === null ? -1 : 0, variantSpec: source === null ? null : recognizeVariant(source),
  });
  const run = (p: RuntimePlan) => differential([{ keyIndex: 0, plan: p, resolved: [] }], subjects, lib).failures.length;
  const right = run(plan("x", "x", null)) + run(plan(boundedSource, boundedSource, boundedSource));
  const wrongTranslation = run(plan("x", "x|_", null));
  const wrongVariant = run(plan("(?=\\s*[=;])", "(?=\\s*[=;])", "(?=\\s*[=,])"));
  expect("the differential passes right plans and catches a wrong translation and a wrong variant", right === 0 && wrongTranslation === 1 && wrongVariant === 1, { right, wrongTranslation, wrongVariant });
}

rmSync(DIR, { recursive: true, force: true });
const ok = Object.values(results).every((r) => r.ok);
console.log(JSON.stringify({ mode: "builder-controls", ok, controls: Object.keys(results).length, results }));
process.exit(ok ? 0 : 1);
