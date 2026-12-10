// The one-command check before hand-off:
//   bun tools/verify.ts
// 1. strict typecheck and the page function's unit checks; 2. build with COOP/COEP and check isolation; 3. production
// build (prerender checked against the oracle, `_headers` checked against the
// Pages merge rules); 4. exactness in Chromium, Firefox and the WebKit port;
// 5. download table (Node zlib). Ends on the production build.
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { LOADER, NODE_MODULES, SCRATCH } from "./paths";

const bun = process.execPath;
const env = { ...process.env, TEMP: SCRATCH, TMP: SCRATCH };
const steps: [string, string, string[]][] = [
  ["typecheck (strict)", "node", [`${NODE_MODULES}/typescript/bin/tsc`, "-p", "tsconfig.json", "--pretty", "false"]],
  ["units: the page function in a simulated DOM", bun, ["test/page.ts"]],
  ["units: the lazy file and its build", bun, ["test/lazy.ts"]],
  ["units: the worker entry's lazy targets", bun, ["test/worker.ts"]],
  ["units: the worker entry's lazy targets on the Oniguruma provider", bun, ["test/worker.ts", "--oniguruma"]],
  ["units: the split topology's page grammar for lazy targets", bun, ["test/pageGrammar.ts"]],
  ["units: the lazy handshake between the page function and the worker entry", bun, ["test/handshake.ts"]],
  ["units: the static command's line protocol", bun, ["test/highlightStatic.ts"]],
  ["build (production defaults, isolated)", bun, ["tools/build.ts"]],
  ["check: cross-origin isolation option", bun, ["tools/check.ts", "--isolation"]],
  ["build --no-isolate", bun, ["tools/build.ts", "--no-isolate"]],
  ["check: exactness, three browsers", bun, ["tools/check.ts"]],
  ["build (production defaults)", bun, ["tools/build.ts"]],
  ["download table", "node", ["tools/sizes.ts"]],
];
const summary: { step: string; status: number | null; seconds: number; attempts: number }[] = [];
mkdirSync(`${SCRATCH}/results`, { recursive: true });
for (const [step, command, args] of steps) {
  const started = Date.now();
  // A build is deterministic, so one retry only absorbs a crashed process (seen once: a Bun stream error). Retries are recorded.
  let attempts = 0;
  let r: SpawnSyncReturns<string>;
  do {
    attempts++;
    r = spawnSync(command, args, { cwd: LOADER, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60_000 });
    writeFileSync(`${SCRATCH}/verify-${summary.length}-${attempts}.log`, `${r.stdout ?? ""}${r.stderr ?? ""}`);
  } while (r.status !== 0 && step.startsWith("build") && attempts < 2);
  const tail = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").slice(-6).join("\n");
  summary.push({ step, status: r.status, seconds: Math.round((Date.now() - started) / 1000), attempts });
  console.log(`${r.status === 0 ? "ok  " : "FAIL"} ${step}${attempts > 1 ? ` (attempt ${attempts})` : ""}\n${tail}\n`);
  if (r.status !== 0 && step.startsWith("build")) break;
}
writeFileSync(`${SCRATCH}/results/verify.json`, JSON.stringify({ at: new Date().toISOString(), summary }, null, 1));
process.exit(summary.every(s => s.status === 0) && summary.length === steps.length ? 0 : 1);
