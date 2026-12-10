// Worker side: hosts one C5 engine, answers requests in arrival order, runs
// catch-up in short slices between them, and serves sync requests through the
// shared reply area. A pending sync request ends the current slice early.
import type { EngineReply, EngineRequest, HostDebug, HostMessage, SharedChannel } from "./protocol.ts";
import { Ctl, deliverSync } from "./syncChannel.ts";
import { makeTaskQueue } from "./schedule.ts";

export interface HostedEngine {
  handle(req: EngineRequest): void;
  hasWork(): boolean;
  step(deadline: number, interrupt: () => boolean): void;
  /** Marks work pending (e.g. a line gate opened); the host then schedules slices. */
  wake?(): void;
  /** Given the host once installed, for an engine that gains work on its own (one made asynchronously). */
  attach?(host: WorkerHost): void;
}

export interface WorkerHost {
  /** Resumes background slices after the engine reported no work (a line gate that has since opened). */
  wake(): void;
}
export type ReplyPost = (reply: EngineReply, transfer: Transferable[]) => void;
export interface HostScope {
  postMessage(message: unknown, transfer: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
}

export const SLICE_MS = 4;

export function startWorkerHost(scope: HostScope, makeEngine: (sink: ReplyPost, opts: { provisional: boolean }) => Promise<{ engine: HostedEngine; identity: string }>): WorkerHost {
  const self: WorkerHost = { wake() { if (engine) { engine.wake?.(); schedule(); } } };
  let engine: HostedEngine | null = null;
  let shared: SharedChannel | null = null;
  let debug: HostDebug = {};
  let collecting: { reply: EngineReply; transfer: Transferable[] }[] | null = null;
  let urgentSeen = 0;
  let scheduled = false;
  const queue: HostMessage[] = [];
  const nextTask = makeTaskQueue("user-visible");
  const post: ReplyPost = (reply, transfer) => scope.postMessage(reply, transfer);
  const sink: ReplyPost = (reply, transfer) => { if (collecting) collecting.push({ reply, transfer }); else post(reply, transfer); };
  const interrupt = (): boolean => shared !== null && Atomics.load(shared.ctl, Ctl.Urgent) !== urgentSeen;

  function slice(): void {
    scheduled = false;
    if (!engine) return;
    try { engine.step(performance.now() + SLICE_MS, interrupt); }
    catch (err) { post({ t: "error", docId: null, code: "ED_ENGINE_SLICE", message: String((err as Error)?.stack ?? err) }, []); }
    schedule();
  }
  function schedule(): void {
    if (scheduled || !engine || !engine.hasWork()) return;
    scheduled = true;
    nextTask(slice);
  }

  function process(m: HostMessage): void {
    if (m.k !== "req" || !engine) return;
    if (m.sync && shared) {
      urgentSeen = Atomics.load(shared.ctl, Ctl.Urgent);
      collecting = [];
      try { engine.handle(m.req); } finally {
        const replies = collecting;
        collecting = null;
        if (debug.syncDelayMs) { const until = performance.now() + debug.syncDelayMs; while (performance.now() < until) { /* forced miss */ } }
        deliverSync(shared, m.sync, replies, post);
      }
    } else engine.handle(m.req);
    schedule();
  }

  scope.onmessage = (e: MessageEvent) => {
    const m = e.data as HostMessage;
    if (m.k === "init") {
      shared = m.shared;
      debug = m.debug ?? {};
      makeEngine(sink, { provisional: m.provisional }).then(({ engine: made, identity }) => {
        engine = made;
        made.attach?.(self);
        post({ t: "ready", protocol: 1, identity }, []);
        for (const q of queue.splice(0)) process(q);
      }, (err: unknown) => post({ t: "error", docId: null, code: "ED_ENGINE_INIT", message: String(err) }, []));
      return;
    }
    if (!engine) { queue.push(m); return; }
    process(m);
  };
  return self;
}
