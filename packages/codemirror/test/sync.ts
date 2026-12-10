// SharedArrayBuffer call protocol, outside a browser: a hit, a forced miss whose
// reply must still arrive as a message, an oversized reply that must fall back to
// messages, and the gate that parks the wait after misses in a row and returns to
// it after a probe answered in time. Uses the real SyncCaller, SyncGate, worker
// host and wire format.
//   bun test/sync.ts
import { createSharedChannel, SyncCaller, SyncGate } from "../src/syncChannel.ts";
import type { EngineReply, HostMessage } from "../src/protocol.ts";

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function scenario(name: string, opts: { delay: number; words: number; lines: number }): Promise<boolean> {
  const ch = createSharedChannel(opts.words);
  const caller = new SyncCaller(ch);
  const worker = new Worker(new URL("./syncWorker.ts", import.meta.url).href);
  const late: EngineReply[] = [];
  worker.onmessage = (e: MessageEvent) => { if ((e.data as EngineReply).t !== "ready") late.push(e.data as EngineReply); };
  const init: HostMessage = { k: "init", shared: ch, debug: { syncDelayMs: opts.delay }, provisional: false };
  worker.postMessage(init);
  await sleep(300);
  const seq = caller.open();
  const req: HostMessage = { k: "req", req: { t: "edit", docId: 1, version: 1, changes: [{ from: 0, oldTo: 1, lines: [String(opts.lines)] }] }, sync: seq };
  worker.postMessage(req);
  const got = caller.wait(16);
  await sleep(opts.delay + 200);
  const replies = got ?? late;
  const batch = replies.find(r => r.t === "batch");
  const states = replies.find(r => r.t === "states");
  const ok = !!batch && batch.t === "batch" && batch.lineCount === opts.lines && batch.pairs[1] === ((3 << 8) | 2) && !!states && caller.idle()
    && (got === null || late.length === 0);
  console.log(`${name}: via ${got ? "shared area" : "messages"}, stats ${JSON.stringify(caller.stats)}, slot idle ${caller.idle()} -> ${ok ? "ok" : "FAIL"}`);
  worker.terminate();
  return ok;
}

/** The gate alone: the miss count, the park, the probe pause doubling to its cap, and the return. */
function gateSequence(): boolean {
  const gate = new SyncGate({ syncMissLimit: 3, syncProbeFirstMs: 1000, syncProbeMaxMs: 4000 });
  const seen: string[] = [];
  gate.miss(0); gate.miss(1); gate.hit(); gate.miss(2); gate.miss(3);
  seen.push(`after two, a hit, two: ${gate.parked}`);
  const parkedNow = gate.miss(4);
  seen.push(`third in a row parks: ${parkedNow && gate.parked} at ${gate.probeAt}`);
  seen.push(`a miss while parked: ${gate.miss(5)}`);
  gate.probed(false, 2000); seen.push(`${gate.probeAt}`);
  gate.probed(false, 5000); seen.push(`${gate.probeAt}`);
  gate.probed(false, 10000); seen.push(`${gate.probeAt}`);
  gate.probed(true, 20000); seen.push(`returned ${!gate.parked}`);
  gate.miss(20001); gate.miss(20002); gate.miss(20003); seen.push(`parks again at ${gate.probeAt}`);
  const want = ["after two, a hit, two: false", "third in a row parks: true at 1004", "a miss while parked: false", "4000", "9000", "14000", "returned true", "parks again at 21003"];
  const ok = want.every((w, i) => seen[i] === w) && gate.stats.parks === 2 && gate.stats.probes === 4 && gate.stats.returns === 1;
  console.log(`gate sequence: ${JSON.stringify(seen)} ${JSON.stringify(gate.stats)} -> ${ok ? "ok" : "FAIL"}`);
  return ok;
}

/** A busy worker: three late edits park the wait, the next edit goes as a message, a probe in time returns to the wait. */
async function parkAndReturn(): Promise<boolean> {
  const ch = createSharedChannel(1 << 16);
  const caller = new SyncCaller(ch);
  const gate = new SyncGate({ syncMissLimit: 3, syncProbeFirstMs: 0, syncProbeMaxMs: 0 });
  const worker = new Worker(new URL("./syncWorker.ts", import.meta.url).href);
  const late: EngineReply[] = [];
  worker.onmessage = (e: MessageEvent) => { if ((e.data as EngineReply).t === "batch") late.push(e.data as EngineReply); };
  worker.postMessage({ k: "init", shared: ch, debug: {}, provisional: false } satisfies HostMessage);
  await sleep(300);
  let version = 0;
  const edit = async (stallMs: number): Promise<string> => {
    const req = { t: "edit" as const, docId: 1, version: ++version, changes: [{ from: 0, oldTo: 1, lines: ["4", String(stallMs)] }] };
    if (gate.parked) { worker.postMessage({ k: "req", req } satisfies HostMessage); await sleep(stallMs + 100); return "message"; }
    const misses = caller.stats.misses;
    worker.postMessage({ k: "req", req, sync: caller.open() } satisfies HostMessage);
    const got = caller.wait(16);
    const inTime = caller.stats.misses === misses;
    if (inTime) gate.hit(); else gate.miss(performance.now());
    await sleep(stallMs + 100);
    return inTime && got !== null ? "hit" : "miss";
  };
  const outcomes = [await edit(40), await edit(40), await edit(40), await edit(40)];
  const parked = gate.parked;
  worker.postMessage({ k: "req", req: { t: "viewport", docId: 1, version, vpFrom: 0, vpTo: 4 }, sync: caller.open(true) } satisfies HostMessage);
  const probe = caller.wait(50);
  gate.probed(probe !== null, performance.now());
  outcomes.push(await edit(0));
  const ok = outcomes.join(",") === "miss,miss,miss,message,hit" && parked && !gate.parked && gate.stats.parks === 1 && gate.stats.returns === 1
    && caller.stats.misses === 3 && caller.stats.probes === 1 && caller.stats.probeHits === 1 && late.length === 4 && caller.idle();
  console.log(`park and return: ${outcomes.join(",")}, late replies ${late.length}, stats ${JSON.stringify(caller.stats)} gate ${JSON.stringify(gate.stats)} -> ${ok ? "ok" : "FAIL"}`);
  worker.terminate();
  return ok;
}

const results = [
  await scenario("hit", { delay: 0, words: 1 << 16, lines: 40 }),
  await scenario("forced miss", { delay: 40, words: 1 << 16, lines: 40 }),
  await scenario("too big", { delay: 0, words: 64, lines: 400 }),
  gateSequence(),
  await parkAndReturn(),
];
const pass = results.every(Boolean);
console.log(pass ? "SYNC PASS" : "SYNC FAIL");
process.exit(pass ? 0 : 1);
