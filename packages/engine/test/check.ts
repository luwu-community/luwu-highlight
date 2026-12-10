// The ENG exactness check, one command, on the target LUWU_HL_TARGET names:
//   bun test/check.ts [--grammar tm|shim] [--quick]
// Runs the strict typecheck, the engine exactness harness (token hashes,
// whole-document parity, per-keystroke edit replay in 12 feature
// configurations, long lines, warm text), RA2's protocol simulator extended,
// a real-Worker smoke run, and the unit checks (test/units.ts). --quick: conformance only, core configurations.
// Reports land in <scratch>/engine/.
import { mkdirSync, writeFileSync } from "node:fs";
import { NODE_MODULES, SCRATCH } from "../../../tools/shared/paths.ts";
import { TARGET } from "../../../tools/shared/targets.ts";

const argv = process.argv.slice(2);
const arg = (name: string, def: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1]! : def; };
const grammar = arg("grammar", "tm");
const quick = argv.includes("--quick");
const here = new URL(".", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const root = `${here}..`;
const results = `${SCRATCH}/engine`;
mkdirSync(results, { recursive: true });
const bun = process.execPath;
const tsc = `${NODE_MODULES}/typescript/bin/tsc`;
const tag = `${TARGET.name}-${grammar}${quick ? "-quick" : ""}`;

const steps: [string, string[]][] = [
  ["typecheck", ["node", tsc, "-p", `${root}/tsconfig.json`]],
  ["exactness", [bun, `${here}exactness.ts`, "--grammar", grammar, "--corpora", quick ? "conformance" : "conformance,full", "--configs", quick ? "core" : "all", "--out", `${results}/exactness-${tag}.json`]],
  ["protocol simulator", [bun, `${here}simProtocol.ts`, "--grammar", grammar, "--out", `${results}/sim-protocol-${tag}.json`]],
  ["worker smoke", [bun, `${here}workerSmoke.ts`]],
  ["units: document order, guess on edit and viewport", [bun, `${here}units.ts`]],
];
const summary: any[] = [];
let ok = true;
for (const [name, cmd] of steps) {
  const t0 = performance.now();
  const p = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe", env: process.env });
  const out = new TextDecoder().decode(p.stdout) + new TextDecoder().decode(p.stderr);
  const last = out.trim().split("\n").slice(-1)[0] ?? "";
  summary.push({ step: name, exit: p.exitCode, seconds: Math.round((performance.now() - t0) / 1000), last });
  console.log(`${p.exitCode === 0 ? "PASS" : "FAIL"} ${name} (${Math.round((performance.now() - t0) / 1000)} s) ${last}`);
  if (p.exitCode !== 0) { ok = false; console.log(out.slice(-4000)); }
}
writeFileSync(`${results}/check-${tag}.json`, JSON.stringify({ at: new Date().toISOString(), target: TARGET.name, grammar, quick, ok, summary }, null, 1));
console.log(ok ? "ENGINE CHECK OK" : "ENGINE CHECK FAILED");
process.exit(ok ? 0 : 1);
