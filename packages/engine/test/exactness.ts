// ENG exactness check, engine side (the protocol side is simProtocol.ts):
//   A. token hash of the engine's grammar against the oracle and the hash recorded for the target;
//   B. whole-document spans and full-projection states after open + settle;
//   C. edit-script replay, every keystroke compared with a fresh oracle of that
//      revision, settled after each key and racy (visible work plus a small
//      background budget, so edits land on unfinished repairs);
//   D. long lines (the long corpus): typing inside the longest line of each file, with eviction forced;
//   E. the warm-up text shares no line with the corpora.
// Every configuration runs on the landed JS provider through the stock shim,
// instrumented with N1's fast-forward table, sliced lines and edit checks.
//   bun test/exactness.ts [--corpora conformance,full] [--configs all|core] [--out file]
import { writeFileSync } from "node:fs";
import { SpanStore } from "../src/client.ts";
import { DocumentEngine } from "../src/engine.ts";
import { NO_FEATURES, type Features, type Tuning } from "../src/features.ts";
import type { EngineGrammar } from "../src/grammar.ts";
import { samePairs } from "../src/pack.ts";
import type { EngineReply, LineSplice } from "../src/protocol.ts";
import { warmText } from "../src/warmText.ts";
const WARM_TEXT = warmText();
import { TARGET, TM, engineGrammar, loadCorpus, oracleLines, oracleRaw, splitLines, stateKey, stockGrammar, tmGrammar, tokenHash, type CorpusFile, type GrammarKind, type OracleLine } from "./env.ts";
import { applySplice, positions, scriptsFor, type Script } from "./scripts.ts";
import { SCRATCH } from "../../../tools/shared/paths.ts";

const arg = (name: string, def: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : def; };
const corpora = arg("corpora", "conformance,full").split(",") as ("conformance" | "full")[];
const configSet = arg("configs", "all");
const outPath = arg("out", `${SCRATCH}/engine/exactness.json`);
const kind = arg("grammar", "shim") as GrammarKind;

const report: any = { started: new Date().toISOString(), target: TARGET.name, runtime: `bun ${(globalThis as any).Bun?.version}`, sections: {} };
let failures = 0;
const fail = (what: string, detail: unknown) => { failures++; if (failures <= 40) console.log("FAIL", what, JSON.stringify(detail)); };

const oracle = await oracleRaw();
const hashGrammar: any = kind === "tm" ? (await tmGrammar("js")).raw : await stockGrammar("js");
const g = await engineGrammar(kind);
report.grammar = { kind, identity: g.identity };
const oracleRoot = stateKey(oracle.tokenizeLine("", TM.INITIAL, 0).ruleStack);

// A. Token hashes
{
  const out: any = {};
  for (const c of corpora) {
    const files = loadCorpus(c);
    const engine = kind === "tm"
      ? tokenHash((l, s) => { const r = hashGrammar.tokenizeLine(l, s, 0); return { tokens: r.tokens, endState: r.ruleStack }; }, null, files)
      : tokenHash((l, s) => hashGrammar.tokenizeLine(l, s), hashGrammar.INITIAL, files);
    const orc = tokenHash((l, s) => { const r = oracle.tokenizeLine(l, s, 0); return { tokens: r.tokens, endState: r.ruleStack }; }, TM.INITIAL, files);
    out[c] = { engine, oracle: orc, expected: TARGET.expected(c).hash };
    if (engine !== orc || orc !== out[c].expected) fail("token hash", out[c]);
  }
  report.sections.A = out;
  console.log("A token hashes", JSON.stringify(out));
}

// Configurations
interface Config { name: string; features?: Partial<Features>; tuning?: Partial<Tuning> }
const LOW: Partial<Tuning> = { recordMinLength: 48, sliceMinLength: 96, provisionalMinGap: 16 };
const ALL_ON: Features = { lineCache: true, fastForward: true, readopt: true, intraLine: true, lineSlicing: true, statesOnly: true, warmup: true, provisional: true, stateDiffs: true };
const names = Object.keys(ALL_ON) as (keyof Features)[];
const configs: Config[] = [
  { name: "defaults" },
  { name: "all-on", features: ALL_ON, tuning: LOW },
  { name: "all-off", features: NO_FEATURES, tuning: LOW },
];
if (configSet === "all") for (const f of names) configs.push({ name: `only-${f}`, features: { ...NO_FEATURES, [f]: true }, tuning: LOW });
const RACY = new Set(["defaults", "all-on", "all-off"]);

function makeEngine(c: Config, sink: (r: EngineReply) => void = () => {}, extra: object = {}) {
  return new DocumentEngine(g as EngineGrammar, { sink, features: c.features, tuning: c.tuning, visibleBudgetMs: Infinity, ...extra });
}

/** Compares lines [0, upTo) of an engine document with the oracle; pairs only where the record has them unless needPairs. */
function compare(eng: DocumentEngine, o: readonly OracleLine[], upTo: number, label: string, needPairsFrom = Infinity, needPairsTo = -1): number {
  const m = eng.doc(1)!;
  if (m.lineCount !== o.length) { fail(label, { lineCount: m.lineCount, oracle: o.length }); return 1; }
  let bad = 0;
  for (let i = 0; i < upTo; i++) {
    const r = m.rec[i];
    const want = o[i]!;
    const pairsOk = r !== undefined && (r.pairs === null ? !(i >= needPairsFrom && i < needPairsTo) : samePairs(r.pairs, want.pairs));
    if (!pairsOk || stateKey(r!.exit) !== want.key) { if (bad === 0) fail(label, { line: i, hasRec: r !== undefined, pairs: r?.pairs ? [...r.pairs] : null, want: [...want.pairs] }); bad++; }
  }
  return bad;
}

const mulberry = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const BUDGETS = [0, 0, 3, 40, 400];

// B and C per corpus
const mSource = splitLines(TARGET.docs().paste.text);
for (const c of corpora) {
  const files = loadCorpus(c);
  const B: Record<string, { lines: number; bad: number; deepBad: number; storeBad: number }> = {};
  const C: Record<string, { keys: number; lineChecks: number; bad: number; racyKeys: number; racyChecks: number; racyBad: number }> = {};
  for (const cf of configs) { B[cf.name] = { lines: 0, bad: 0, deepBad: 0, storeBad: 0 }; C[cf.name] = { keys: 0, lineChecks: 0, bad: 0, racyKeys: 0, racyChecks: 0, racyBad: 0 }; }
  const t0 = performance.now();
  let scriptCount = 0;
  for (let fi = 0; fi < files.length; fi++) {
    const f: CorpusFile = files[fi]!;
    const base0 = splitLines(f.text);
    const o0: OracleLine[] = [];
    oracleLines(oracle, base0, 0, TM.INITIAL, o0);
    // B: open + settle, through a SpanStore as well; then a deep-viewport open.
    for (const cf of configs) {
      const store = new SpanStore(base0.length, 0);
      const eng = makeEngine(cf, r => { if (r.t === "batch") store.applyBatch(r); });
      eng.open(1, 0, f.text, 0, 40);
      eng.settleAll();
      B[cf.name]!.lines += base0.length;
      B[cf.name]!.bad += compare(eng, o0, base0.length, `B ${c} ${cf.name} ${f.file}`);
      for (let i = 0; i < base0.length; i++) {
        if (!store.isExact(i) || !samePairs(store.pairs[i]!, o0[i]!.pairs)) { if (B[cf.name]!.storeBad === 0) fail(`B store ${c} ${cf.name} ${f.file}`, { line: i }); B[cf.name]!.storeBad++; }
      }
      if (cf.name === "defaults" || cf.name === "all-on" || cf.name === "all-off") {
        const deep = makeEngine(cf);
        const mid = Math.floor(base0.length / 2);
        deep.open(1, 0, f.text, mid, mid + 40);
        B[cf.name]!.deepBad += compare(deep, o0, deep.doc(1)!.exactTo(), `B deep-visible ${c} ${cf.name} ${f.file}`, mid, mid + 40);
        deep.settleAll();
        B[cf.name]!.deepBad += compare(deep, o0, base0.length, `B deep ${c} ${cf.name} ${f.file}`);
      }
    }
    // C: scripts
    const pos = positions(o0.map(x => x.key === oracleRoot));
    if (pos === null) continue;
    for (const script of scriptsFor(base0, pos, mSource)) {
      scriptCount++;
      runScript(f, base0, o0, script, fi, C, c);
    }
  }
  report.sections[`B-${c}`] = B;
  report.sections[`C-${c}`] = { scripts: scriptCount, ms: Math.round(performance.now() - t0), configs: C };
  console.log(`B ${c}`, JSON.stringify(B));
  console.log(`C ${c}`, JSON.stringify(report.sections[`C-${c}`]));
}

function runScript(f: CorpusFile, base0: string[], o0: OracleLine[], script: Script, seed: number, C: Record<string, any>, corpus: string) {
  const settle = configs.map(cf => { const e = makeEngine(cf); e.open(1, 0, f.text, 0, 40); e.settleAll(); return e; });
  const racyCfg = configs.filter(cf => RACY.has(cf.name));
  const racy = racyCfg.map(cf => { const e = makeEngine(cf, () => {}, { visibleBudgetMs: 1e9 }); e.open(1, 0, f.text, 0, 40); return e; });
  const rnd = mulberry(seed * 7919 + script.id.length * 31 + 1);
  let lines = base0;
  const o = o0.slice();
  let version = 0;
  for (const op of script.ops) {
    const sp: LineSplice = op(lines);
    lines = applySplice(lines, sp);
    version++;
    oracleLines(oracle, lines, sp.from, sp.from === 0 ? TM.INITIAL : o[sp.from - 1]!.exit, o);
    const vpFrom = Math.max(0, sp.from - 20), vpTo = Math.min(lines.length, vpFrom + 40);
    settle.forEach((e, k) => {
      const name = configs[k]!.name;
      e.edit(1, version, [sp], vpFrom, vpTo);
      e.settleAll();
      C[name].keys++;
      C[name].lineChecks += lines.length;
      C[name].bad += compare(e, o, lines.length, `C ${corpus} ${name} ${f.file} ${script.id} v${version}`);
    });
    racy.forEach((e, k) => {
      const name = racyCfg[k]!.name;
      e.edit(1, version, [sp], vpFrom, vpTo);
      const m = e.doc(1)!;
      if (m.exactTo() < vpTo && m.job === null) fail(`C racy visible ${name} ${f.file} ${script.id}`, { exactTo: m.exactTo(), vpTo });
      const budget = BUDGETS[Math.floor(rnd() * BUDGETS.length)]!;
      if (budget > 0) e.runSlice(performance.now() + 1e9, budget);
      C[name].racyKeys++;
      C[name].racyChecks += m.exactTo();
      C[name].racyBad += compare(e, o, m.exactTo(), `C racy ${corpus} ${name} ${f.file} ${script.id} v${version}`, vpFrom, vpTo);
    });
  }
  racy.forEach((e, k) => {
    const name = racyCfg[k]!.name;
    e.settleAll();
    C[name].racyChecks += lines.length;
    C[name].racyBad += compare(e, o, lines.length, `C racy-final ${corpus} ${name} ${f.file} ${script.id}`);
  });
}

// D. Long lines: chained typing inside and at the end of the longest line of each long file (240k characters in the
// Luau corpus, 30k to 250k in the configuration one). With the defaults every such line is recorded
// (recordMaxLength 2^18), so every key after the first takes the record path (intra-line). Whether the grammar then
// reuses part of the old line is the textmate package's check, not this one. "tight budget" is half the largest record
// the defaults run kept, at most 6 MiB, so that record alone passes it and the least-recently-edited eviction runs on
// every target: half of all it kept is not enough, as a line under edit holds its superseded record beside its current
// one and trimming drops the superseded one first. After every key the live record bytes must stay within the budget.
{
  type Long = { keys: number; bad: number; intraLine: number; evicted: number; maxLiveBytes: number; largestRecord: number; budget: number; overBudget: number; bytesPerUnit: number; ms: number };
  const D: Record<string, Long> = {};
  const runLong = (cf: Config): Long => {
    const t0 = performance.now();
    const budget = cf.tuning?.recordBudgetBytes ?? 16 * 1024 * 1024;
    const d = D[cf.name] = { keys: 0, bad: 0, intraLine: 0, evicted: 0, maxLiveBytes: 0, largestRecord: 0, budget, overBudget: 0, bytesPerUnit: 0, ms: 0 };
    let unitsSeen = 0, bytesSeen = 0;
    // Both files in one engine, so the budget and the eviction work across documents.
    const e = makeEngine(cf);
    const docs = loadCorpus("long").map((f, k) => ({ id: k + 1, f, lines: splitLines(f.text), o: [] as OracleLine[], version: 0 }));
    for (const doc of docs) {
      oracleLines(oracle, doc.lines, 0, TM.INITIAL, doc.o);
      e.open(doc.id, 0, doc.f.text, 0, 40);
    }
    e.settleAll();
    const cmp = (doc: typeof docs[number], label: string) => {
      const m = e.doc(doc.id)!;
      let bad = 0;
      for (let i = 0; i < doc.o.length; i++) {
        const r = m.rec[i], want = doc.o[i]!;
        if (r === undefined || (r.pairs !== null && !samePairs(r.pairs, want.pairs)) || stateKey(r.exit) !== want.key) { if (bad === 0) fail(label, { line: i }); bad++; }
      }
      return bad;
    };
    for (const doc of docs) d.bad += cmp(doc, `D open ${cf.name} ${doc.f.file}`);
    for (let round = 0; round < 2; round++) {
      for (const doc of docs) {
        const li = doc.lines.reduce((best, l, i, ls) => (l.length > ls[best]!.length ? i : best), 0);
        const mid = Math.floor(doc.lines[li]!.length / 2) + round * 7;
        const ops: ((ls: readonly string[]) => LineSplice)[] = [];
        const chain: [number, string][] = [[mid, "x"], [mid + 1, "y"], [mid + 2, "z"], [mid + 3, "\""], [mid + 4, "q"], [mid + 5, "\""], [mid, "--"], [mid + 2, " "], [doc.lines[li]!.length, " -- tail"]];
        for (const [col, ch] of chain) ops.push(ls => ({ from: li, oldTo: li + 1, lines: [ls[li]!.slice(0, col) + ch + ls[li]!.slice(col)] }));
        ops.push(ls => ({ from: li, oldTo: li + 1, lines: [ls[li]!.slice(0, mid) + ls[li]!.slice(mid + 5)] }));
        for (const op of ops) {
          const sp = op(doc.lines);
          doc.lines = applySplice(doc.lines, sp);
          oracleLines(oracle, doc.lines, sp.from, sp.from === 0 ? TM.INITIAL : doc.o[sp.from - 1]!.exit, doc.o);
          e.edit(doc.id, ++doc.version, [sp], 0, 40);
          e.settleAll();
          d.keys++;
          d.bad += cmp(doc, `D ${cf.name} ${doc.f.file} v${doc.version}`);
          const live = e.ctx.liveRecordBytes();
          if (live > d.maxLiveBytes) d.maxLiveBytes = live;
          if (live > budget) { d.overBudget++; fail(`D record budget ${cf.name}`, { live, budget }); }
          for (const dd of docs) {
            const m = e.doc(dd.id)!;
            for (const i of m.editing) {
              const r = m.rec[i];
              if (r?.tm !== undefined) {
                const bytes = (g as EngineGrammar).recordBytes?.(r.tm) ?? 0;
                unitsSeen += r.text.length; bytesSeen += bytes;
                if (bytes > d.largestRecord) d.largestRecord = bytes;
              }
            }
          }
        }
      }
    }
    d.intraLine = e.ctx.stats.intraLine;
    d.evicted = e.ctx.stats.recordsEvicted;
    d.bytesPerUnit = unitsSeen ? +(bytesSeen / unitsSeen).toFixed(1) : 0;
    d.ms = Math.round(performance.now() - t0);
    if (d.keys === 0) fail(`D ${cf.name}: no long line to type in`, d);
    return d;
  };
  const defaults = runLong(configs[0]!);
  if (defaults.intraLine === 0) fail("D defaults: no edit took the record path on the long lines", defaults);
  runLong(configs[2]!);
  const tight = Math.min(6 * 1024 * 1024, Math.floor(defaults.largestRecord / 2));
  const squeezed = runLong({ name: `defaults, tight budget (${(tight / 2 ** 20).toFixed(2)} MiB)`, tuning: { recordBudgetBytes: tight } });
  // Every target must see the forced eviction run, so a change to trimming cannot quietly turn it off.
  if (squeezed.evicted === 0) fail(`D tight budget: no record was evicted at a budget of ${tight} bytes, under the ${defaults.largestRecord}-byte record the defaults run kept`, squeezed);
  report.sections.D = D;
  console.log("D long lines", JSON.stringify(D));
}

// E. Warm-up text overlap
{
  const warm = new Set(WARM_TEXT.split("\n").map(l => l.trim()).filter(l => l.length >= 24));
  let shared = 0;
  const examples: string[] = [];
  for (const c of ["conformance", "full", "long"] as const) for (const f of loadCorpus(c)) for (const l of splitLines(f.text)) if (warm.has(l.trim())) { shared++; if (examples.length < 3) examples.push(l.trim()); }
  report.sections.E = { warmLines: WARM_TEXT.split("\n").length, distinctLongLines: warm.size, sharedWithCorpora: shared, examples };
  if (shared > 0) fail("warm text overlaps corpora", examples);
  console.log("E warm text", JSON.stringify(report.sections.E));
}

report.editChecks = g.editChecks;
report.failures = failures;
report.finished = new Date().toISOString();
writeFileSync(outPath, JSON.stringify(report, null, 1));
console.log(failures === 0 ? "EXACTNESS OK" : `EXACTNESS FAILED: ${failures}`, outPath);
process.exit(failures === 0 ? 0 : 1);
