// Negative controls for the exactness check: each mutant breaks one technique
// in a scratch copy of this package; the check must fail on every one.
//   bun tools/negativeControls.ts
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { REPO } from "../../../tools/shared/paths.ts";

const ROOT = resolve(import.meta.dir, "..").replaceAll("\\", "/");
// Mutant copies live inside the repository so their package imports resolve through its node_modules.
const SCRATCH = `${REPO}/.scratch/negative-controls`;
const QUICK = "--only=asset,corpus-conformance,replay-conformance,replay-full,mutation,lazy-table";

interface Mutant { readonly name: string; readonly file: string; readonly from: string; readonly to: string }
const MUTANTS: readonly Mutant[] = [
  { name: "p1-every-one-group-whole", file: "src/combined.ts",
    from: "SKIP_CAPTURE_RERUN && m.alternative.groups === 1 && wholeOf(caches, m.alternative.expression.source) ? 1 : 0",
    to: "SKIP_CAPTURE_RERUN && m.alternative.groups === 1 ? 1 : 0" },
  { name: "dispatch-drops-e", file: "src/firstChar.ts",
    from: "    s[NULLABLE] = 0;\n    return s;", to: "    s[NULLABLE] = 0;\n    s[101] = 0;\n    return s;" },
  { name: "p6-literal-first-unit-only", file: "src/combined.ts",
    from: "if (!input.startsWith(literal!, position)) return -1;", to: "if (!input.startsWith(literal!.slice(0, 1), position)) return -1;" },
  { name: "lazy-table-no-lf-run", file: "src/bounded/complexTypeBoundaryIndex.ts",
    from: "whitespaceHasLf = this.#runLastLf >= position;", to: "whitespaceHasLf = false;" },
  { name: "lazy-table-overfill", file: "src/bounded/complexTypeBoundaryIndex.ts",
    from: "for (let index = start; index < position; index += 1) successor[index] = stored;",
    to: "for (let index = start; index <= position + 1 && index < successor.length; index += 1) successor[index] = stored;" },
  { name: "unfrozen-no-copy", file: "src/scanner.ts",
    from: "    fresh[k] = { start: snapshot[o]!, end: snapshot[o + 1]!, length: snapshot[o + 2]! };\n  }\n  return fresh;",
    to: "    fresh[k] = { start: snapshot[o]!, end: snapshot[o + 1]!, length: snapshot[o + 2]! };\n  }\n  return captures;" },
  { name: "no-key-binding", file: "src/artifact.ts",
    from: "if (keyListHash(keys) !== asset.k || keys.length !== asset.p.length) fail(\"S3_ARTIFACT_KEYS\");",
    to: "void keyListHash;" },
];

const rows: unknown[] = [];
let allCaught = true;
for (const mutant of MUTANTS) {
  const mirror = `${SCRATCH}/${mutant.name}`;
  const dir = `${mirror}/packages/provider`;
  rmSync(mirror, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(`${REPO}/tools/shared`, `${mirror}/tools/shared`, { recursive: true });
  cpSync(`${REPO}/packages/textmate/src/supply.ts`, `${mirror}/packages/textmate/src/supply.ts`);
  for (const part of ["src", "tools", "generated", "reference", "package.json", "tsconfig.json"]) cpSync(`${ROOT}/${part}`, `${dir}/${part}`, { recursive: true });
  const path = `${dir}/${mutant.file}`;
  const text = readFileSync(path, "utf8");
  if (text.split(mutant.from).length !== 2) throw new Error(`mutant ${mutant.name}: anchor not found exactly once`);
  writeFileSync(path, text.replace(mutant.from, mutant.to));
  const child = spawnSync(process.execPath, [`${dir}/tools/exactness.ts`, "--no-webkit", "--no-node", QUICK], { encoding: "utf8", maxBuffer: 64 << 20, env: { ...process.env, LUWU_HL_REPO: REPO } });
  let summary: any = null;
  try { summary = JSON.parse(child.stdout.trim().split("\n").pop() ?? ""); } catch { /* stays null */ }
  const caught = child.status !== 0;
  if (!caught) allCaught = false;
  rows.push({ mutant: mutant.name, caught, exit: child.status, failedChecks: summary?.failures ?? null });
  console.error(`${mutant.name}: ${caught ? "caught" : "NOT CAUGHT"} ${JSON.stringify(summary?.failures ?? null)}`);
  rmSync(mirror, { recursive: true, force: true });
}
console.log(JSON.stringify({ mode: "negative-controls", rows, allCaught }));
process.exit(allCaught ? 0 : 1);
