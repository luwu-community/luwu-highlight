import type { AssetCacheMode } from "../assetReader";
import { LexicalStartupFailure, type LexicalStartupFailureCode } from "../failure";
import {
  ASSET_CACHE_MODES, LEXICAL_SELECTION_POLICIES, oneOf, type LexicalFallbackCode, type LexicalSelectionPolicy,
} from "../selection";
import {
  parseLexicalWorkerRequest, parseLexicalWorkerResponse, type LexicalWorkerAssets, type LexicalWorkerRequest,
} from "./protocol";

// S4 page-side supervisor, exported through the page-safe `./supervisor` subpath: its
// runtime imports stay limited to protocol.ts, selection.ts and failure.ts (an
// architecture test pins this), so the page never reaches the selector or TextMate.

type WorkerEventType = "message" | "messageerror" | "error";
type WorkerEvent = { readonly type: string; readonly data?: unknown; preventDefault(): void };
type WorkerListener = (event: WorkerEvent) => void;
const EVENTS: readonly WorkerEventType[] = ["message", "messageerror", "error"];
/** Largest delay every engine honours; a larger setTimeout fires at once. */
const MAX_DELAY = 2 ** 31 - 1;
/** S4 sends one message per worker, so every worker's request id is 1. */
const REQUEST = 1;

/** The slice of Worker the supervisor touches. The host factory returns a new Worker
 * on every call, never a stored one. A wrapper is tolerated: every host call is
 * guarded against throwing and re-entry. */
export interface LexicalWorkerHandle {
  addEventListener(type: WorkerEventType, listener: WorkerListener): void;
  removeEventListener(type: WorkerEventType, listener: WorkerListener): void;
  postMessage(message: LexicalWorkerRequest): void;
  terminate(): void;
}
/** Timer functions, read once and called detached (pass globalThis, or a fake). */
export interface LexicalSupervisorScheduler<Handle = unknown> {
  setTimeout(callback: () => void, milliseconds: number): Handle;
  clearTimeout(handle: Handle): void;
}
export interface LexicalWorkerSupervisorOptions {
  readonly createWorker: () => LexicalWorkerHandle;
  readonly scheduler: LexicalSupervisorScheduler;
  /** Host policy, per worker, from its creation to its answer; S6 calibrates it. */
  readonly deadlineMilliseconds: number;
  /** Fixed page identity from the language profile, sent in every initialize. */
  readonly assets: LexicalWorkerAssets;
  /** The policy of every attempt. Default "prefer-javascript". */
  readonly policy?: LexicalSelectionPolicy;
}
export type LexicalWorkerReady = Readonly<{
  epoch: number;
  attempt: number;
  provider: "javascript" | "oniguruma";
  /** Why this attempt left JavaScript, or null. */
  fallback: LexicalFallbackCode | null;
}>;
export type LexicalWorkerStatus =
  | Readonly<{ state: "idle" | "disposed" }>
  | Readonly<{ state: "starting"; epoch: number; attempt: number; policy: LexicalSelectionPolicy }>
  | Readonly<{ state: "ready" } & LexicalWorkerReady>
  | Readonly<{ state: "failed"; epoch: number; attempt: number; code: LexicalStartupFailureCode; fallback: LexicalFallbackCode | null }>;
export interface LexicalWorkerSupervisor {
  /** Non-async and idempotent: the first call starts attempt 1; every later call
   * returns the current attempt's promise, settled or not. */
  start(): Promise<LexicalWorkerReady>;
  /** The only way to begin a new attempt: terminates any current worker; the
   * attempt, and its fallback, use `assetCacheMode` (default "default"). Rejects
   * S4_SELECTION_CONFLICT while an attempt is in flight. */
  retry(options?: Readonly<{ assetCacheMode?: AssetCacheMode }>): Promise<LexicalWorkerReady>;
  /** Terminal and idempotent: terminates the worker, rejects a pending attempt with
   * S4_DISPOSED, and drops the host factory, scheduler and identity. */
  dispose(): void;
  /** O(1) snapshot of the current state; no history. */
  readonly status: LexicalWorkerStatus;
}

interface Flight {
  readonly attempt: number;
  readonly mode: AssetCacheMode;
  readonly promise: Promise<LexicalWorkerReady>;
  readonly resolve: (value: LexicalWorkerReady) => void;
  readonly reject: (failure: LexicalStartupFailure) => void;
}
interface Starting {
  readonly kind: "starting";
  readonly flight: Flight;
  readonly worker: LexicalWorkerHandle;
  readonly listener: WorkerListener;
  readonly epoch: number;
  readonly policy: LexicalSelectionPolicy;
  readonly fallback: LexicalFallbackCode | null;
}
interface Ready {
  readonly kind: "ready";
  readonly flight: Flight;
  readonly worker: LexicalWorkerHandle;
  readonly listener: WorkerListener;
  readonly result: LexicalWorkerReady;
}
type Live = Starting | Ready;
type State =
  | Readonly<{ kind: "idle" }>
  | Readonly<{ kind: "disposed" }>
  // Tombstone while a host worker method runs, so re-entry sees no live worker.
  | Readonly<{ kind: "switching"; flight: Flight; policy: LexicalSelectionPolicy }>
  | Readonly<{ kind: "failed"; flight: Flight; code: LexicalStartupFailureCode; epoch: number; fallback: LexicalFallbackCode | null }>
  | Live;
const IDLE: State = Object.freeze({ kind: "idle" });
const DISPOSED: State = Object.freeze({ kind: "disposed" });
const IDLE_STATUS: LexicalWorkerStatus = Object.freeze({ state: "idle" });
const DISPOSED_STATUS: LexicalWorkerStatus = Object.freeze({ state: "disposed" });

function newFlight(attempt: number, mode: AssetCacheMode): Flight {
  let resolve!: Flight["resolve"], reject!: Flight["reject"];
  const promise = new Promise<LexicalWorkerReady>((yes, no) => { resolve = yes; reject = no; });
  return Object.freeze({ attempt, mode, promise, resolve, reject });
}
function rejected(code: LexicalStartupFailureCode): Promise<never> {
  return Promise.reject(new LexicalStartupFailure(code));
}
function quietly(run: () => void): void {
  try { run(); } catch { /* A host worker method may throw; terminate stays the hard boundary. */ }
}

export function createLexicalWorkerSupervisor(options: LexicalWorkerSupervisorOptions): LexicalWorkerSupervisor {
  let deps: Readonly<{
    createWorker: () => LexicalWorkerHandle; schedule: (callback: () => void, milliseconds: number) => unknown;
    cancel: (handle: unknown) => void; deadline: number; assets: LexicalWorkerAssets;
  }> | null;
  let policy: unknown;
  try {
    const { createWorker, scheduler, deadlineMilliseconds: deadline } = options;
    const { setTimeout: schedule, clearTimeout: cancel } = scheduler;
    policy = options.policy ?? "prefer-javascript";
    // The worker's own parser validates the identity shape, so page and worker agree by construction.
    const assets = parseLexicalWorkerRequest({
      type: "initialize", epoch: 0, attempt: 0, request: 0, policy: "prefer-javascript", assetCacheMode: "default", assets: options.assets,
    })?.assets;
    if (typeof createWorker !== "function" || typeof schedule !== "function" || typeof cancel !== "function" ||
      assets === undefined || !Number.isSafeInteger(deadline) || deadline < 1 || deadline > MAX_DELAY) throw 0;
    deps = Object.freeze({ createWorker, schedule, cancel, deadline, assets });
  } catch { throw new LexicalStartupFailure("S4_AUTHORITY_INVALID"); }
  if (!oneOf(LEXICAL_SELECTION_POLICIES, policy)) throw new LexicalStartupFailure("S4_POLICY_UNSUPPORTED");
  const base: LexicalSelectionPolicy = policy;

  let state: State = IDLE;
  let epoch = 0, attempt = 0;
  let timer: { readonly handle: unknown } | null = null;

  function disarm(): void {
    if (timer === null) return;
    const { handle } = timer, { cancel } = deps!;
    timer = null;
    quietly(() => cancel(handle)); // Detached: a browser timer rejects any receiver but its global.
  }
  /** The deadline and the listeners first, so nothing calls back; then the hard boundary. */
  function release(live: Live): void {
    disarm();
    for (const type of EVENTS) quietly(() => live.worker.removeEventListener(type, live.listener));
    quietly(() => live.worker.terminate());
  }
  /** Settle before releasing: re-entry during release finds the outcome decided. A
   * fault after ready keeps the settled ready promise; later start() calls see the fault. */
  function fail(live: Live, code: LexicalStartupFailureCode): void {
    let flight = live.flight;
    if (live.kind === "ready") {
      flight = newFlight(flight.attempt, flight.mode);
      flight.promise.catch(() => {}); // Observed on demand through start(); never unhandled.
    }
    const [failedEpoch, fallback] = live.kind === "starting" ? [live.epoch, live.fallback] : [live.result.epoch, live.result.fallback];
    state = Object.freeze({ kind: "failed", flight, code, epoch: failedEpoch, fallback });
    flight.reject(new LexicalStartupFailure(code));
    release(live);
  }
  /** A failure before any worker is live: only while this launch still owns the state. */
  function settleFailed(flight: Flight, code: LexicalStartupFailureCode, failedEpoch: number, fallback: LexicalFallbackCode | null): void {
    if (state.kind !== "switching" || state.flight !== flight) return;
    state = Object.freeze({ kind: "failed", flight, code, epoch: failedEpoch, fallback });
    flight.reject(new LexicalStartupFailure(code));
  }

  function launch(flight: Flight, workerPolicy: LexicalSelectionPolicy, fallback: LexicalFallbackCode | null): void {
    const switching: State = Object.freeze({ kind: "switching", flight, policy: workerPolicy });
    state = switching;
    // Never alias an old epoch. Unreachable in practice (2^53 workers) and deliberately
    // untested; worker-object identity is what keeps an equal epoch harmless.
    if (epoch >= Number.MAX_SAFE_INTEGER) return settleFailed(flight, "S4_STALE_EPOCH", epoch, fallback);
    const workerEpoch = ++epoch;
    // Read once, before any host code runs: re-entrant disposal can null `deps`.
    const { createWorker, schedule, cancel, deadline, assets } = deps!;
    let worker: LexicalWorkerHandle;
    try { worker = createWorker(); } catch { return settleFailed(flight, "S4_WORKER_FAILED", workerEpoch, fallback); } // detached, like the timers
    if (state !== switching) return quietly(() => worker.terminate()); // disposed from inside the factory
    const listener: WorkerListener = event => onEvent(worker, event);
    const live: Starting = Object.freeze({ kind: "starting", flight, worker, listener, epoch: workerEpoch, policy: workerPolicy, fallback });
    state = live;
    try {
      for (const type of EVENTS) if (state === live) worker.addEventListener(type, listener); // before the only message
      if (state === live) worker.postMessage({
        type: "initialize", epoch: workerEpoch, attempt: flight.attempt, request: REQUEST,
        policy: workerPolicy, assetCacheMode: flight.mode, assets,
      });
      if (state !== live) return;
      const handle = schedule(() => { if (state === live) { timer = null; fail(live, "S4_TIMEOUT"); } }, deadline);
      if (state === live) timer = { handle }; else cancel(handle);
    } catch { if (state === live) fail(live, "S4_WORKER_FAILED"); }
  }

  function onEvent(worker: LexicalWorkerHandle, event: WorkerEvent): void {
    const current = state;
    // Worker-object identity before the payload: a retired worker consumes nothing.
    if ((current.kind !== "starting" && current.kind !== "ready") || current.worker !== worker) return;
    if (event.type !== "message") {
      event.preventDefault(); // Handled here: no worker path or text reaches page error reporting.
      return fail(current, "S4_WORKER_FAILED");
    }
    if (current.kind === "ready") return; // S4 expects nothing after ready; S5 messages extend here.
    const response = parseLexicalWorkerResponse(event.data);
    if (response === undefined || response.epoch !== current.epoch ||
      response.attempt !== current.flight.attempt || response.request !== REQUEST) return fail(current, "S4_WORKER_FAILED");
    if (response.type === "failed") return fail(current, response.code);
    if (response.type === "restart-with-oniguruma") {
      // Only a prefer-javascript worker may fall back; its replacement is forced to
      // Oniguruma, so a second request in the same attempt is terminal by construction.
      if (current.policy !== "prefer-javascript") return fail(current, response.code);
      const switching: State = Object.freeze({ kind: "switching", flight: current.flight, policy: "force-oniguruma" });
      state = switching;
      release(current); // The old worker is gone before a replacement exists.
      if (state !== switching) return; // disposed from inside terminate
      return launch(current.flight, "force-oniguruma", response.code);
    }
    const result: LexicalWorkerReady = Object.freeze({
      epoch: current.epoch, attempt: current.flight.attempt,
      provider: current.policy === "force-oniguruma" ? "oniguruma" : "javascript", fallback: current.fallback,
    });
    state = Object.freeze({ kind: "ready", flight: current.flight, worker, listener: current.listener, result });
    disarm();
    current.flight.resolve(result);
  }

  function begin(mode: AssetCacheMode): Promise<LexicalWorkerReady> {
    const flight = newFlight(++attempt, mode);
    launch(flight, base, null);
    return flight.promise;
  }

  return Object.freeze({
    start(): Promise<LexicalWorkerReady> {
      const current = state;
      if (current.kind === "disposed") return rejected("S4_DISPOSED");
      return current.kind === "idle" ? begin("default") : current.flight.promise;
    },
    retry(retryOptions?: Readonly<{ assetCacheMode?: AssetCacheMode }>): Promise<LexicalWorkerReady> {
      let mode: unknown;
      try { mode = retryOptions?.assetCacheMode ?? "default"; } catch { mode = undefined; } // caller code runs before the snapshot
      const current = state;
      if (current.kind === "disposed") return rejected("S4_DISPOSED");
      if (!oneOf(ASSET_CACHE_MODES, mode)) return rejected("S4_POLICY_UNSUPPORTED");
      if (current.kind === "starting" || current.kind === "switching") return rejected("S4_SELECTION_CONFLICT");
      if (current.kind === "ready") {
        const switching: State = Object.freeze({ kind: "switching", flight: current.flight, policy: base });
        state = switching;
        release(current);
        if (state !== switching) return rejected("S4_DISPOSED");
      }
      return begin(mode);
    },
    dispose(): void {
      const current = state;
      if (current.kind === "disposed") return;
      state = DISPOSED; // Terminal first: re-entry sees disposed.
      if (current.kind !== "idle") current.flight.reject(new LexicalStartupFailure("S4_DISPOSED"));
      if (current.kind === "starting" || current.kind === "ready") release(current);
      disarm();
      deps = null;
    },
    get status(): LexicalWorkerStatus {
      const current = state;
      switch (current.kind) {
        case "idle": return IDLE_STATUS;
        case "disposed": return DISPOSED_STATUS;
        case "switching": return Object.freeze({ state: "starting", epoch, attempt: current.flight.attempt, policy: current.policy });
        case "starting": return Object.freeze({ state: "starting", epoch: current.epoch, attempt: current.flight.attempt, policy: current.policy });
        case "ready": return Object.freeze({ state: "ready", ...current.result });
        case "failed": return Object.freeze({
          state: "failed", epoch: current.epoch, attempt: current.flight.attempt, code: current.code, fallback: current.fallback,
        });
      }
    },
  });
}

export { createActiveTimeScheduler, type ActiveTimeClock, type ActiveTimeScheduler } from "./activeTime";
