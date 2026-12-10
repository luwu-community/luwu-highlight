// Fake engine for test/sync.ts: answers every edit with one visible batch of
// `lines` lines (the edit's first line), after stalling for the ms its second line
// names, through the real worker host. A viewport request gets no reply.
import { startWorkerHost, type HostScope } from "../src/workerHost.ts";
import type { EngineReply, EngineRequest, SpanBatch } from "../src/protocol.ts";

startWorkerHost(self as unknown as HostScope, async (sink) => ({
  identity: "fake",
  engine: {
    handle(req: EngineRequest) {
      if (req.t !== "edit") return;
      const n = Number(req.changes[0]!.lines[0]);
      const stall = Number(req.changes[0]!.lines[1] ?? 0);
      for (const until = performance.now() + stall; performance.now() < until;) { /* busy worker */ }
      const pairs = new Uint32Array(n * 2).map((_, i) => (i % 2 ? (3 << 8) | 2 : 0));
      const prefix = new Uint32Array(n + 1).map((_, i) => i * 2);
      const b: SpanBatch = { t: "batch", docId: req.docId, version: req.version, kind: "visible", firstLine: 0, lineCount: n, pairs, prefix,
        startState: 0, endStates: new Uint32Array(n).fill(7), exact: true, statesOnly: false, layout: "pairs", exactTo: n, lineTotal: n };
      sink({ t: "states", entries: [{ id: 7, data: { frames: ["x"] } }] } as EngineReply, []);
      sink(b, [pairs.buffer, prefix.buffer]);
    },
    hasWork: () => false,
    step() {},
  },
}));
