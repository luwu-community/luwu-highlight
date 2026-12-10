// Optional exclusive lock (LUWU_HL_BENCH_LOCK): created exclusively, deleted only by its holder.
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { BENCH_LOCK } from "./paths.ts";

export interface Lock { release(): void }

export async function acquireLock(purpose: string, waitMs = 30 * 60_000): Promise<Lock> {
  const path = BENCH_LOCK;
  if (path === null) return { release() {} };
  const token = randomUUID();
  const t0 = Date.now();
  for (;;) {
    try {
      const fd = openSync(path, "wx");
      writeSync(fd, JSON.stringify({ lane: "luwu-highlight", pid: process.pid, startedAt: new Date().toISOString(), purpose, token }));
      closeSync(fd);
      break;
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
      if (Date.now() - t0 > waitMs) throw new Error(`lock busy: ${path}: ${readFileSync(path, "utf8").slice(0, 200)}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  return {
    release() {
      try { if (existsSync(path) && readFileSync(path, "utf8").includes(token)) unlinkSync(path); } catch { /* Not ours any more */ }
    },
  };
}
