// One command for the whole repository: typecheck, the generated files, each package's own check on every grammar
// target, the huge-document test and the end-to-end matrix on the assembled demo (3 variants, plus the run-time
// guess switch, in 3 browsers, on the default target). Steps that drive a browser run last and one at a time.
// Logs go to <scratch>/check/.
//   bun tools/check.ts [--only typecheck,generated,provider,textmate,engine,huge,editor,loader,e2e] [--targets luwu,luau]
// A step is not started when the scratch drive has less than LUWU_HL_MIN_FREE_GB free (default 0: no floor); it is then
// reported as NOT RUN, and the command fails, so a short disk never passes for a check that did not happen.
import { spawn } from "node:child_process";
import { mkdirSync, statfsSync, writeFileSync } from "node:fs";
import { NODE_MODULES, PACKAGES, REPO, SCRATCH } from "./shared/paths.ts";
import { DEFAULT_TARGET, TARGET_NAMES } from "./shared/targets.ts";

const OUT = `${SCRATCH}/check`;
mkdirSync(OUT, { recursive: true });
const bun = process.execPath;
const option = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]!.split(",") : null; };
// The default target runs last, so the builds a check leaves behind are the default's.
const targets = (option("targets") ?? [...TARGET_NAMES]).sort((a, b) => Number(a === DEFAULT_TARGET) - Number(b === DEFAULT_TARGET));
for (const t of targets) if (!TARGET_NAMES.includes(t)) throw new Error(`unknown target ${t}`);
const MIN_FREE_GB = Number(process.env.LUWU_HL_MIN_FREE_GB ?? 0);

/** name, working directory, command, and the target it runs on (null: none, or every target at once). */
type Step = [name: string, cwd: string, command: string[], target: string | null];
const tsc = (dir: string): Step => [`typecheck: ${dir}`, `${REPO}/${dir}`, ["node", `${NODE_MODULES}/typescript/bin/tsc`, "-p", "tsconfig.json", "--pretty", "false"], null];
const perTarget = (name: string, cwd: string, command: string[]): Step[] => targets.map((t) => [`${name} [${t}]`, cwd, command, t]);

const STEPS: Record<string, Step[]> = {
  typecheck: ["packages/provider", "packages/provider/build", "packages/textmate", "packages/engine", "packages/codemirror", "packages/loader", "tools"].map(tsc),
  generated: [
    ["provider: asset G of every target reproduces byte for byte, all keys native", `${PACKAGES}/provider`, [bun, "tools/buildAssetG.ts", "--check", "--require-native"], null],
    ["corpus: corpus manifests and recorded oracle hashes reproduce", REPO, [bun, "tools/recordCorpus.ts", "--check"], null],
    ["loader: the TM vendor entry module reproduces", `${PACKAGES}/loader`, [bun, "build/tmVendor.ts", "--check"], null],
    ["notices: every named license text present, copies equal to their dependency's", REPO, [bun, "tools/notices.ts"], null],
  ],
  provider: [
    ["provider: asset build controls", `${PACKAGES}/provider`, [bun, "tools/builderControls.ts"], null],
    ["provider: bounded families against Oniguruma, work bounds, broken copies", `${PACKAGES}/provider`, [bun, "tools/families.ts"], null],
    ["provider: the configuration grammars against their readers' rules", `${PACKAGES}/provider`, [bun, "tools/configRules.ts"], null],
    ["provider: VS Code's JSON grammars painted as the page paints them, alike", REPO, [bun, "tools/jsonPaint.ts"], null],
    ...perTarget("provider: exactness (Bun, Node, WebKit first call)", `${PACKAGES}/provider`, [bun, "tools/exactness.ts"]),
  ],
  textmate: perTarget("textmate: exactness gates", `${PACKAGES}/textmate`, ["bash", "tools/run-check.sh"]),
  engine: perTarget("engine: typecheck, exactness, protocol simulator, worker smoke", `${PACKAGES}/engine`, [bun, "test/check.ts"]),
  huge: perTarget("huge document (synthetic, and LUWU_HL_HUGE_FILE when set)", REPO, [bun, "tools/hugeDocument.ts"]),
  editor: perTarget("editor: simulator, sync protocol, demo scenarios", `${PACKAGES}/codemirror`, [bun, "test/check.ts"]),
  loader: perTarget("loader: typecheck, builds, checks in 3 browsers, sizes", `${PACKAGES}/loader`, [bun, "tools/verify.ts"]),
  e2e: [[`e2e: assembled demo, 3 variants and guess=0, 3 browsers [${DEFAULT_TARGET}]`, `${PACKAGES}/loader`, [bun, "tools/e2e.ts"], DEFAULT_TARGET]],
};
const groups = option("only") ?? Object.keys(STEPS);
const freeGb = () => { const s = statfsSync(OUT); return (s.bavail * s.bsize) / 2 ** 30; };

const summary: { step: string; status: number | null; seconds: number; note?: string }[] = [];
for (const g of groups) {
  if (!STEPS[g]) throw new Error(`unknown group ${g}`);
  for (const [name, cwd, [cmd, ...args], target] of STEPS[g]!) {
    const free = freeGb();
    if (free < MIN_FREE_GB) {
      summary.push({ step: name, status: null, seconds: 0, note: `not run: ${free.toFixed(2)} GB free, below ${MIN_FREE_GB} GB` });
      console.log(`NOT RUN ${name} (${free.toFixed(2)} GB free)`);
      continue;
    }
    const t0 = Date.now();
    const env = target === null ? process.env : { ...process.env, LUWU_HL_TARGET: target };
    const status = await new Promise<number | null>((resolve) => {
      const child = spawn(cmd!, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { out += d; });
      child.on("close", (code) => { writeFileSync(`${OUT}/${name.replace(/[^a-z0-9]+/gi, "-").slice(0, 80)}.log`, out); resolve(code); });
    });
    summary.push({ step: name, status, seconds: Math.round((Date.now() - t0) / 1000) });
    console.log(`${status === 0 ? "PASS" : "FAIL"} ${name} (${summary.at(-1)!.seconds} s)`);
  }
}
writeFileSync(`${OUT}/summary.json`, JSON.stringify({ at: new Date().toISOString(), groups, targets, summary }, null, 1));
const ok = summary.every((s) => s.status === 0);
const skipped = summary.filter((s) => s.note !== undefined).length;
console.log(ok ? "CHECK PASS" : skipped > 0 ? `CHECK INCOMPLETE: ${skipped} step(s) not run` : "CHECK FAIL");
process.exit(ok ? 0 : 1);
