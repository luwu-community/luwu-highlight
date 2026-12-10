// Protocol simulator, rebuilt on
// the real DocumentEngine and SpanStore and extended to insertions, deletions,
// pastes, random edit sequences, unfinished repairs and a page-side engine.
//
// The worker engine posts real C5 replies into an outbox. Delivery policies
// decide how many queued replies reach the page before its next edit, so
// batches computed at older versions land after newer edits. Page rules:
//   c5      : SpanStore (remap through newer edits, per-line version check)
//   reject  : RA2/report 17, drop a batch whose version is not current (control)
//   raw     : N4, per-line skip without remapping (control)
// Mode "split" adds the PageEngine (src/page.ts) on a second grammar instance:
// it takes the worker's state tables and colours each edit's visible lines into
// the store from a trusted end state; every line it writes is checked against
// the oracle of that keystroke.
// The oracle is a fresh (?WDS) Oniguruma tokenization of the final text (and
// of every revision for the split check).
//   bun test/simProtocol.ts [--out file]
import { writeFileSync } from "node:fs";
import { SpanStore } from "../src/client.ts";
import { PageEngine, StateTable, pageGrammarFromEngine } from "../src/page.ts";
import { DocumentEngine } from "../src/engine.ts";
import type { Features } from "../src/features.ts";
import type { EngineGrammar } from "../src/grammar.ts";
import { samePairs } from "../src/pack.ts";
import type { EngineReply, LineSplice, SpanBatch } from "../src/protocol.ts";
import { TARGET, TM, engineGrammar, loadCorpus, oracleLines, oracleRaw, splitLines, stateKey, type GrammarKind, type OracleLine } from "./env.ts";
import { applySplice, backspace, deleteLines, insertAt, insertLines, positions, scriptsFor, type Op } from "./scripts.ts";
import { SCRATCH } from "../../../tools/shared/paths.ts";

const arg = (name: string, def: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : def; };
const outPath = arg("out", `${SCRATCH}/engine/sim-protocol.json`);
const rowFilter = arg("rows", "");
const stateCap = Number(arg("stateCap", "8"));

const oracle = await oracleRaw();
const kind = arg("grammar", "shim") as GrammarKind;

const workerGrammar: EngineGrammar = await engineGrammar(kind);
const pageGrammar: EngineGrammar = await engineGrammar(kind, true);
const oracleRoot = stateKey(oracle.tokenizeLine("", TM.INITIAL, 0).ruleStack);

const files = loadCorpus("conformance").map(f => ({ name: f.file, text: f.text.replace(/\r\n/g, "\n") }));
const docs = TARGET.docs();
files.push({ name: docs.L.file, text: docs.L.text.replace(/\r\n/g, "\n") });
const mSource = splitLines(docs.paste.text);

const mulberry = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// RA2's three scripts, at line 11 (index 10) as RA2 ran them.
const typeAt = (text: string, line: number, col: number): Op[] => [...text].map((ch, i) => insertAt(line, col + i, ch));
const ra2: Record<string, (flip: number) => Op[]> = {
  "ra2-k2": flip => [...typeAt("--[[", flip, 0), backspace(flip, 4), backspace(flip, 3), backspace(flip, 2), backspace(flip, 1)],
  "ra2-k2enter": flip => [...typeAt("--[[", flip, 0), insertAt(5, 0, "\n"), backspace(flip + 1, 4), backspace(flip + 1, 3), backspace(flip + 1, 2), backspace(flip + 1, 1)],
  "ra2-flipEnter": flip => [...typeAt("--[[", flip, 0), insertAt(5, 0, "\n")],
};

/** Random edits: typing, Enter, joins, block deletes and re-inserts, pastes and state flips. */
function randomOps(rnd: () => number, count: number): Op[] {
  const ops: Op[] = [];
  const flips = ["--[[", "[[", "`", "\"", "--[==[", "]]", "--"];
  for (let k = 0; k < count; k++) {
    const r = rnd();
    ops.push(ls => {
      const n = ls.length;
      const line = Math.floor(rnd() * n);
      const col = Math.floor(rnd() * (ls[line]!.length + 1));
      if (r < 0.35) return insertAt(line, col, "abc xyz=1;"[Math.floor(rnd() * 10)]!)(ls);
      if (r < 0.5) return insertAt(line, col, flips[Math.floor(rnd() * flips.length)]!)(ls);
      if (r < 0.6) return insertAt(line, col, "\n")(ls);
      if (r < 0.7 && col > 0) return backspace(line, col, Math.min(col, 1 + Math.floor(rnd() * 3)))(ls);
      if (r < 0.78 && line > 0) return { from: line - 1, oldTo: line + 1, lines: [ls[line - 1]! + ls[line]!] };
      if (r < 0.86 && n > 12) { const c = 1 + Math.floor(rnd() * 8); return deleteLines(Math.min(line, n - c - 1), c)(ls); }
      if (r < 0.94) return insertLines(line, mSource.slice(0, 1 + Math.floor(rnd() * 40)))(ls);
      return { from: line, oldTo: line + 1, lines: [ls[line]!.slice(0, col)] };
    });
  }
  return ops;
}

type Rule = "c5" | "reject" | "raw";
/** beforeEdit: replies are delivered before the page issues its next edit (RA2 in-order); otherwise after it, before the worker sees it. */
interface Policy { name: string; beforeEdit: boolean; deliverBefore: (rnd: () => number, queued: number) => number; budget: (rnd: () => number) => number; batchLines: number; overtake?: boolean }
const POLICIES: Policy[] = [
  { name: "in-order", beforeEdit: true, deliverBefore: (_r, q) => q, budget: () => Infinity, batchLines: 1000 },
  { name: "late", beforeEdit: false, deliverBefore: (_r, q) => q, budget: () => Infinity, batchLines: 1000 },
  { name: "deferred", beforeEdit: false, deliverBefore: () => 0, budget: r => [0, 5, 300][Math.floor(r() * 3)]!, batchLines: 16 },
  { name: "late-16", beforeEdit: false, deliverBefore: (r, q) => Math.floor(r() * (q + 1)), budget: () => Infinity, batchLines: 16 },
  { name: "racy-16", beforeEdit: false, deliverBefore: (r, q) => Math.floor(r() * (q + 1)), budget: r => [0, 0, 5, 50, 300][Math.floor(r() * 5)]!, batchLines: 16 },
  // The SharedArrayBuffer call: an edit's own replies are applied at once, ahead of older replies still queued.
  { name: "sync-overtake", beforeEdit: false, deliverBefore: (r, q) => Math.floor(r() * (q + 1)), budget: r => [0, 0, 5, 50, 300][Math.floor(r() * 5)]!, batchLines: 16, overtake: true },
];

class RejectStore {
  spans: (Uint32Array | null)[];
  constructor(n: number, public version: number) { this.spans = new Array(n).fill(null); }
  edit(version: number, sps: readonly LineSplice[]) { for (const sp of sps) this.spans.splice(sp.from, sp.oldTo - sp.from, ...new Array(sp.lines.length).fill(null)); this.version = version; }
  applyBatch(b: SpanBatch) { if (b.version !== this.version || !b.exact) return; for (let k = 0; k < b.lineCount; k++) this.spans[b.firstLine + k] = b.pairs.slice(b.prefix[k]!, b.prefix[k + 1]!); }
}
class RawStore {
  spans: (Uint32Array | null)[]; rev: number[];
  constructor(n: number, public version: number) { this.spans = new Array(n).fill(null); this.rev = new Array(n).fill(0); }
  edit(version: number, sps: readonly LineSplice[]) {
    for (const sp of sps) { const n = sp.lines.length; this.spans.splice(sp.from, sp.oldTo - sp.from, ...new Array(n).fill(null)); this.rev.splice(sp.from, sp.oldTo - sp.from, ...new Array(n).fill(version)); }
    this.version = version;
  }
  applyBatch(b: SpanBatch) { if (!b.exact) return; for (let k = 0; k < b.lineCount; k++) { const i = b.firstLine + k; if (i >= this.spans.length || this.rev[i]! > b.version) continue; this.spans[i] = b.pairs.slice(b.prefix[k]!, b.prefix[k + 1]!); } }
}

interface Result { bad: number; first: number; lines: number; pageChecked: number; pageBad: number; pageRuns: number; provisional: number }

function run(text: string, ops: readonly Op[], rule: Rule, policy: Policy, split: boolean, seed: number, features?: Partial<Features>, deepOpen = false): Result {
  const rnd = mulberry(seed);
  let lines = splitLines(text);
  let version = 0;
  const outbox: EngineReply[] = [];
  const worker = new DocumentEngine(workerGrammar, { sink: r => outbox.push(r), visibleBudgetMs: 1e9, tuning: { batchLines: policy.batchLines, recordMinLength: 48, sliceMinLength: 96, provisionalMinGap: 16, stateTableCap: stateCap }, features });
  const store = rule === "c5" ? new SpanStore(lines.length, 0) : rule === "reject" ? new RejectStore(lines.length, 0) : new RawStore(lines.length, 0);
  let o: OracleLine[] = [];
  let pageChecked = 0, pageBad = 0, pageRuns = 0;
  const table = new StateTable();
  const page = split ? new PageEngine(pageGrammarFromEngine(pageGrammar), table) : null;
  if (page) table.attach(page.grammar);
  const take = (r: EngineReply, ordered: boolean) => {
    if (r.t === "states") table.add(r.entries);
    else if (r.t === "batch") store.applyBatch(r, ordered);
    else if (r.t === "settled" && store instanceof SpanStore) store.settle(r.version);
  };
  const deliver = (count: number) => {
    for (let k = 0; k < count && outbox.length > 0; k++) take(outbox.shift()!, true);
  };
  const n0 = lines.length;
  const vp0 = deepOpen ? Math.floor(n0 / 2) : 0;
  if (split) oracleLines(oracle, lines, 0, TM.INITIAL, o);
  worker.open(1, 0, text, vp0, vp0 + 37, split);
  worker.runSlice(performance.now() + 1e9, policy.budget(rnd));
  for (const op of ops) {
    const sp = op(lines);
    lines = applySplice(lines, sp);
    version++;
    if (split) oracleLines(oracle, lines, sp.from, sp.from === 0 ? TM.INITIAL : o[sp.from - 1]!.exit, o);
    const vpFrom = Math.max(0, Math.min(sp.from - 10, lines.length - 37)), vpTo = Math.min(lines.length, vpFrom + 37);
    if (policy.beforeEdit) deliver(policy.deliverBefore(rnd, outbox.length));
    store.edit(version, [sp]);
    if (page && sp.from < vpTo && vpTo - sp.from <= 200) {
      const run = page.run(store as SpanStore, i => lines[i]!, sp.from, vpTo, sp.from + sp.lines.length);
      pageRuns++;
      for (let i = run.from; i < run.to; i++) { pageChecked++; if (!samePairs((store as SpanStore).pairs[i]!, o[i]!.pairs)) pageBad++; }
    }
    if (!policy.beforeEdit) deliver(policy.deliverBefore(rnd, outbox.length));
    const queued = outbox.length;
    worker.edit(1, version, [sp], vpFrom, vpTo);
    if (policy.overtake) for (const r of outbox.splice(queued)) take(r, false);
    worker.runSlice(performance.now() + 1e9, policy.budget(rnd));
  }
  deliver(Infinity);
  worker.settleAll();
  deliver(Infinity);
  const fin: OracleLine[] = [];
  oracleLines(oracle, lines, 0, TM.INITIAL, fin);
  let bad = 0, first = -1;
  for (let i = 0; i < lines.length; i++) {
    const s = store instanceof SpanStore ? store.pairs[i] : store.spans[i];
    const ok = rule === "c5" ? (store as SpanStore).isExact(i) && samePairs(s!, fin[i]!.pairs) : s !== null && s !== undefined && samePairs(s, fin[i]!.pairs);
    if (!ok) { bad++; if (first < 0) first = i; }
  }
  // Every line-cache entry must be an exact result (guessed states never enter it).
  if (worker.ctx.cache) for (const rec of worker.ctx.cache.records()) {
    const r = workerGrammar.tokenizeLinePacked(rec.text, rec.enter);
    if (r.endState !== rec.exit || (rec.pairs !== null && !samePairs(r.pairs, rec.pairs))) { bad++; if (first < 0) first = -2; }
  }
  return { bad, first, lines: lines.length, pageChecked, pageBad, pageRuns, provisional: worker.counters.provisional };
}

const out: any = { started: new Date().toISOString(), grammar: { kind, identity: workerGrammar.identity }, files: files.length, rows: {} };
let failures = 0;
function row(label: string, mk: (lines: string[], seed: number) => Op[] | null, rules: Rule[], splitModes: boolean[], policies = POLICIES, features?: Partial<Features>, deepOpen = false) {
  if (rowFilter && !label.includes(rowFilter)) return;
  for (const rule of rules) for (const split of splitModes) for (const pol of policies) {
    if (split && rule !== "c5") continue;
    let filesBad = 0, linesBad = 0, runs = 0, pageChecked = 0, pageBad = 0, pageRuns = 0, provisional = 0;
    const ex: any[] = [];
    files.forEach((f, fi) => {
      const ls = splitLines(f.text);
      const ops = mk(ls, fi + 1);
      if (ops === null) return;
      const r = run(f.text, ops, rule, pol, split, fi * 1009 + 17, features, deepOpen);
      runs++; pageChecked += r.pageChecked; pageBad += r.pageBad; pageRuns += r.pageRuns; provisional += r.provisional;
      if (r.bad) { filesBad++; linesBad += r.bad; if (ex.length < 2) ex.push({ file: f.name, first: r.first, bad: r.bad }); }
    });
    const key = `${label} | ${rule}${split ? "+split" : ""} | ${pol.name}`;
    const res = { runs, filesBad, linesBad, pageChecked, pageBad, pageRuns: split ? pageRuns : undefined, provisional: provisional || undefined, ex };
    out.rows[key] = res;
    const expectFail = rule !== "c5";
    if (!expectFail && (filesBad > 0 || pageBad > 0)) failures++;
    console.log(key, JSON.stringify(res));
  }
}

// Rule 4 by hand: a reply read ahead of the queue brings the guess of a newer version before older batches.
{
  const batch = (version: number, role: number, exact: boolean, statesOnly = false): SpanBatch => ({
    t: "batch", docId: 1, version, kind: exact ? "visible" : "provisional", firstLine: 0, lineCount: 1,
    pairs: statesOnly ? new Uint32Array(0) : Uint32Array.from([0, (1 << 8) | role]), prefix: Uint32Array.from([0, statesOnly ? 0 : 2]),
    startState: 0, endStates: Uint32Array.from([version]), exact, statesOnly, layout: "pairs", exactTo: 0, lineTotal: 2,
  });
  /** A two-line store edited to `version` on its second line, so line 0 keeps every older batch alive. */
  const edited = (version: number): SpanStore => {
    const store = new SpanStore(2, 0);
    for (let v = 1; v <= version; v++) store.edit(v, [{ from: 1, oldTo: 2, lines: ["x"] }]);
    return store;
  };
  const role = (store: SpanStore) => (store.pairs[0] ? store.pairs[0][1]! & 255 : -1);
  const cases: Record<string, () => boolean> = {
    "an older exact value replaces a newer guess": () => {
      const s = edited(3); s.applyBatch(batch(3, 9, false), false); s.applyBatch(batch(1, 2, true));
      return s.isExact(0) && role(s) === 2;
    },
    "then a newer exact value replaces that one": () => {
      const s = edited(3); s.applyBatch(batch(3, 9, false), false); s.applyBatch(batch(1, 2, true)); s.applyBatch(batch(3, 4, true));
      return s.isExact(0) && role(s) === 4;
    },
    "an older exact value does not replace a newer exact one under a guess": () => {
      const s = edited(3); s.applyBatch(batch(2, 0, true, true), false); s.applyBatch(batch(3, 9, false), false); s.applyBatch(batch(1, 2, true));
      return !s.isExact(0) && role(s) === 9 && s.ends[0] === 2;
    },
    "older exact states keep a newer guess's spans": () => {
      const s = edited(3); s.applyBatch(batch(3, 9, false), false); s.applyBatch(batch(1, 0, true, true));
      return !s.isExact(0) && role(s) === 9 && s.ends[0] === 1;
    },
    "an older guess does not replace a newer guess": () => {
      const s = edited(3); s.applyBatch(batch(3, 9, false), false); s.applyBatch(batch(2, 7, false));
      return role(s) === 9;
    },
    "a guess does not replace an exact value": () => {
      const s = edited(3); s.applyBatch(batch(1, 2, true)); s.applyBatch(batch(3, 9, false), false);
      return s.isExact(0) && role(s) === 2;
    },
  };
  const failed = Object.entries(cases).filter(([, run]) => !run()).map(([name]) => name);
  out.rows["store rule 4, out of order"] = { cases: Object.keys(cases).length, failed };
  if (failed.length > 0) failures++;
  console.log("store rule 4, out of order", JSON.stringify(out.rows["store rule 4, out of order"]));
}

for (const [name, mk] of Object.entries(ra2)) row(name, ls => (ls.length >= 13 ? mk(10) : null), ["c5", "reject", "raw"], [false, true]);
row("scripts (K1, K2, enter-above, K5, delete-undo, join-split)", ls => {
  const o: OracleLine[] = [];
  oracleLines(oracle, ls, 0, TM.INITIAL, o);
  const pos = positions(o.map(x => x.key === oracleRoot));
  return pos === null ? null : scriptsFor(ls, pos, mSource).flatMap(s => s.ops);
}, ["c5"], [false, true], POLICIES.filter(p => p.name !== "in-order"));
row("random 40 edits", (_ls, seed) => randomOps(mulberry(seed * 31 + 7), 40), ["c5"], [false, true], POLICIES.filter(p => p.name !== "in-order"));
row("provisional deep open + random edits", (_ls, seed) => randomOps(mulberry(seed * 13 + 3), 10), ["c5"], [false], POLICIES.filter(p => p.name.startsWith("racy") || p.name === "late"), { provisional: true }, true);
row("all features off, random 40 edits", (_ls, seed) => randomOps(mulberry(seed * 31 + 7), 40), ["c5"], [false], POLICIES.filter(p => p.name === "racy-16"), { lineCache: false, fastForward: false, readopt: false, intraLine: false, lineSlicing: false, statesOnly: false, warmup: false, provisional: false, stateDiffs: false });

out.failures = failures;
out.finished = new Date().toISOString();
writeFileSync(outPath, JSON.stringify(out, null, 1));
console.log(failures === 0 ? "SIM OK" : `SIM FAILED: ${failures} rows`, outPath);
process.exit(failures === 0 ? 0 : 1);
