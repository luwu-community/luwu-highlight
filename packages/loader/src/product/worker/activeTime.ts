import { LexicalStartupFailure } from "../failure";
import type { LexicalSupervisorScheduler } from "./supervisor";

// Active-time scheduler for the supervisor's `scheduler` option (S4 Task 10, D-016).
// Chromium keeps a page's timers on wall time while the page is in bfcache or frozen,
// although its worker is paused with it (Chromium issue 40763047), so a start pending
// when the page left would time out on return. This scheduler counts only the time the
// page runs. The host calls pause() on pagehide with persisted and on freeze, and
// resume() on pageshow with persisted and on resume. It stays DOM-free, holds O(1)
// state per timer, and calls every clock function detached: browser timers and
// performance.now reject any receiver but their own.
//
// A firing timer ends any open pause, since timers run only while the page runs.
// That closes the fail-open case of a pause that never ends, at two bounded
// costs: a pause recorded while the page kept running stretches a deadline by at
// most one more deadline, and a deadline that fires between pagehide and the
// real freeze counts the whole stay as active time.

/** Largest delay every engine honours; a larger setTimeout fires at once. */
const MAX_DELAY = 2 ** 31 - 1;

export interface ActiveTimeClock {
  /** A monotonic clock that keeps advancing while the page is paused. */
  readonly now: () => number;
  readonly setTimeout: (callback: () => void, milliseconds: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
}
export interface ActiveTimeScheduler {
  readonly scheduler: LexicalSupervisorScheduler;
  /** Idempotent. Time from here until resume() does not count. */
  pause(): void;
  /** Idempotent. */
  resume(): void;
  /** Underlying timers re-armed because paused time delayed a deadline. */
  readonly rearms: number;
}

interface ActiveTimer {
  handle: unknown;
  readonly due: number;
  callback: (() => void) | null;
}

export function createActiveTimeScheduler(clock: ActiveTimeClock): ActiveTimeScheduler {
  let now: () => number, arm: ActiveTimeClock["setTimeout"], disarm: ActiveTimeClock["clearTimeout"];
  try {
    ({ now, setTimeout: arm, clearTimeout: disarm } = clock);
    if (typeof now !== "function" || typeof arm !== "function" || typeof disarm !== "function") throw 0;
  } catch { throw new LexicalStartupFailure("S4_AUTHORITY_INVALID"); }

  let pausedSince: number | null = null, pausedTotal = 0, rearms = 0;

  function resume(): void {
    if (pausedSince === null) return;
    pausedTotal += now() - pausedSince;
    pausedSince = null;
  }
  function active(): number {
    return (pausedSince === null ? now() : pausedSince) - pausedTotal;
  }
  function fire(timer: ActiveTimer): void {
    const callback = timer.callback;
    if (callback === null) return;
    try {
      resume(); // A timer runs only while the page runs, so any open pause has ended.
      const left = timer.due - active();
      if (left > 0) {
        timer.handle = arm(() => fire(timer), Math.min(left, MAX_DELAY));
        rearms += 1;
        return;
      }
    } catch { /* A clock that throws cannot defer the deadline: fire now. */ }
    timer.callback = null;
    callback();
  }

  const scheduler: LexicalSupervisorScheduler = Object.freeze({
    setTimeout(callback: () => void, milliseconds: number): unknown {
      const timer: ActiveTimer = { handle: undefined, due: active() + milliseconds, callback };
      timer.handle = arm(() => fire(timer), Math.min(milliseconds, MAX_DELAY));
      return timer;
    },
    clearTimeout(handle: unknown): void {
      const timer = handle as ActiveTimer;
      timer.callback = null;
      disarm(timer.handle);
    },
  });
  return Object.freeze({
    scheduler,
    pause(): void { if (pausedSince === null) pausedSince = now(); },
    resume,
    get rearms() { return rearms; },
  });
}
