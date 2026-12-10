// Untimed work counts: N1's K2 cycle (type --[[, [[ and a backtick at the
// first column-0 line from line 10, deleting each) on the two large analog
// files, whole-document settle after every key. Shows which accelerator did
// the work; deterministic, so no bench lock.
//   bun test/workcounts.ts [--grammar tm|shim]
import { DocumentEngine } from "../src/engine.ts";
import { NO_FEATURES, type Features } from "../src/features.ts";
import { engineGrammar, loadCorpus, splitLines, type GrammarKind } from "./env.ts";
import { applySplice, backspace, insertAt, type Op } from "./scripts.ts";

const arg = (name: string, def: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : def; };
const kind = arg("grammar", "tm") as GrammarKind;
const g = await engineGrammar(kind);
const full = loadCorpus("full");
const rows: any[] = [];
for (const name of ["vibemark67/git.lua", "zefbench/air.lua"]) {
  const f = full.find(x => x.file.endsWith(name));
  if (!f) continue;
  const base = splitLines(f.text);
  let at = 9;
  while (at < base.length && !/^\S/.test(base[at]!)) at++;
  const type = (s: string): Op[] => [...s].map((c, i) => insertAt(at, i, c));
  const del = (n: number): Op[] => Array.from({ length: n }, (_, i) => backspace(at, n - i));
  const ops = [...type("--[["), ...del(4), ...type("[["), ...del(2), ...type("`"), ...del(1)];
  const arms: [string, Partial<Features>][] = [
    ["base (all off)", NO_FEATURES],
    ["ff", { ...NO_FEATURES, fastForward: true }],
    ["readopt", { ...NO_FEATURES, readopt: true }],
    ["ff+readopt", { ...NO_FEATURES, fastForward: true, readopt: true }],
    ["ff+readopt+cache", { ...NO_FEATURES, fastForward: true, readopt: true, lineCache: true }],
    ["defaults", {}],
  ];
  for (const [arm, features] of arms) {
    const e = new DocumentEngine(g, { sink: () => {}, features, visibleBudgetMs: Infinity });
    e.open(1, 0, f.text, 0, 40);
    e.settleAll();
    const s0 = { ...e.ctx.stats };
    let lines = base, v = 0;
    const t0 = performance.now();
    for (const op of ops) { const sp = op(lines); lines = applySplice(lines, sp); e.edit(1, ++v, [sp], 0, 40); e.settleAll(); }
    const ms = performance.now() - t0;
    const s = e.ctx.stats;
    rows.push({ file: name, lines: base.length, arm, tokenized: s.tokenized - s0.tokenized + s.statesOnly - s0.statesOnly, fastForwarded: s.fastForwarded - s0.fastForwarded, adopted: s.adopted - s0.adopted, cacheHits: s.cacheHits - s0.cacheHits, msUnscored: +ms.toFixed(1) });
  }
}
console.table(rows);
