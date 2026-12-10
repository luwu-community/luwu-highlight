// A real Worker (Bun's Web Worker): open, a K2-style flip cycle and an Enter
// above it, sent without waiting; the page applies replies to a SpanStore as
// they arrive and compares with the oracle once the final version settles.
//   bun test/workerSmoke.ts
import { SpanStore } from "../src/client.ts";
import { samePairs } from "../src/pack.ts";
import type { EngineReply, EngineRequest, LineSplice } from "../src/protocol.ts";
import { TARGET, TM, oracleLines, oracleRaw, splitLines, type OracleLine } from "./env.ts";
import { applySplice, backspace, insertAt, type Op } from "./scripts.ts";

const oracle = await oracleRaw();
const file = TARGET.docs().L;
let lines = splitLines(file.text);
const store = new SpanStore(lines.length, 0);
const worker = new Worker(new URL("./workerEntry.ts", import.meta.url).href);
let ready = false, settledVersion = -1, batches = 0, states = 0, errors: string[] = [];
const t0 = performance.now();
let firstVisibleMs = -1;
worker.onmessage = (e: MessageEvent) => {
  const r = e.data as EngineReply;
  if (r.t === "ready") ready = true;
  else if (r.t === "batch") { batches++; store.applyBatch(r); if (firstVisibleMs < 0 && r.kind === "visible") firstVisibleMs = performance.now() - t0; }
  else if (r.t === "states") states += r.entries.length;
  else if (r.t === "settled") settledVersion = r.version;
  else if (r.t === "error") errors.push(r.message);
};
const send = (req: EngineRequest) => worker.postMessage(req);
send({ t: "open", docId: 1, version: 0, text: file.text, vpFrom: 0, vpTo: 40, wantStates: true });
const flip = 10;
const ops: Op[] = [...[..."--[["].map((c, i) => insertAt(flip, i, c)), insertAt(5, 0, "\n"), backspace(flip + 1, 4), backspace(flip + 1, 3), backspace(flip + 1, 2), backspace(flip + 1, 1)];
let version = 0;
for (const op of ops) {
  const sp: LineSplice = op(lines);
  lines = applySplice(lines, sp);
  store.edit(++version, [sp]);
  send({ t: "edit", docId: 1, version, changes: [sp], vpFrom: 0, vpTo: 40 });
}
const deadline = performance.now() + 60000;
while (settledVersion !== version && performance.now() < deadline) await new Promise(r => setTimeout(r, 20));
worker.terminate();
const o: OracleLine[] = [];
oracleLines(oracle, lines, 0, TM.INITIAL, o);
let bad = 0;
for (let i = 0; i < lines.length; i++) if (!store.isExact(i) || !samePairs(store.pairs[i]!, o[i]!.pairs)) bad++;
const result = { ready, settledVersion, version, lines: lines.length, batches, statesSent: states, bad, errors, firstVisibleMs: Math.round(firstVisibleMs), totalMs: Math.round(performance.now() - t0) };
console.log(JSON.stringify(result));
console.log(bad === 0 && settledVersion === version && errors.length === 0 ? "WORKER OK" : "WORKER FAILED");
process.exit(bad === 0 && settledVersion === version && errors.length === 0 ? 0 : 1);
