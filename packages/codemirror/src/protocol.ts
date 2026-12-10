// C5 types come from ENG's package; the editor adds only its worker envelope.
export type {
  EngineReply, EngineRequest, EditRequest, LineSplice, OpenRequest, PullRequest, SettledReply, SpanBatch,
  StateEntry, StatesReply, ViewportRequest, BatchKind,
} from "@luwu/highlight-engine/protocol";
import type { EngineRequest } from "@luwu/highlight-engine/protocol";

/** Page to worker. `sync` marks a request whose replies may go through the shared reply area. */
export type HostMessage =
  | { readonly k: "init"; readonly shared: SharedChannel | null; readonly debug: HostDebug; readonly provisional: boolean }
  | { readonly k: "req"; readonly req: EngineRequest; readonly sync?: number };

export interface SharedChannel {
  readonly ctl: Int32Array;
  readonly data: Uint32Array;
}

export interface HostDebug {
  /** Debug builds: the worker sleeps this long before answering a sync request (forced deadline miss). */
  readonly syncDelayMs?: number;
}
