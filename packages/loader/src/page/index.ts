// The page function: ED's highlighter on the worker the head script started, under the product supervisor
// (src/product, verbatim: deadline, S4 codes, one worker per attempt), with LOAD's paint seeds (prerender, persisted
// cache) and their identity gate. The page creates, shows, hides and destroys its views; each view's extension names
// its target and asset, a target's grammar loads in its asset's worker on the first view that opens it, and an asset
// other than the first gets its own worker and supervisor on the first view that names it. A lazy target runs on the
// first asset's worker whatever asset its view names, so the lazy file is fetched and compiled once per page.
import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { controllerOf, Highlighter, type Controller } from "@luwu/highlight-codemirror/extension";
import { makeTaskQueue } from "@luwu/highlight-codemirror/schedule";
import type { AssetPin } from "@luwu/highlight-provider/artifact";
import { createLexicalWorkerSupervisor, type LexicalSupervisorScheduler, type LexicalWorkerHandle } from "../product/worker/supervisor";
import { newCacheStats, openCacheDb, readCache, writeCache, type CacheStats } from "../cache";
import * as features from "../features";
import { workerIdentity } from "../identity";
import type { Tier, WorkerStats } from "../protocol";
import { recordParts, seedLines, type PrerenderSeed } from "../seed";
import { readStaticBlock } from "../staticBlock";
import type { Boot } from "./head";

/** One asset G as the build gives it to the page: its worker, its pin and the S4 identity its supervisor sends. */
interface PageAsset {
  readonly name: string;
  readonly identity: string;
  readonly targets: readonly string[];
  readonly workerUrl: string;
  readonly assetUrl: string;
  readonly pin: AssetPin;
  readonly s4: { javascript: { assetId: string; decodedBytes: number }; oniguruma: { assetId: string; decodedBytes: number; sha256: string } };
}

declare const __LUWU_HL_LOADER_ASSETS__: readonly PageAsset[];
declare const __LUWU_HL_LOADER_S4_DEADLINE_MS__: number;
declare const __LUWU_HL_LOADER_TARGET__: string;

/** The lazy file as the build gives it to the page: the first worker fetches it; its targets' seeds carry its identity. */
interface PageLazy {
  readonly url: string;
  readonly sha256: string;
  readonly identity: string;
  readonly targets: readonly string[];
}
declare const __LUWU_HL_LOADER_LAZY__: PageLazy | null;

// Read once: a define is inlined at every use, and this one carries every asset's pin.
const ASSETS: readonly PageAsset[] = __LUWU_HL_LOADER_ASSETS__;
const FIRST = ASSETS[0]!;
const LAZY: PageLazy | null = __LUWU_HL_LOADER_LAZY__;
const LAZY_TARGETS: ReadonlySet<string> = new Set(LAZY?.targets ?? []);

const assetNamed = (name: string): PageAsset => {
  const found = ASSETS.find(a => a.name === name);
  if (found === undefined) throw new Error(`HL_NO_ASSET: the build has no asset ${name}; use ${ASSETS.map(a => a.name).join(" or ")}`);
  return found;
};

/** A build identity: asset G (grammars and scanner plan), TM's build, the role classifier, the role stylesheet; the first asset's by default. */
export const buildIdentity = (asset: string = FIRST.name): string => assetNamed(asset).identity;
/** The identity a view's colours come from: the lazy file's for a lazy target, else its asset's. */
const colourIdentity = (target: string, asset: string): string => (LAZY_TARGETS.has(target) ? LAZY!.identity : buildIdentity(asset));
/** The identity an asset's worker reports: the first one's names the lazy file too, whose targets it serves. */
const reportedBy = (asset: PageAsset): string => (asset === FIRST && LAZY !== null ? workerIdentity(asset.identity, LAZY.sha256) : asset.identity);
/** A seed's identity: the build's and the target's, since one text colours differently per grammar. */
export const seedIdentity = (target: string, asset: string = FIRST.name): string => `${colourIdentity(target, asset)}#${target}`;

export type { PrerenderSeed };

export interface HighlighterPageOptions {
  /** The host's active-time clock for the start-up deadline, called detached; time the page is frozen does not count. */
  readonly clock: LexicalSupervisorScheduler;
  /** The head script's boot (default: the one it left on globalThis). */
  readonly boot?: Boot;
  /** A worker the page started itself (from the build's workerUrl), instead of the head script's; the paint cache then opens here. */
  readonly worker?: Worker;
  /** Guessed colours (default true); change with setGuess. */
  readonly guess?: boolean;
  /** Roles the theme in use draws as plain text (see HighlighterOptions.plainRoles); change with setPlainRoles. */
  readonly plainRoles?: readonly number[];
  /** Read and write the paint cache (default true); it is never opened when the head script was built without it. */
  readonly paintCache?: boolean;
  /** The page engine (split topology) when the page is not cross-origin isolated (default true). */
  readonly pageEngine?: boolean;
}

export type HighlighterState = "starting" | "ready" | "failed";

export interface HighlighterStatus {
  readonly state: HighlighterState;
  /** The failure code once failed (an S4 start-up code, or ED_ENGINE_INIT), else null. */
  readonly failure: string | null;
  readonly provider: "javascript" | "oniguruma" | null;
  /** Why the start-up left the JavaScript provider, or null. */
  readonly fallback: string | null;
  /** The scanner tier serving long lines and the rest: the minimal core first, the full tier once loaded. */
  readonly tier: Tier;
}

export interface SeedOptions {
  /** The build's prerender of this text: its seed, or its static block markup (whole block or inner), e.g. read back from the page. */
  readonly prerender?: PrerenderSeed | string | null;
  /** Read the paint cache when the prerender does not apply, and write this view's settled versions to it (default true). */
  readonly paintCache?: boolean;
}

/** Where a view's first colours came from, and how many lines they covered. */
export interface SeedOutcome { readonly kind: "prerender" | "cache" | "none"; readonly lines: number }
const NO_SEED: SeedOutcome = Object.freeze({ kind: "none", lines: 0 });

export interface PageStats {
  /** The page's paint cache, shared by every asset. */
  readonly cache: CacheStats;
  readyAt: number;
  firstEngineBatchAt: number;
  firstEngineBatchTier: Tier | "";
  fullTierAt: number;
  /** The worker's identity once ready; seeds are dropped when it differs from its asset's build identity. */
  workerIdentity: string;
  seedsDroppedOnIdentity: number;
}

/** One asset's worker on the page: its start-up, its counters and the highlighter of the views that name it. */
export interface AssetWorker {
  readonly asset: string;
  readonly status: HighlighterStatus;
  readonly failure: string | null;
  onStatus(listener: (status: HighlighterStatus) => void): () => void;
  /** The worker's counters, on request. */
  workerStats(): Promise<WorkerStats>;
  readonly stats: PageStats;
  readonly highlighter: Highlighter;
  /** Resolves when the page engine's grammar of the first target is attached, or at once without one. */
  readonly pageReady: () => Promise<void> | null;
  readonly worker: Worker;
}

/** The page's highlighting; its AssetWorker members are the first asset's, whose worker the head script started. */
export interface HighlighterPage extends AssetWorker {
  /**
   * The extension for views of a target ("luwu", "luau"; default the build's defaultTarget, or the asset's main
   * grammar when it lacks that one) coloured from an asset (default the first); the same object for the same pair.
   * Throws HL_NO_TARGET for a target neither that asset nor the lazy file serves.
   */
  extension(target?: string, asset?: string): Extension;
  /**
   * Colours a new view before the engine answers: the prerender when it is of this text, target and asset, else the
   * paint cache when it wins the race with the engine's first batch. With the paint cache on, the view's settled
   * versions are then written to it, and no other view's. A view moved to another target or asset keeps its colours
   * until the new engine's arrive or the new target refuses it; seed it again to write the new ones to the paint cache.
   */
  seed(view: EditorView, options?: SeedOptions): Promise<SeedOutcome>;
  readonly guess: boolean;
  setGuess(on: boolean): void;
  setPlainRoles(roles: readonly number[]): void;
  /** A hidden view asks the worker for nothing until shown again. */
  setVisible(view: EditorView, visible: boolean): void;
  /** Called with each version the worker settled for this view's document, and for no other. */
  onSettled(view: EditorView, listener: (version: number) => void): () => void;
  /** The assets the build carries, the first one first. */
  readonly assets: readonly string[];
  /** An asset's worker, or null until a view first names that asset. */
  assetWorker(asset: string): AssetWorker | null;
  /**
   * Fetches and compiles the lazy targets' file in the first asset's worker now, as a view of a lazy target would.
   * Resolves once they are served; rejects with the worker's HL_ code when this attempt's fetch failed, and a later call
   * tries again. Rejects with the start-up's code once the first worker failed to start, and with HL_NO_LAZY when the
   * build has no lazy assets.
   */
  prefetch(): Promise<void>;
}

// Debounced: while typing, each settled version would otherwise become a record of a text nobody reopens.
const CACHE_WRITE_IDLE_MS = 1000;
// The record grows with the document, so it is gathered in short tasks that an edit abandons.
const CACHE_SLICE_MS = 4;

/** A prerender's lines when it is of this build identity, target and text, else null. Markup without identity or target is taken as this build's and this view's. */
function prerenderLines(prerender: PrerenderSeed | string, identity: string, target: string, text: string): Uint32Array[] | null {
  if (typeof prerender !== "string") return prerender.identity === `${identity}#${target}` && prerender.text === text ? seedLines(prerender) : null;
  const read = readStaticBlock(prerender);
  if (read === null || read.text !== text) return null;
  if ((read.identity !== null && read.identity !== identity) || (read.target !== null && read.target !== target)) return null;
  return read.lines;
}

interface Started { readonly asset: PageAsset; readonly view: AssetWorker }

export function createHighlighterPage(options: HighlighterPageOptions): HighlighterPage {
  const cacheOn = features.persistedCache && options.paintCache !== false;
  const boot: Boot | undefined = options.worker !== undefined
    ? { worker: options.worker, queue: [], db: cacheOn ? openCacheDb() : null, startedAt: performance.now() }
    : options.boot ?? (globalThis as unknown as { __luwuBoot?: Boot }).__luwuBoot;
  if (boot === undefined) throw new Error("HL_BOOT_MISSING: no worker option and no head script boot");
  const db = cacheOn ? boot.db : null;
  const cache = newCacheStats();
  let guess = options.guess ?? true;
  let plainRoles = options.plainRoles;
  const started = new Map<string, Started>();
  const byHighlighter = new Map<Highlighter, Started>();
  /** The first worker's lazy file, resolved once it is served: it stays served. */
  let markServed!: () => void;
  const lazyFile = new Promise<void>(r => { markServed = r; });
  /** The prefetch in flight and its attempt, which only the worker's answer to that attempt settles; null when none is. */
  let lazyServed: Promise<void> | null = null;
  let lazyWaiting: { attempt: number; resolve(): void; reject(e: Error): void } | null = null;
  let attempts = 0;
  const lazyFailed = (e: Error): void => { const w = lazyWaiting; lazyWaiting = null; lazyServed = null; w?.reject(e); };

  function start(asset: PageAsset, worker: Worker, fromHead: boolean): Started {
    const stats: PageStats = { cache, readyAt: -1, firstEngineBatchAt: -1, firstEngineBatchTier: "", fullTierAt: -1, workerIdentity: "", seedsDroppedOnIdentity: 0 };
    let status: HighlighterStatus = { state: "starting", failure: null, provider: null, fallback: null, tier: "core" };
    const statusListeners = new Set<(s: HighlighterStatus) => void>();
    const setStatus = (patch: Partial<HighlighterStatus>): void => {
      if (status.state === "failed" && patch.state !== undefined) return;
      status = { ...status, ...patch };
      for (const l of statusListeners) l(status);
    };
    const fail = (code: string): void => setStatus({ state: "failed", failure: code });
    const statsWaiters: ((s: WorkerStats) => void)[] = [];

    // S4 responses (`type`) belong to the supervisor; these are the engine's and LOAD's messages.
    function onWorkerMessage(m: { t?: string; [k: string]: unknown }): void {
      switch (m.t) {
        case "ready":
          stats.readyAt = performance.now();
          stats.workerIdentity = String(m["identity"]);
          if (stats.workerIdentity !== reportedBy(asset)) for (const c of highlighter.controllers) stats.seedsDroppedOnIdentity += c.dropSeeds();
          setStatus({ state: "ready" });
          return;
        case "tier": stats.fullTierAt = performance.now(); setStatus({ tier: "full" }); return;
        case "stats": for (const w of statsWaiters.splice(0)) w(m["stats"] as WorkerStats); return;
        case "batch": if (stats.firstEngineBatchAt < 0) { stats.firstEngineBatchAt = performance.now(); stats.firstEngineBatchTier = status.tier; } return;
        case "error": if (m["docId"] === null && m["code"] === "ED_ENGINE_INIT") fail("ED_ENGINE_INIT"); return;
        case "lazy":
          // Views refused while the file could not be had open again now.
          if (m["ok"] === true) { markServed(); lazyServed = lazyFile; lazyWaiting?.resolve(); lazyWaiting = null; highlighter.retry(); return; }
          if (lazyWaiting !== null && (m["attempts"] as unknown[] | undefined)?.includes(lazyWaiting.attempt)) lazyFailed(new Error(String(m["code"])));
          return;
      }
    }
    if (fromHead && options.worker === undefined) worker.onmessage = null;
    worker.addEventListener("message", (e: MessageEvent) => onWorkerMessage(e.data ?? {}));
    if (fromHead) for (const m of boot!.queue.splice(0)) onWorkerMessage(m as never);

    // The first attempt adopts the worker already started; a retry would get a new one.
    let adopted = false;
    const supervisor = createLexicalWorkerSupervisor({
      createWorker: () => {
        if (!adopted) { adopted = true; return worker as unknown as LexicalWorkerHandle; }
        return new Worker(asset.workerUrl, { type: "module", name: "luwu-lexical" }) as unknown as LexicalWorkerHandle;
      },
      scheduler: options.clock,
      deadlineMilliseconds: __LUWU_HL_LOADER_S4_DEADLINE_MS__,
      assets: asset.s4,
    });
    supervisor.start().then(
      ready => setStatus({ provider: ready.provider, fallback: ready.fallback }),
      (failure: { code?: string }) => fail(failure?.code ?? "S4_WORKER_FAILED"),
    );

    // The page grammar of a target loads after the next paint, so it never competes with the first one.
    let pageReady: Promise<void> | null = null;
    const pageGrammar = (target: string) => {
      const lazyTarget = LAZY_TARGETS.has(target);
      const p = new Promise<void>(r => requestAnimationFrame(() => setTimeout(r, 0)))
        // A lazy target's file is read once the first worker has it, through any trigger, so the page's read is an HTTP
        // cache hit and the page never asks for it.
        .then(() => (lazyTarget ? lazyFile : undefined))
        .then(() => import("./pageGrammar"))
        .then(m => (lazyTarget ? m.loadLazyPageGrammar(asset.assetUrl, asset.pin, LAZY!.url, LAZY!.sha256, target) : m.loadPageGrammar(asset.assetUrl, asset.pin, target)));
      pageReady ??= p.then(() => undefined, () => undefined);
      return p;
    };
    const highlighter = new Highlighter({
      worker,
      guess,
      ...(plainRoles === undefined ? {} : { plainRoles }),
      ...(options.pageEngine === false ? {} : { pageGrammar }),
    });
    const view: AssetWorker = {
      asset: asset.name,
      get status() { return status; },
      get failure() { return status.failure; },
      onStatus(listener) { statusListeners.add(listener); return () => { statusListeners.delete(listener); }; },
      workerStats: () => new Promise(resolve => { statsWaiters.push(resolve); worker.postMessage({ t: "stats" }); }),
      stats,
      highlighter,
      pageReady: () => pageReady,
      worker,
    };
    const entry = { asset, view };
    started.set(asset.name, entry);
    byHighlighter.set(highlighter, entry);
    return entry;
  }

  const first = start(FIRST, boot.worker, true);

  function prefetch(): Promise<void> {
    if (LAZY === null) return Promise.reject(new Error("HL_NO_LAZY: the build has no lazy assets"));
    const failure = first.view.status.failure;
    if (failure !== null) return Promise.reject(new Error(failure));
    return (lazyServed ??= new Promise<void>((resolve, reject) => {
      lazyWaiting = { attempt: ++attempts, resolve, reject };
      first.view.worker.postMessage({ t: "prefetch", attempt: attempts });
    }));
  }
  // The first worker's failed start-up answers the prefetch waiting on it.
  first.view.onStatus(s => { if (s.failure !== null) lazyFailed(new Error(s.failure)); });
  const startedNamed = (name: string): Started =>
    started.get(name) ?? start(assetNamed(name), new Worker(assetNamed(name).workerUrl, { type: "module", name: "luwu-lexical" }), false);

  const nextCacheTask = makeTaskQueue("background");
  const enrolled = new WeakSet<Controller>();
  function writeWhenQuiet(ctl: Controller, identity: string, version: number, timers: { t?: ReturnType<typeof setTimeout> }): void {
    clearTimeout(timers.t);
    timers.t = setTimeout(() => {
      const store = ctl.store;
      if (version !== store.version || !ctl.idle() || db === null) return;
      const text = ctl.view.state.doc.toString();
      const parts = recordParts(store.pairs, text);
      const step = (): void => {
        if (version !== store.version) return;
        const end = performance.now() + CACHE_SLICE_MS;
        let r = parts.next();
        while (!r.done && performance.now() < end) r = parts.next();
        if (!r.done) { nextCacheTask(step); return; }
        const { prefix, pairs, hash } = r.value;
        nextCacheTask(() => {
          if (version !== store.version) return;
          void writeCache(db, { identity, lineCount: store.lineCount, prefix, pairs, text, savedAt: Date.now() }, cache, hash);
        });
      };
      step();
    }, CACHE_WRITE_IDLE_MS);
  }

  const need = (view: EditorView): [Controller, Started] => {
    const ctl = controllerOf(view);
    const owner = ctl === undefined ? undefined : byHighlighter.get(ctl.highlighter);
    if (ctl === undefined || owner === undefined) throw new Error("HL_VIEW_UNKNOWN: the view has no extension from this highlighter page");
    return [ctl, owner];
  };

  return {
    extension: (target, name = FIRST.name) => {
      const lazy = target !== undefined && LAZY_TARGETS.has(target);
      const named = lazy ? FIRST : assetNamed(name);
      // Refused here, a target no asset serves starts no worker and fetches nothing.
      if (target !== undefined && !lazy && !named.targets.includes(target)) {
        throw new Error(`HL_NO_TARGET: no grammar for ${target} on ${named.name}; use ${[...named.targets, ...LAZY_TARGETS].join(" or ")}`);
      }
      const { asset, view } = lazy ? first : startedNamed(name);
      const chosen = target ?? (asset.targets.includes(__LUWU_HL_LOADER_TARGET__) ? __LUWU_HL_LOADER_TARGET__ : asset.targets[0]!);
      return view.highlighter.extension(chosen);
    },
    async seed(view, seedOptions = {}) {
      const [ctl, { asset, view: owner }] = need(view);
      const base = colourIdentity(ctl.target, asset.name);
      const identity = `${base}#${ctl.target}`;
      const text = view.state.doc.toString();
      const prerender = seedOptions.prerender ?? null;
      const useCache = db !== null && seedOptions.paintCache !== false;
      if (useCache && !enrolled.has(ctl)) {
        enrolled.add(ctl);
        const timers = {};
        ctl.onSettled(version => writeWhenQuiet(ctl, identity, version, timers));
      }
      if (owner.stats.workerIdentity !== "" && owner.stats.workerIdentity !== reportedBy(asset)) return NO_SEED;
      if (prerender !== null && features.prerender) {
        const lines = prerenderLines(prerender, base, ctl.target, text);
        if (lines !== null) return { kind: "prerender", lines: ctl.seed(lines) };
      }
      if (!useCache) return NO_SEED;
      const record = await readCache(db, identity, text, cache);
      if (record === null) return NO_SEED;
      // Never over engine colours, and never after the engine has painted: only a cache that wins the race is a hit.
      if (ctl.batchesApplied === 0 && ctl.store.version === 0 && record.lineCount === ctl.store.lineCount && controllerOf(view) === ctl) {
        cache.hits++;
        return { kind: "cache", lines: ctl.seed(seedLines(record)) };
      }
      cache.late++;
      return NO_SEED;
    },
    get guess() { return guess; },
    setGuess(on) {
      guess = on;
      for (const { view } of started.values()) view.highlighter.setGuess(on);
    },
    setPlainRoles(roles) {
      plainRoles = roles;
      for (const { view } of started.values()) view.highlighter.setPlainRoles(roles);
    },
    setVisible: (view, visible) => need(view)[0].setVisible(visible),
    onSettled: (view, listener) => need(view)[0].onSettled(listener),
    assets: ASSETS.map(a => a.name),
    assetWorker: name => started.get(assetNamed(name).name)?.view ?? null,
    prefetch,
    asset: first.view.asset,
    get status() { return first.view.status; },
    get failure() { return first.view.failure; },
    onStatus: listener => first.view.onStatus(listener),
    workerStats: () => first.view.workerStats(),
    stats: first.view.stats,
    highlighter: first.view.highlighter,
    pageReady: () => first.view.pageReady(),
    worker: first.view.worker,
  };
}
