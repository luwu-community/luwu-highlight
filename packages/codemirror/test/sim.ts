// Race-and-replay check of the page store: the worker engine and the page's SpanStore + PageEngine, edits arriving during catch-up,
// replies delivered late in random amounts, the page engine running on every
// edit. Oracle: a fresh (?WDS) Oniguruma tokenization of the current text.
//   bun --define __LUWU_HL_ENGINE_PROVISIONAL__=true test/sim.ts [seeds=3] [tm|eng]
import { loadGrammar, packTokens, pageGrammar, workerGrammar } from "../src/shim/textmate.ts";
import { SpanStore } from "@luwu/highlight-engine/client";
import { PageEngine, StateTable } from "@luwu/highlight-engine/page";
import type { EngineReply, LineSplice } from "../src/protocol.ts";
// @ts-ignore: the pinned UMD build has no declaration file beside it.
import * as vtm from "vscode-textmate/release/main.js";
import { DocumentEngine } from "@luwu/highlight-engine/engine";
import { loadStockGrammar, type StockModule } from "@luwu/highlight-engine/shim/loadStock";
import { adaptTextmateGrammar } from "@luwu/highlight-engine/textmateAdapter";
import { pageGrammarFromTm } from "../src/tmPageGrammar.ts";
import * as tmPkg from "@luwu/highlight-textmate/index";
import { splitLines } from "../../../tools/shared/corpus.ts";
import { onigLib } from "../../../tools/shared/oracle.ts";
import { TARGET } from "../../../tools/shared/targets.ts";
/** eng: the engine on stock vscode-textmate; tm: the engine and the page each on their own fork registry (two realms). */
const ENGINE = (process.argv[3] ?? "tm") as "eng" | "tm";

const lib = await onigLib();
const grammarTexts = TARGET.grammarTexts();
const raw = await loadGrammar(grammarTexts, lib);
const wg = workerGrammar(raw);
const pg = pageGrammar(raw);
const engGrammar = await loadStockGrammar(((vtm as { default?: unknown }).default ?? vtm) as StockModule, grammarTexts, lib, "onig-sim");
async function tmRealm() {
  const reg = new tmPkg.Registry({ onigLib: Promise.resolve(lib), loadGrammar: tmPkg.supplyGrammars(grammarTexts.map(text => JSON.parse(text))) } as never);
  const g = await reg.loadGrammar(TARGET.scope);
  if (!g) throw new Error("tm grammar");
  return g;
}
const tmWorker = ENGINE === "tm" ? adaptTextmateGrammar((await tmRealm()) as never, tmPkg.INITIAL as object, { identity: "tm-sim" }) : null;
const tmPage = ENGINE === "tm" ? pageGrammarFromTm((await tmRealm()) as never, tmPkg.INITIAL as object) : null;

interface SimEngine { handle(r: Parameters<DocumentEngine["handle"]>[0]): void; hasWork(): boolean; step(): void }
function makeEngine(sink: (r: EngineReply) => void): SimEngine {
  // Provisional batches need ENG's define (run with --define __LUWU_HL_ENGINE_PROVISIONAL__=true); deep jumps then send them.
  const e = new DocumentEngine(tmWorker ?? engGrammar, { sink, postTask: null, features: { provisional: rnd() < 0.5 }, tuning: { batchLines: 1 + Math.floor(rnd() * 40), provisionalMinGap: 50 } });
  let more = false;
  return { handle: r => { e.handle(r); more = true; }, hasWork: () => more, step: () => { more = e.runSlice(Infinity, 1 + Math.floor(rnd() * 30)); } };
}

const files = [...TARGET.corpus("conformance"), TARGET.docs().L].map(f => ({ name: f.file, text: f.text.replace(/\r\n/g, "\n") }));

function oracle(lines: readonly string[]): Uint32Array[] {
  let st = wg.initial; const out: Uint32Array[] = [];
  for (const l of lines) { const r = raw.tokenizeLine(l, st, 0); out.push(packTokens(r.tokens, l.length)); st = r.ruleStack; }
  return out;
}
const eq = (a: Uint32Array | null | undefined, b: Uint32Array) => (a ? a.length === b.length && a.every((x, i) => x === b[i]) : b.length === 0);

let seed = 1;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

type Edit = { line: number; col: number; del: number; ins: string };
const scripts: Record<string, (n: number) => Edit[]> = {
  k2: () => [..."--[[".split("").map((c, k) => ({ line: 10, col: k, del: 0, ins: c })), ...[3, 2, 1, 0].map(k => ({ line: 10, col: k, del: 1, ins: "" }))],
  k2enter: () => [..."--[[".split("").map((c, k) => ({ line: 10, col: k, del: 0, ins: c })), { line: 5, col: 0, del: 0, ins: "\n" }, ...[3, 2, 1, 0].map(k => ({ line: 11, col: k, del: 1, ins: "" }))],
  flipEnter: () => [..."--[[".split("").map((c, k) => ({ line: 10, col: k, del: 0, ins: c })), { line: 5, col: 0, del: 0, ins: "\n" }],
  pasteUndo: (n) => [{ line: Math.min(8, n - 1), col: 0, del: 0, ins: "local s = [[\nx\n" }, { line: 3, col: 0, del: 0, ins: "--[[ " }, { line: 3, col: 0, del: 5, ins: "" }],
  typing: (n) => { const L = Math.floor(n / 2); return "local t = \"a\" .. [[b]] -- c".split("").map((c, k) => ({ line: L, col: k, del: 0, ins: c })); },
};

function toSplice(lines: string[], e: Edit): LineSplice {
  const old = lines[e.line] ?? "";
  const col = Math.min(e.col, old.length);
  const merged = old.slice(0, col) + e.ins + old.slice(col + e.del);
  return { from: e.line, oldTo: e.line + 1, lines: merged.split("\n") };
}

interface Counts { files: number; storeBad: number; pageBad: number; trustBad: number; pageRuns: number; pageLines: number; converged: number; provisional: number }

function runOne(text: string, edits: Edit[], usePage: boolean, c: Counts): void {
  const outbox: EngineReply[] = [];
  const engine = makeEngine((r) => outbox.push(r));
  const g = tmPage ?? pg;
  const table = new StateTable(); table.attach(g);
  const page = new PageEngine(g, table);
  const store = new SpanStore();
  // As the engine splits it: a CR left before a line break (from \r\r\n) belongs to the break, not the line.
  let lines = splitLines(text);
  store.reset(lines.length, 0);
  const vp = (): [number, number] => [0, Math.min(lines.length, 40)];
  const deliver = (k: number) => {
    for (let i = 0; i < k && outbox.length; i++) {
      const r = outbox.shift()!;
      if (r.t === "states") table.add(r.entries);
      else if (r.t === "batch") { store.applyBatch(r); if (!r.exact) c.provisional++; }
      else if (r.t === "settled") store.settle(r.version);
    }
  };
  const background = (steps: number) => { for (let i = 0; i < steps && engine.hasWork(); i++) engine.step(); };
  engine.handle({ t: "open", docId: 1, version: 0, text, vpFrom: 0, vpTo: vp()[1], wantStates: true });
  background(Math.floor(rnd() * 6));
  deliver(Math.floor(rnd() * 8));
  let version = 0;
  // A deep viewport jump before settle, then back to the top.
  if (lines.length > 200 && rnd() < 0.7) {
    const J = Math.floor(lines.length * 0.7);
    engine.handle({ t: "viewport", docId: 1, version: 0, vpFrom: J, vpTo: J + 40 });
    background(Math.floor(rnd() * 3));
    deliver(Math.floor(rnd() * 8));
    engine.handle({ t: "viewport", docId: 1, version: 0, vpFrom: 0, vpTo: 40 });
  }
  for (const e of edits) {
    const s = toSplice(lines, e);
    lines.splice(s.from, s.oldTo - s.from, ...s.lines);
    version++;
    store.edit(version, [s]);
    const [vf, vt] = vp();
    engine.handle({ t: "edit", docId: 1, version, changes: [s], vpFrom: vf, vpTo: vt });
    if (usePage && vt > s.from) {
      const run = page.run(store, i => lines[i]!, s.from, vt, s.from + s.lines.length);
      if (run.to > run.from) {
        c.pageRuns++; c.pageLines += run.to - run.from; if (run.converged) c.converged++;
        const o = oracle(lines);
        for (let i = run.from; i < run.to; i++) if (!eq(store.pairs[i], o[i]!)) { c.pageBad++; break; }
        // Everything the store claims as trusted must be exact now.
        // Weak lines (states-only, stale or provisional) are trusted for their end state but carry no exact spans yet.
        for (let i = 0; i < store.trustTo; i++) if (store.weak[i] === 0 && !eq(store.pairs[i], o[i]!)) { c.trustBad++; break; }
      }
    }
    background(Math.floor(rnd() * 4));
    deliver(Math.floor(rnd() * 6));
  }
  for (let guard = 0; guard < 1e6 && (engine.hasWork() || outbox.length); guard++) { background(1); deliver(1e9); }
  const o = oracle(lines);
  if (store.lineCount !== lines.length) throw new Error("line count drift");
  let bad = 0; for (let i = 0; i < lines.length; i++) if (!eq(store.pairs[i], o[i]!)) bad++;
  if (bad || store.weakLines() !== 0) c.storeBad++;
  if (store.trustTo !== lines.length || store.settledVersion !== version) c.trustBad++;
  c.files++;
}

const seeds = Number(process.argv[2] ?? 3);
const t0 = performance.now();
const report: Record<string, Counts> = {};
for (const [name, mk] of Object.entries(scripts)) {
  for (const usePage of [false, true]) {
    const c: Counts = { files: 0, storeBad: 0, pageBad: 0, trustBad: 0, pageRuns: 0, pageLines: 0, converged: 0, provisional: 0 };
    for (let s = 1; s <= seeds; s++) {
      seed = s * 7919;
      for (const f of files) { const n = f.text.split("\n").length; if (n < 13) continue; runOne(f.text, mk(n), usePage, c); }
    }
    report[`${name} page=${usePage}`] = c;
    console.log(name, `page=${usePage}`, JSON.stringify(c));
  }
}
const failed = Object.values(report).some(c => c.storeBad || c.pageBad || c.trustBad);
console.log(failed ? "SIM FAIL" : "SIM PASS", `engine=${ENGINE}`, `${((performance.now() - t0) / 1000).toFixed(1)} s`);
process.exit(failed ? 1 : 0);
