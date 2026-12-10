// Inline head script (G1-c "flatearly"): runs during HTML parse, before the page module. Starts the worker, fetches
// asset G in parallel so the worker's exact read (the product selector) and the page grammar find it in the HTTP
// cache, and opens the paint cache, so none of it waits for the page bundle.
import * as features from "../features";
import { openCacheDb } from "../cache";

declare const __LUWU_HL_LOADER_WORKER_URL__: string;
declare const __LUWU_HL_LOADER_ASSET_URL__: string;

export interface Boot {
  readonly worker: Worker;
  /** Worker messages that arrived before the page module took over. */
  readonly queue: unknown[];
  readonly db: Promise<IDBDatabase | null> | null;
  readonly startedAt: number;
}

const worker = new Worker(__LUWU_HL_LOADER_WORKER_URL__, { type: "module", name: "luwu-lexical" });
const queue: unknown[] = [];
worker.onmessage = (event: MessageEvent) => { queue.push(event.data); };
fetch(__LUWU_HL_LOADER_ASSET_URL__, { credentials: "same-origin" }).then(r => r.arrayBuffer()).catch(() => {});
// The static prerender is HTML; with the knob off (or another document) it must not show colours.
if (features.benchKnobs && /[?&](prerender=0|doc=)/.test(location.search)) document.documentElement.setAttribute("data-lw-noprerender", "");
const boot: Boot = { worker, queue, db: features.persistedCache ? openCacheDb() : null, startedAt: performance.now() };
(globalThis as unknown as { __luwuBoot: Boot }).__luwuBoot = boot;
