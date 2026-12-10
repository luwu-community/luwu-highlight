// Huge-document regression: a paste of 150k+ lines (LibMP is 156,378) must not overflow the stack on the page
// store or the engine, and must settle to exactly the oracle's spans on every line. Runs on the target
// LUWU_HL_TARGET names: always on a synthetic document, and also on a real file when one is given.
//   bun tools/hugeDocument.ts [--file path] [--grammar tm|shim]
import { existsSync, readFileSync } from "node:fs";
import { SpanStore } from "@luwu/highlight-engine/client";
import { DocumentEngine } from "@luwu/highlight-engine/engine";
import type { EngineGrammar } from "@luwu/highlight-engine/grammar";
import { samePairs } from "@luwu/highlight-engine/pack";
import { TARGET, TM, engineGrammar, loadCorpus, oracleLines, oracleRaw, splitLines, type GrammarKind, type OracleLine } from "../packages/engine/test/env.ts";

const arg = (name: string, def: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : def; };
const kind = arg("grammar", "tm") as GrammarKind;
// A real huge file is optional (--file or LUWU_HL_HUGE_FILE).
const file = arg("file", process.env.LUWU_HL_HUGE_FILE ?? "");
const MIN_LINES = 160_000;

// The target's full corpus repeated past MIN_LINES, joined by the target's rule: on a configuration target, files that
// leave brackets open would nest every copy after them deeper, since its grammar opens a frame per bracket.
const full = TARGET.join("huge", "full corpus", loadCorpus("full")).text;
const documents: { source: string; text: string }[] = [
  { source: "synthetic (full corpus repeated)", text: new Array(Math.ceil(MIN_LINES / splitLines(full).length)).fill(full).join("\n") },
];
if (existsSync(file)) documents.push({ source: file, text: readFileSync(file, "utf8") });

const oracle = await oracleRaw();
const g = await engineGrammar(kind);
// The paste reaches the store as one splice over the default buffer, as CodeMirror sends it
const initialLines = splitLines(TARGET.docs().initial.text).length;
let failed = false;
for (const { source, text } of documents) {
  const lines = splitLines(text);
  const t0 = performance.now();
  const o: OracleLine[] = [];
  oracleLines(oracle, lines, 0, TM.INITIAL, o);
  const oracleMs = performance.now() - t0;

  const store = new SpanStore(initialLines, 0);
  store.edit(1, [{ from: 0, oldTo: initialLines, lines }]);
  const eng = new DocumentEngine(g as EngineGrammar, { sink: r => { if (r.t === "batch") store.applyBatch(r); }, visibleBudgetMs: Infinity });
  const t1 = performance.now();
  eng.open(1, 1, text, Math.max(0, lines.length - 40), lines.length);
  eng.settleAll();
  const engineMs = performance.now() - t1;

  let bad = 0, firstBad = -1;
  for (let i = 0; i < lines.length; i++) {
    if (!store.isExact(i) || !samePairs(store.pairs[i]!, o[i]!.pairs)) { bad++; if (firstBad < 0) firstBad = i; }
  }
  console.log(JSON.stringify({ target: TARGET.name, source, grammar: kind, lines: lines.length, bad, firstBad, oracleMs: Math.round(oracleMs), engineMs: Math.round(engineMs) }));
  if (bad > 0) failed = true;
}
process.exit(failed ? 1 : 0);
