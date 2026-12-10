// UNSCORED sanity timing: this provider against the landed one, same process, interleaved.
//   bun tools/sanityTiming.ts
// Provider-only replay of both traces (first pass checked against the oracle
// results) and whole conformance tokenization through release vscode-textmate,
// in Bun and in Node (bundle). One hold of the bench lock covers both runtimes.
// Not a scoreboard cell: shared machine, no load gate.
import { closeSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { cpus } from "node:os";

import * as rel from "vscode-textmate/release/main.js";
import { createSealedJsProviderFactory as landedFactory } from "@luwu/highlight-provider/landed/provider.ts";
import { toTextMateOnigLib as landedAdapter } from "@luwu/highlight-provider/textmate-adapter";

import { FEATURES } from "../src/features.ts";
import { createSealedJsProviderFactory, providerGrammars } from "../src/index.ts";
import { toTextMateOnigLib } from "../src/textMateAdapter.ts";
import { replay } from "./bench/pure.ts";
import { corpus, loadTrace, t5Shapes } from "./exactnessParts.ts";
import { supplyGrammars } from "../../textmate/src/supply.ts";
import { releaseGrammars } from "../../../tools/shared/oracle.ts";
import { SCRATCH, SEALED_PLAN } from "../../../tools/shared/paths.ts";
import { TARGET } from "../../../tools/shared/targets.ts";
import { acquireLock } from "../../../tools/shared/lock.ts";
import { ensureTrace } from "./bench/trace.ts";

const SEALED = SEALED_PLAN;
const isBun = typeof (globalThis as any).Bun !== "undefined";
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;
const gc = () => ((globalThis as any).Bun?.gc ?? (globalThis as any).gc)?.(true);

async function child() {
  // The reference provider serves only the grammar its sealed plan was made for.
  if (!TARGET.reproducesSealedPlan()) throw new Error(`sanityTiming compares with the reference provider: the ${TARGET.name} target's asset G does not reproduce its sealed plan`);
  const landed = await landedFactory().create({ artifactBytes: new Uint8Array(readFileSync(SEALED)) });
  const ours = await createSealedJsProviderFactory(TARGET.pin()).create({ artifactBytes: TARGET.assetBytes() });
  const engine = (p: any) => ({ createScanner: (s: string[]) => p.createOnigScanner(s), createString: (s: string) => p.createOnigString(s) });
  const out: Record<string, unknown> = { runtime: isBun ? `bun ${(globalThis as any).Bun.version}` : `node ${process.versions.node}`, features: FEATURES };
  for (const name of ["conformance", "full"]) {
    const trace = loadTrace(name);
    // The first (checked) pass is each provider's cold pass: plans, combines and dispatch build inside it.
    const coldLanded = replay(trace, engine(landed), true), coldHl = replay(trace, engine(ours), true);
    const checks = { landed: coldLanded.mismatches, ours: coldHl.mismatches, landedColdMs: +coldLanded.ms.toFixed(1), hlColdMs: +coldHl.ms.toFixed(1) };
    const ratios: number[] = [], landedMs: number[] = [], hlMs: number[] = [];
    for (let round = 0; round < (name === "full" ? 5 : 11); round++) {
      const pair: Record<string, number> = {};
      for (const which of round % 2 === 0 ? ["landed", "ours"] : ["ours", "landed"]) { gc(); pair[which] = replay(trace, engine(which === "landed" ? landed : ours), false).ms; }
      landedMs.push(pair.landed!); hlMs.push(pair.ours!); ratios.push(pair.ours! / pair.landed!);
    }
    out[`replay-${name}`] = { checkedMismatches: checks, landedMedianMs: +med(landedMs).toFixed(1), hlMedianMs: +med(hlMs).toFixed(1), ratioMedian: +med(ratios).toFixed(3), ratioMin: +Math.min(...ratios).toFixed(3), ratioMax: +Math.max(...ratios).toFixed(3), roundsHlFaster: ratios.filter((r) => r < 1).length, rounds: ratios.length };
  }
  const grammarOf = async (lib: any, raws: readonly unknown[]) => new rel.Registry({ onigLib: Promise.resolve(lib), loadGrammar: supplyGrammars(raws) }).loadGrammar(TARGET.scope);
  const gl = await grammarOf(landedAdapter(landed), releaseGrammars()), gp = await grammarOf(toTextMateOnigLib(ours), providerGrammars(ours));
  const docs = corpus("conformance");
  const tokenize = (g: any) => { const t = performance.now(); for (const d of docs) { let st = rel.INITIAL; for (const l of d) st = g.tokenizeLine(l, st, 0).ruleStack; } return performance.now() - t; };
  tokenize(gl); tokenize(gp);
  const ratios: number[] = [];
  for (let round = 0; round < 9; round++) {
    const pair: Record<string, number> = {};
    for (const which of round % 2 === 0 ? ["landed", "ours"] : ["ours", "landed"]) { gc(); pair[which] = tokenize(which === "landed" ? gl : gp); }
    ratios.push(pair.ours! / pair.landed!);
  }
  out["tokenize-conformance"] = { ratioMedian: +med(ratios).toFixed(3), ratioMin: +Math.min(...ratios).toFixed(3), ratioMax: +Math.max(...ratios).toFixed(3), roundsHlFaster: ratios.filter((r) => r < 1).length, rounds: ratios.length };
  // T5 shapes at n = 4000: one tokenizeLine from INITIAL per sample, a new line string each time (as a keystroke makes).
  const shapes = t5Shapes();
  const long: Record<string, unknown> = {};
  for (const shape of ["castChain", "typeUnion", "typeTable", "localNames", "longString"]) {
    const base = shapes[shape]!(4000);
    const past = TARGET.leaveOut(`${shape} at n = 4000`, base);
    if (past !== null) { long[shape] = { leftOut: past }; continue; }
    let k = 0;
    const sample = (g: any) => { const line = `${base} --${k++}`; const t = performance.now(); g.tokenizeLine(line, rel.INITIAL, 0); return performance.now() - t; };
    sample(gl); sample(gp);
    const rs: number[] = [], lm: number[] = [];
    for (let round = 0; round < 7; round++) {
      const pair: Record<string, number> = {};
      for (const which of round % 2 === 0 ? ["landed", "ours"] : ["ours", "landed"]) pair[which] = sample(which === "landed" ? gl : gp);
      rs.push(pair.ours! / pair.landed!); lm.push(pair.landed!);
    }
    long[shape] = { length: base.length, landedMedianMs: +med(lm).toFixed(2), ratioMedian: +med(rs).toFixed(3), ratioMin: +Math.min(...rs).toFixed(3), ratioMax: +Math.max(...rs).toFixed(3) };
  }
  out["t5-n4000"] = long;
  console.log(JSON.stringify(out));
}

function busy(): number {
  const a = cpus().map((c) => c.times);
  const t = Date.now(); while (Date.now() - t < 1000) { /* sample window */ }
  const b = cpus().map((c) => c.times);
  return +a.reduce((sum, x, i) => { const y = b[i]!; const busyT = (y.user - x.user) + (y.sys - x.sys) + (y.nice - x.nice); return sum + busyT / (busyT + (y.idle - x.idle) || 1); }, 0).toFixed(1);
}

async function main() {
  await ensureTrace("conformance");
  await ensureTrace("full");
  const held = await acquireLock("provider sanity timing (unscored)", 40 * 60_000);
  const lock: Record<string, unknown> = { startedAt: new Date().toISOString(), busyCoresBefore: busy() };
  const results: unknown[] = [];
  try {
    const bun = spawnSync(process.execPath, [import.meta.path, "--child"], { encoding: "utf8", maxBuffer: 64 << 20 });
    results.push(JSON.parse(bun.stdout.trim().split("\n").pop() ?? "null"));
    const built = await (globalThis as any).Bun.build({ entrypoints: [import.meta.path], target: "node", format: "esm", outdir: `${SCRATCH}/provider/gen`, naming: "sanity.node.mjs" });
    if (built.success) {
      const node = spawnSync("node", ["--expose-gc", `${SCRATCH}/provider/gen/sanity.node.mjs`, "--child"], { encoding: "utf8", maxBuffer: 64 << 20 });
      results.push(JSON.parse(node.stdout.trim().split("\n").pop() ?? "null") ?? node.stderr.slice(-400));
    }
  } finally {
    lock.busyCoresAfter = busy();
    lock.releasedAt = new Date().toISOString();
    held.release();
  }
  console.log(JSON.stringify({ mode: "sanity-timing (UNSCORED)", lock, results }));
}

if (process.argv.includes("--child")) await child();
else await main();
