// Stage-by-stage timing of a whole-file pass on a huge document, to find where time goes against Oniguruma.
// Unscored: one machine, no lock discipline beyond the caller's.
//   bun tools/profileHuge.ts [--file path] [--reps n] [--only a,b,...]
import { existsSync, readFileSync } from "node:fs";
import { SpanStore } from "@luwu/highlight-engine/client";
import { DocumentEngine } from "@luwu/highlight-engine/engine";
import { NO_FEATURES, resolveFeatures, type Features } from "@luwu/highlight-engine/features";
import type { EngineGrammar } from "@luwu/highlight-engine/grammar";
import { TM, oracleRaw, splitLines, stockGrammar, tmGrammar } from "../packages/engine/test/env.ts";

const arg = (name: string, def: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : def; };
// A real huge file is optional (--file or LUWU_HL_HUGE_FILE); without one the synthetic document runs.
const file = arg("file", process.env.LUWU_HL_HUGE_FILE ?? "");
const reps = Number(arg("reps", "2"));
const only = arg("only", "").split(",").filter(Boolean);
if (!existsSync(file)) throw new Error(`missing ${file}`);
const text = readFileSync(file, "utf8");
const lines = splitLines(text);

const tmPkg: any = await import("@luwu/highlight-textmate/index");
// Each vscode-textmate copy only accepts its own INITIAL
const passRaw = (g: any, initial: unknown) => { let s = initial; for (const l of lines) s = g.tokenizeLine(l, s, 0).ruleStack; };
const passPacked = (g: EngineGrammar) => { let s: any = tmPkg.INITIAL; for (const l of lines) s = g.tokenizeLinePacked(l, s).endState; };
const passStates = (g: EngineGrammar) => { let s: any = tmPkg.INITIAL; for (const l of lines) s = g.tokenizeLineStateOnly(l, s); };

function engineRun(g: EngineGrammar, opts: { features?: Partial<Features> | "none"; viewportEnd?: boolean; store?: boolean }) {
  const store = opts.store ? new SpanStore(17, 0) : null;
  if (store) store.edit(1, [{ from: 0, oldTo: 17, lines }]);
  const features = opts.features === "none" ? NO_FEATURES : resolveFeatures(opts.features ?? {});
  const eng = new DocumentEngine(g, { sink: r => { if (store && r.t === "batch") store.applyBatch(r); }, features, visibleBudgetMs: Infinity });
  const from = opts.viewportEnd ? Math.max(0, lines.length - 40) : 0;
  eng.open(1, 1, text, from, from + 40);
  eng.settleAll();
}

const oracle = await oracleRaw();
const stockJs = await stockGrammar("js");
const tmOnig = await tmGrammar("onig");
const tmJs = await tmGrammar("js");

const stages: [string, string, () => void][] = [
  ["a", "oracle: stock vscode-textmate + Oniguruma, tokenizeLine", () => passRaw(oracle, TM.INITIAL)],
  ["b", "stock vscode-textmate + our provider, tokenizeLine", () => passRaw(stockJs.raw, TM.INITIAL)],
  ["c", "forked vscode-textmate + Oniguruma, tokenizeLine", () => passRaw(tmOnig.raw, tmPkg.INITIAL)],
  ["d", "forked vscode-textmate + our provider, tokenizeLine", () => passRaw(tmJs.raw, tmPkg.INITIAL)],
  ["e", "full stack, tokenizeLinePacked", () => passPacked(tmJs)],
  ["f", "full stack, tokenizeLineStateOnly", () => passStates(tmJs)],
  ["g", "engine, viewport at top, defaults, no store", () => engineRun(tmJs, {})],
  ["h", "engine, viewport at end, defaults, no store", () => engineRun(tmJs, { viewportEnd: true })],
  ["i", "engine, viewport at end, defaults, with page store", () => engineRun(tmJs, { viewportEnd: true, store: true })],
  ["j", "engine, viewport at end, statesOnly off", () => engineRun(tmJs, { viewportEnd: true, features: { statesOnly: false } })],
  ["k", "engine, viewport at end, every feature off", () => engineRun(tmJs, { viewportEnd: true, features: "none" })],
  ["l", "engine, viewport at top, every feature off", () => engineRun(tmJs, { features: "none" })],
];

const results: Record<string, number[]> = {};
for (let r = 0; r < reps; r++) {
  for (const [id, , run] of r % 2 === 0 ? stages : [...stages].reverse()) {
    if (only.length && !only.includes(id)) continue;
    Bun.gc(true);
    const t = performance.now();
    run();
    (results[id] ??= []).push(performance.now() - t);
  }
}
const base = Math.min(...(results.a ?? [NaN]));
console.log(`file ${file}: ${lines.length} lines, reps ${reps}`);
for (const [id, label] of stages) {
  const xs = results[id];
  if (!xs) continue;
  const best = Math.min(...xs);
  console.log(`${id}  ${best.toFixed(0).padStart(6)} ms  x${(best / base).toFixed(2)}  [${xs.map(x => x.toFixed(0)).join(", ")}]  ${label}`);
}
