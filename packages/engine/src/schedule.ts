// Task posting for background slices. Never setTimeout(0) chains: they clamp
// to about 4.7 ms per yield in Chromium and Firefox and 10-15 ms in the WebKit
// port, against 2-9 microseconds for these (N4 F2). Safari has neither
// scheduler API, so MessageChannel is the common path there.

export type Priority = "user-visible" | "background";
export type PostTask = (task: () => void, priority: Priority) => void;

interface SchedulerLike {
  postTask(cb: () => void, opts: { priority: Priority }): Promise<unknown>;
}

export function createPostTask(scope: object = globalThis): PostTask {
  const sched = (scope as { scheduler?: SchedulerLike }).scheduler;
  if (sched !== undefined && typeof sched.postTask === "function") {
    return (task, priority) => { sched.postTask(task, { priority }).catch(() => {}); };
  }
  const queue: (() => void)[] = [];
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    const task = queue.shift();
    if (queue.length === 0) unref();
    if (task) task();
  };
  const ports = channel as unknown as { port1: { unref?(): void; ref?(): void }; port2: { unref?(): void } };
  ports.port2.unref?.();
  const unref = () => ports.port1.unref?.();
  return task => {
    if (queue.length === 0) ports.port1.ref?.();
    queue.push(task);
    channel.port2.postMessage(0);
  };
}
