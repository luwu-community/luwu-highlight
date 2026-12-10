// Unscored: recorded vs plain packed tokenize with PROV's provider (asset G), Bun. Median of 5 per cell (3 above 100k).
// Usage: bun tools/record-cost-probe.ts <label>   (timed: hold LUWU_HL_BENCH_LOCK or use a quiet machine)
import { toTextMateOnigLib } from "@luwu/highlight-provider/textmate-adapter";
import * as HL from "../src/index.ts";
import { splitLines } from "../../../tools/shared/corpus.ts";
import { TARGET } from "../../../tools/shared/targets.ts";
const prov: any = await import("@luwu/highlight-provider");
const provider = await prov.createSealedJsProviderFactory(TARGET.pin()).create({ artifactBytes: TARGET.assetBytes() });
const g: any = await new HL.Registry({ onigLib: Promise.resolve(toTextMateOnigLib(provider)), loadGrammar: HL.supplyGrammars(prov.providerGrammars(provider)) }).loadGrammar(TARGET.scope);
const lines: string[] = [];
for (const f of TARGET.corpus("long")) for (const l of splitLines(f.text)) if (l.length > 100000) lines.push(l);
lines.sort((a, b) => b.length - a.length);
const prel = g.tokenizeLine("local _ = 0", HL.INITIAL).ruleStack;
const med = (a: number[]) => [...a].sort((p, q) => p - q)[a.length >> 1]!;
const label = process.argv[2] ?? "run";
for (const [name, full] of [["stinky-richards", lines[1]!], ["stinky-n-body", lines[0]!]] as const) for (const n of [16000, 32000, 64000, 128000, full.length]) {
  const l = full.slice(0, n);
  const tp: number[] = [], tr: number[] = [];
  const reps = n > 100000 ? 3 : 5;
  for (let i = 0; i < reps; i++) {
    let t = performance.now(); g.tokenizeLinePacked(l, prel); tp.push(performance.now() - t);
    t = performance.now(); g.tokenizeLineRecorded(l, prel); tr.push(performance.now() - t);
  }
  console.log(JSON.stringify({ label, line: name, n: l.length, reps, plainMs: +med(tp).toFixed(1), recordedMs: +med(tr).toFixed(1) }));
}
