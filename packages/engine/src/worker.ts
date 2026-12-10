// Worker host for the DocumentEngine. LOAD's flat chunk calls attachEngineWorker
// with its own grammar factory; requests that arrive before the grammar is
// ready are queued and handled in order.
import { DocumentEngine, type EngineOptions } from "./engine.ts";
import type { EngineGrammar } from "./grammar.ts";
import { PROTOCOL_VERSION, type EngineRequest, type EngineReply } from "./protocol.ts";
import { createPostTask } from "./schedule.ts";

export interface WorkerScopeLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

export function attachEngineWorker(
  scope: WorkerScopeLike,
  makeGrammar: () => Promise<EngineGrammar>,
  opts: Omit<EngineOptions, "sink" | "postTask"> = {},
): Promise<DocumentEngine> {
  const pending: EngineRequest[] = [];
  let engine: DocumentEngine | null = null;
  scope.onmessage = (e: MessageEvent) => {
    const req = e.data as EngineRequest;
    if (engine === null) pending.push(req);
    else engine.handle(req);
  };
  const post = (reply: EngineReply, transfer: Transferable[]) => scope.postMessage(reply, transfer);
  return makeGrammar().then(
    grammar => {
      const eng = new DocumentEngine(grammar, { ...opts, sink: post, postTask: createPostTask(scope) });
      post({ t: "ready", protocol: PROTOCOL_VERSION, identity: grammar.identity }, []);
      engine = eng;
      for (const req of pending.splice(0)) eng.handle(req);
      return eng;
    },
    (err: Error) => {
      post({ t: "error", docId: null, code: "ENG_GRAMMAR", message: String(err?.message ?? err) }, []);
      throw err;
    },
  );
}
