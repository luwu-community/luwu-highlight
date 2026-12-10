// bun test/smoke.ts: open + settle every conformance file, compare with the oracle.
import { DocumentEngine } from "../src/engine.ts";
import { NO_FEATURES } from "../src/features.ts";
import { samePairs } from "../src/pack.ts";
import { TM, instrument, loadCorpus, oracleLines, oracleRaw, splitLines, stateKey, stockGrammar, type OracleLine } from "./env.ts";

const oracle = await oracleRaw();
const base = await stockGrammar("js");
const g = instrument(base, base.raw, { fastForward: true, sliceSteps: 3, checkEdits: true });
const files = loadCorpus("conformance");
for (const features of [undefined, NO_FEATURES]) {
  let bad = 0, lines = 0;
  const t0 = performance.now();
  for (const f of files) {
    const eng = new DocumentEngine(g, { sink: () => {}, features });
    eng.open(1, 0, f.text, 0, 40);
    eng.settleAll();
    const m = eng.doc(1)!;
    const ls = splitLines(f.text);
    const o: OracleLine[] = [];
    oracleLines(oracle, ls, 0, TM.INITIAL, o);
    for (let i = 0; i < ls.length; i++) {
      lines++;
      const r = m.rec[i]!;
      if (!samePairs(r.pairs, o[i]!.pairs) || stateKey(r.exit) !== o[i]!.key) { if (bad < 5) console.log("mismatch", f.file, i); bad++; }
    }
  }
  console.log(features ? "all-off" : "defaults", { files: files.length, lines, bad, ms: Math.round(performance.now() - t0), stats: undefined });
}
