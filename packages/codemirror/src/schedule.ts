// Yields without setTimeout(0) chains (N4 F2: 4.7 ms per yield in Chromium and
// Firefox, 10-15 ms in the WebKit port, against microseconds for these).
type Task = () => void;

interface SchedulerLike {
  postTask?(cb: Task, opts?: { priority?: "user-blocking" | "user-visible" | "background" }): Promise<unknown>;
}

/** Runs `cb` in a fresh task: scheduler.postTask where present, a MessageChannel otherwise. */
export function makeTaskQueue(priority: "user-visible" | "background" = "user-visible"): (cb: Task) => void {
  const sched = (globalThis as { scheduler?: SchedulerLike }).scheduler;
  if (sched?.postTask) {
    const post = sched.postTask.bind(sched);
    return (cb) => { void post(cb, { priority }); };
  }
  const ch = new MessageChannel();
  const queue: Task[] = [];
  ch.port1.onmessage = () => { const f = queue.shift(); f?.(); };
  return (cb) => { queue.push(cb); ch.port2.postMessage(0); };
}

/**
 * Calls `cb` after the next frame has painted: rAF, then a task. Used so
 * background refreshes never sit between an input and its paint.
 */
export function afterNextPaint(cb: Task): void {
  const post = afterPaintQueue ??= makeTaskQueue("user-visible");
  requestAnimationFrame(() => post(cb));
}
let afterPaintQueue: ((cb: Task) => void) | null = null;
