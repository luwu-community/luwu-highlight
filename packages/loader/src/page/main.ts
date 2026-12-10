// Page module of the assembled demo site: one view on the page function (index.ts), seeded from the build's
// prerender or the paint cache, with the scoreboard knobs and the hooks the checks drive (window.__luwuLoader).
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { controllerOf } from "@luwu/highlight-codemirror/extension";
import { createHooks } from "@luwu/highlight-codemirror/hooks";
import * as features from "../features";
import type { WorkerStats } from "../protocol";
import type { Boot } from "./head";
import { buildIdentity, createHighlighterPage, type PrerenderSeed, type SeedOutcome } from "./index";
import { readKnobs } from "./knobs";

declare const __LUWU_HL_LOADER_TARGET__: string;

const boot = (globalThis as unknown as { __luwuBoot?: Boot }).__luwuBoot;
if (boot === undefined) throw new Error("HL_BOOT_MISSING");
const prerender = JSON.parse(document.getElementById("lw-seed")?.textContent ?? "null") as PrerenderSeed | null;
if (prerender === null) throw new Error("HL_SEED_MISSING");
const knobs = readKnobs(location.search);

// Bench knobs reach the worker before the supervisor's initialize, which reads them.
boot.worker.postMessage({ t: "config", knobs: { tier: knobs.tier, switchAtCall: knobs.switchAtCall } });
const hl = createHighlighterPage({ boot, clock: globalThis, guess: knobs.guess, paintCache: knobs.cache });

const stats = {
  get cache() { return hl.stats.cache; },
  seed: { kind: "none", lines: 0 } as SeedOutcome,
  get readyAt() { return hl.stats.readyAt; },
  get firstEngineBatchAt() { return hl.stats.firstEngineBatchAt; },
  get firstEngineBatchTier() { return hl.stats.firstEngineBatchTier; },
  get fullTierAt() { return hl.stats.fullTierAt; },
  settledAt: -1,
  get failed() { return hl.failure ?? ""; },
  failedDetail: "",
  identity: { page: buildIdentity(), get worker() { return hl.stats.workerIdentity; } },
  worker: null as WorkerStats | null,
};
let view: EditorView;
const ctl = () => controllerOf(view)!;
const state = {
  get version() { return ctl().store.version; },
  /** ED's quiet: settled at this version, no weak lines, and no view refresh still queued (the DOM is current). */
  get settled() { return controllerOf(view)?.idle() ?? false; },
  get lineCount() { return ctl().store.lineCount; },
};
hl.onStatus(s => {
  if (s.state === "failed") document.documentElement.dataset["lwState"] = "failed";
});
boot.worker.addEventListener("message", (e: MessageEvent) => {
  if ((e.data as { t?: string } | null)?.t === "batch" && hl.status.state !== "failed") document.documentElement.dataset["lwState"] ??= "painting";
});

async function documentText(): Promise<string> {
  const name = knobs.benchDoc;
  if (name === null) return prerender!.text;
  const response = await fetch(`/__docs/${encodeURIComponent(name)}`);
  return response.text();
}

async function main(): Promise<void> {
  const text = await documentText();
  const highlighting = hl.extension(__LUWU_HL_LOADER_TARGET__);
  const hooks = features.benchKnobs ? createHooks({ lineHeight: 20, workerReady: () => hl.status.state === "ready", pageReady: hl.pageReady }) : null;
  const extensions: Extension[] = hooks ? [highlighting, hooks.probe] : [highlighting];
  document.getElementById("lw-static")?.remove();
  view = new EditorView({ parent: document.getElementById("editor")!, state: EditorState.create({ doc: text, extensions }) });
  hooks?.install(view, extensions);
  hl.onSettled(view, () => { stats.settledAt = performance.now(); });
  stats.seed = await hl.seed(view, { prerender: knobs.prerender ? prerender : null });
}

(globalThis as unknown as { __luwuLoader: unknown }).__luwuLoader = {
  stats: new Proxy(stats, { get: (t, k) => (k === "seed" ? { ...t.seed, droppedOnEdit: controllerOf(view)?.stats.seedDroppedOnEdit ?? 0, droppedOnIdentity: hl.stats.seedsDroppedOnIdentity } : t[k as keyof typeof t]) }),
  state,
  status: () => hl.status,
  requestWorkerStats: () => { void hl.workerStats().then(s => { stats.worker = s; }); },
  /** Every line's C2 spans as painted (null: no colours yet), for the exactness check. */
  lineSpans: () => ctl().store.pairs.map(s => (s === null ? null : Array.from(s))),
  view: () => view,
  page: hl,
};
void main();
