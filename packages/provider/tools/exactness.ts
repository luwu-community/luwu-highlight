// Provider exactness check: one command, Bun 1.4.0 (and a Node bundle of the corpus and replay parts).
//   bun tools/exactness.ts [--no-webkit] [--no-node] [--t5max=16000] [--only=<check prefixes>]
// Runs on the target LUWU_HL_TARGET names (default: the provider's default target). Every check compares this
// provider, driven by release vscode-textmate 9.3.2 through the product adapter, with pinned (?WDS) Oniguruma.
// Prints one JSON summary (also written to <scratch>/provider/out/), exit 1 on any failure.
import { mkdirSync, writeFileSync } from "node:fs";
import { REPO, SCRATCH } from "../../../tools/shared/paths.ts";
import { TARGET } from "../../../tools/shared/targets.ts";
import { ensureTrace } from "./bench/trace.ts";
import { spawnSync } from "node:child_process";

import { FEATURES } from "../src/features.ts";
import { checkAsset, checkBounded, checkEightBitCopy, checkCorpus, checkLazyTable, checkLongLines, checkMutation, checkReplay, loadOracle } from "./exactnessParts.ts";

const argv = process.argv.slice(2);
const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const t5max = Number(argv.find((a) => a.startsWith("--t5max="))?.slice(8) ?? 16000);
const nodePart = argv.includes("--node-part");
const out: Record<string, unknown> = {
  runtime: isBun ? `bun ${(globalThis as any).Bun.version}` : `node ${process.versions.node}`,
  target: TARGET.name,
  started: new Date().toISOString(),
  features: FEATURES,
};
const failures: string[] = [];
const only = argv.find((a) => a.startsWith("--only="))?.slice(7).split(",") ?? null;
const run = async (name: string, f: () => Promise<{ ok: boolean } & Record<string, unknown>>) => {
  if (only !== null && !only.some((prefix) => name.startsWith(prefix))) return;
  const t = performance.now();
  try {
    const r = await f();
    out[name] = { ...r, seconds: +((performance.now() - t) / 1000).toFixed(1) };
    if (!r.ok) failures.push(name);
  } catch (error) {
    out[name] = { ok: false, error: String((error as Error)?.stack ?? error) };
    failures.push(name);
  }
  console.error(`${name}: ${failures.includes(name) ? "FAIL" : "ok"} (${((performance.now() - t) / 1000).toFixed(1)} s)`);
};

await loadOracle();
await ensureTrace("conformance");
await ensureTrace("full");
if (!nodePart) await run("asset", checkAsset);
for (const mode of ["guarded", "native"] as const) {
  await run(`corpus-conformance-${mode}`, () => checkCorpus("conformance", mode));
  await run(`corpus-full-${mode}`, () => checkCorpus("full", mode));
  await run(`replay-conformance-${mode}`, () => checkReplay("conformance", mode));
  await run(`replay-full-${mode}`, () => checkReplay("full", mode));
}
if (!nodePart) {
  await run("mutation-conformance", () => checkMutation("conformance"));
  for (const mode of ["guarded", "native"] as const) await run(`t5-longlines-${mode}`, () => checkLongLines(mode, t5max));
  if (isBun) await run("eight-bit-copy", checkEightBitCopy);
  await run("lazy-table", checkLazyTable);
  await run("bounded-variants", checkBounded);
}

if (isBun && !nodePart && !argv.includes("--no-node")) {
  const t = performance.now();
  const gen = `${SCRATCH}/provider/gen`;
  const bundle = `${gen}/exactness.node.mjs`;
  const built = await (globalThis as any).Bun.build({ entrypoints: [`${import.meta.dir}/exactness.ts`], target: "node", format: "esm", outdir: gen, naming: "exactness.node.mjs" });
  if (!built.success) failures.push("node-bundle");
  const child = spawnSync("node", [bundle, "--node-part"], { encoding: "utf8", maxBuffer: 64 << 20, env: { ...process.env, LUWU_HL_REPO: REPO } });
  const line = child.stdout.trim().split("\n").pop() ?? "{}";
  let parsed: any = null;
  try { parsed = JSON.parse(line); } catch { /* reported below */ }
  out.node = { ok: child.status === 0 && parsed?.ok === true, exit: child.status, summary: parsed, stderrTail: child.stderr.slice(-600), seconds: +((performance.now() - t) / 1000).toFixed(1) };
  if (!(out.node as any).ok) failures.push("node");
  console.error(`node: ${(out.node as any).ok ? "ok" : "FAIL"}`);
}

if (isBun && !nodePart && !argv.includes("--no-webkit")) {
  const t = performance.now();
  const child = spawnSync((globalThis as any).Bun.which("bun") ?? "bun", [`${import.meta.dir}/webkitFirstCall.ts`], { encoding: "utf8", maxBuffer: 64 << 20 });
  const line = child.stdout.trim().split("\n").pop() ?? "{}";
  let parsed: any = null;
  try { parsed = JSON.parse(line); } catch { /* reported below */ }
  out.webkit = { ok: child.status === 0 && parsed?.ok === true, exit: child.status, summary: parsed, stderrTail: child.stderr.slice(-600), seconds: +((performance.now() - t) / 1000).toFixed(1) };
  if (!(out.webkit as any).ok) failures.push("webkit");
  console.error(`webkit: ${(out.webkit as any).ok ? "ok" : "FAIL"}`);
}

out.failures = failures;
out.ok = failures.length === 0;
out.finished = new Date().toISOString();
if (!nodePart) {
  mkdirSync(`${SCRATCH}/provider/out`, { recursive: true });
  writeFileSync(`${SCRATCH}/provider/out/exactness-${TARGET.name}-${out.started!.toString().replace(/[:.]/g, "-")}.json`, `${JSON.stringify(out, null, 1)}\n`);
}
console.log(JSON.stringify(out));
process.exit(failures.length === 0 ? 0 : 1);
