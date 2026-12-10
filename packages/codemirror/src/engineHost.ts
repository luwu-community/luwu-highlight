// Hosts ENG's DocumentEngine (C5) in the editor's worker host. The host drives background slices itself
// (postTask: null on the engine) and passes its interrupt, so a pending sync request ends a slice within
// a line (or about 0.5 ms inside a sliced huge line).
import type { EngineReply, EngineRequest } from "./protocol.ts";
import type { HostedEngine, ReplyPost, WorkerHost } from "./workerHost.ts";

export interface SliceableEngine {
  handle(req: EngineRequest): void;
  /** One background slice; true while work remains. */
  runSlice(deadline: number, maxLines?: number, interrupt?: () => boolean): boolean;
}

/** One engine for one grammar: every view on the worker leaves its target unset. */
export function hostDocumentEngine(engine: SliceableEngine): HostedEngine {
  let more = false;
  return {
    handle(req) { engine.handle(req); more = true; },
    hasWork: () => more,
    step(deadline, interrupt) { more = engine.runSlice(deadline, Infinity, interrupt); },
    wake() { more = true; },
  };
}

/** Makes the engine for one target ("" when a view names none), with the sink it must post to; throw to refuse it. */
export type EngineFactory = (target: string, sink: ReplyPost) => SliceableEngine | Promise<SliceableEngine>;

interface Slot {
  readonly target: string;
  engine: SliceableEngine | null;
  /** Requests that arrived while the engine was being made, in arrival order. */
  queue: EngineRequest[] | null;
  failure: string | null;
  more: boolean;
}

/**
 * Several grammars on one worker: one engine per target, made on the first open that names it; opens while it is
 * being made wait for it. A target whose engine failed to start keeps nothing of the failure: the next open makes it
 * again. Requests go to the engine of their document; `states` replies carry the target, because state ids are
 * decoded by that grammar. Background slices go first to the engine whose document was looked at last.
 */
export function hostDocumentEngines(create: EngineFactory, sink: ReplyPost): HostedEngine & { readonly targets: () => readonly string[] } {
  const slots = new Map<string, Slot>();
  const byDoc = new Map<number, Slot>();
  let order: Slot[] = [];
  let host: WorkerHost | null = null;
  const fail = (docId: number | null, code: string, message: string) => sink({ t: "error", docId, code, message }, []);

  function slot(target: string): Slot {
    let s = slots.get(target);
    if (s !== undefined) return s;
    const made: Slot = { target, engine: null, queue: [], failure: null, more: false };
    s = made;
    slots.set(target, made);
    order.push(made);
    const tagged: ReplyPost = target === "" ? sink : (reply, transfer) => sink(reply.t === "states" ? { ...reply, target } satisfies EngineReply : reply, transfer);
    const settle = (engine: SliceableEngine | null, failure: string | null): void => {
      const queue = made.queue ?? [];
      made.queue = null;
      made.engine = engine;
      made.failure = failure;
      if (engine === null) { slots.delete(target); order = order.filter(o => o !== made); }
      for (const req of queue) deliver(made, req);
      host?.wake();
    };
    try {
      const r = create(target, tagged);
      if (r instanceof Promise) r.then(e => settle(e, null), (err: unknown) => settle(null, String((err as Error)?.message ?? err)));
      else settle(r, null);
    } catch (err) { settle(null, String((err as Error)?.message ?? err)); }
    return made;
  }

  function deliver(s: Slot, req: EngineRequest): void {
    if (s.engine !== null) { s.engine.handle(req); s.more = true; return; }
    if (s.queue !== null) { s.queue.push(req); return; }
    // The refusal's one report is this answer to the open, which the page logs for a view still here, dropping the
    // colours it carried from another target; the document stays mapped to the failed slot, so its later requests are
    // dropped until it is re-opened or closed.
    if (req.t === "open") fail(req.docId, "ENG_NO_TARGET", s.failure ?? `no engine for target "${s.target}"`);
  }

  /** The engine of a document someone looks at goes first; an empty viewport changes nothing. */
  function rank(s: Slot, req: EngineRequest): void {
    // A failed slot left the order for good: the next open of its target makes a new one.
    if (s.engine === null && s.queue === null) return;
    const looked = req.t === "pull" || ((req.t === "open" || req.t === "edit" || req.t === "viewport") && (req.vpTo === undefined ? req.t === "open" : req.vpTo > (req.vpFrom ?? 0)));
    if (looked && order[0] !== s) order = [s, ...order.filter(o => o !== s)];
  }

  return {
    handle(req) {
      let s: Slot | undefined;
      if (req.t === "open") {
        s = slot(req.target ?? "");
        byDoc.set(req.docId, s);
      } else {
        s = byDoc.get(req.docId);
        if (s === undefined) { if (req.t !== "close") fail(req.docId, "ENG_NO_DOC", `ENG_NO_DOC ${req.docId}`); return; }
        if (req.t === "close") byDoc.delete(req.docId);
      }
      rank(s, req);
      deliver(s, req);
    },
    hasWork: () => order.some(s => s.more),
    step(deadline, interrupt) {
      for (const s of order) {
        if (!s.more) continue;
        s.more = s.engine!.runSlice(deadline, Infinity, interrupt);
        if (performance.now() > deadline || interrupt()) return;
      }
    },
    wake() { for (const s of order) if (s.engine !== null) s.more = true; },
    attach(h) { host = h; },
    targets: () => order.map(s => s.target),
  };
}
