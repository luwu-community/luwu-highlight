// Flat worker chunk entry of the assembled site:
//  - S4 start-up: the page's supervisor sends one `initialize`; the product selector (src/product, verbatim) picks
//    the provider, reads asset G with its exact checks and runs the canary. The JavaScript leaf is the minimal exact
//    core; a fallback-eligible failure restarts selection here with the Oniguruma leaf (lazy chunk), so the page
//    keeps one worker. Exactly one S4 response is posted, before any other message.
//  - Engine: ENG's DocumentEngine on TM's core interpreter over the staged lib, hosted by ED's worker host
//    (SharedArrayBuffer replies), one per target: asset G carries every grammar it was built from (the luwu
//    asset carries Luau for fenced code), so a target is a scope of the same registry, loaded on its first open.
//    Lines of longChars or more wait at the engine's line gate for the full tier.
//  - After the first batch: PROV's full provider (accelerator chunk, canaried) and TM's full interpreter (tm-full
//    chunk: intra-line incremental and fast-forward) load lazily. Neither lazy chunk imports the entry.
//  - Lazy targets (the first asset's worker only): a target outside asset G loads the lazy file once, on its first
//    open or a prefetch; each asset in it gets its own registry and tiers, read by its own pin on the provider
//    selection already made. Its full tier follows the main one's canary. A failed fetch is forgotten, so the next
//    open or prefetch fetches again.
import * as features from "../features";
import type { Knobs, ProviderKind, Tier, WorkerStats } from "../protocol";
import { INITIAL, Registry, createCoreLib, isEngineInitFailure, supplyGrammars } from "../assembly";
import { StagedLib, asCanaryProvider, type OnigLibLike } from "../tiers";
import { currentLuwuCanary, probeLexicalProvider } from "./canary";
import { createLexicalSelector, type LexicalSelectorDependencies } from "../product/selector";
import { parseLexicalWorkerRequest, type LexicalWorkerIdentity, type LexicalWorkerOutcome, type LexicalWorkerRequest } from "../product/worker/protocol";
import { isOwnedLexicalFailure } from "../product/failure";
import { createAssetAuthority } from "../product/authority";
import { readExactAsset } from "../product/assetReader";
import { assetGrammars, type AssetPin } from "@luwu/highlight-provider/artifact";
import { ASSET_G_PIN } from "@luwu/highlight-provider/assetGPin";
import { DocumentEngine } from "@luwu/highlight-engine/engine";
import { adaptTextmateGrammar } from "@luwu/highlight-engine/textmateAdapter";
import { startWorkerHost, type HostScope } from "@luwu/highlight-codemirror/workerHost";
import { hostDocumentEngines } from "@luwu/highlight-codemirror/engineHost";
import { TM_VENDOR } from "./generated/tmVendor";
import type { FullMethods } from "./tmFull";
import { workerIdentity } from "../identity";
import { readLazyFile } from "../lazyFile";

declare const __LUWU_HL_LOADER_IDENTITY__: string;
declare const __LUWU_HL_ACCEL_FILE__: string;
declare const __LUWU_HL_ONIG_FILE__: string;
declare const __LUWU_HL_TMFULL_FILE__: string;
declare const __LUWU_HL_ASSET_PATH__: string;
declare const __LUWU_HL_WASM_PATH__: string;
declare const __LUWU_HL_LAZY_PATH__: string;
declare const __LUWU_HL_LAZY_SHA256__: string;
declare const __LUWU_HL_LAZY_DEADLINE_MS__: number;

interface WorkerScope {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  readonly location: { readonly origin: string };
}
const scope = globalThis as unknown as WorkerScope;
const now = () => performance.now();
const post = (message: unknown, transfer: Transferable[] = []) => scope.postMessage(message, transfer);
// The supervisor fails a worker that posts anything before its one S4 response, so LOAD messages wait for it.
let s4Answered = false;
const held: unknown[] = [];
const postLoader = (message: unknown) => { if (s4Answered) post(message); else held.push(message); };

const timings: Record<string, number> = { start: now() };
let knobs: Knobs = { tier: features.stagedCore ? "staged" : "full", switchAtCall: -1 };
let assetBytes: Uint8Array | null = null;

/** An asset G the worker serves: its registry over its scanner tiers, and what its full tier is made from. */
interface Served {
  readonly staged: StagedLib;
  readonly registry: any;
  /** Null when the full tier cannot be made (the Oniguruma provider). */
  readonly bytes: Uint8Array | null;
  /** Undefined for the worker's own asset, whose pin is compiled in. */
  readonly pin: AssetPin | undefined;
  full: "idle" | "loading" | "ready" | "failed";
  fullPromise: Promise<boolean> | null;
}
let main: Served | null = null;
/** Every served scope's asset: one lookup per target's first open. */
const servedBy = new Map<string, Served>();
/** Every served asset once, the worker's own first. */
const served: Served[] = [];
/** Loaded grammars by scope name; the main one is loaded during start-up. */
const grammars = new Map<string, any>();
let provider: ProviderKind = "javascript";
let fallback: string | null = null;
let coreCanary = "pending";
let acceleratorCanary = "not-run";
let tmFull: "core" | "loading" | "full" | "failed" = "core";
const engines: DocumentEngine[] = [];
let firstBatch = false;
let mainScope = "";

async function loadLazy<T>(file: string): Promise<T> {
  return (await import(/* @vite-ignore */ new URL(file, import.meta.url).href)) as T;
}

// S4 selection

/** The scanner lib selection settled on, and asset G's grammars (the main one first). */
interface Picked { readonly lib: OnigLibLike; readonly raws: readonly any[]; readonly kind: ProviderKind }
let picked: Picked | null = null;
const absolute = (path: string) => new URL(path, scope.location.origin).href;

/** Asset G for the Oniguruma leaf when the JavaScript attempt never read it: exact read, then the SHA-256 pin. */
async function readPinnedAsset(req: LexicalWorkerRequest): Promise<Uint8Array> {
  const authority = createAssetAuthority({ ...req.assets.javascript, url: absolute(__LUWU_HL_ASSET_PATH__), mediaType: "application/json" }, scope.location.origin);
  const bytes = await readExactAsset(authority, { fetch: fetch.bind(globalThis) }, new AbortController().signal, req.assetCacheMode);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") !== ASSET_G_PIN.sha256) throw new Error("S4_DIGEST_MISMATCH");
  return bytes;
}

function selectorDeps(req: LexicalWorkerRequest): LexicalSelectorDependencies {
  return {
    origin: scope.location.origin, fetch: fetch.bind(globalThis), RegExp, crypto, webAssembly: WebAssembly, canary: currentLuwuCanary, assets: req.assets,
    branches: {
      javascript: async () => ({
        assetUrl: absolute(__LUWU_HL_ASSET_PATH__),
        loadProvider: async () => ({
          isEngineInitFailure,
          createProviderFactory: () => ({
            async create({ artifactBytes }) {
              assetBytes = artifactBytes;
              const core = await createCoreLib(artifactBytes, features.overlapDigest);
              timings["coreCreated"] = now();
              const lib = core.lib as OnigLibLike;
              picked = { lib, raws: core.grammars, kind: "javascript" };
              return { identity: core.identity, createOnigScanner: (s: readonly string[]) => lib.createOnigScanner([...s]), createOnigString: (c: string) => lib.createOnigString(c), dispose() {} } as any;
            },
          }),
        }),
      }),
      oniguruma: async () => ({
        assetUrl: absolute(__LUWU_HL_WASM_PATH__),
        loadProvider: async () => {
          const mod = await loadLazy<{ createOnigurumaProviderFactory(): { create(input: any): Promise<any> } }>(__LUWU_HL_ONIG_FILE__);
          return {
            createProviderFactory: () => ({
              async create(input: any) {
                // An engine-init failure happens after the pin passed, so bytes the JavaScript leaf read are trusted.
                const bytes = assetBytes ?? await readPinnedAsset(req);
                const p = await mod.createOnigurumaProviderFactory().create(input);
                picked = { lib: p, raws: assetGrammars(JSON.parse(new TextDecoder().decode(bytes))), kind: "oniguruma" };
                return p;
              },
            }),
          };
        },
      }),
    },
  };
}

/** Runs the product selector; a restart-with-oniguruma outcome is served here by a second, forced selection. */
async function select(req: LexicalWorkerRequest): Promise<void> {
  const first = await createLexicalSelector(selectorDeps(req)).select(req.policy, req.assetCacheMode);
  if (first.kind === "restart-with-oniguruma") {
    fallback = first.code;
    const second = await createLexicalSelector(selectorDeps(req)).select("force-oniguruma", req.assetCacheMode);
    if (second.kind !== "ready") throw new Error("S4_PROVIDER_INIT");
  }
  if (picked === null) throw new Error("S4_PROVIDER_INIT");
  provider = picked.kind;
  coreCanary = "passed";
  timings["canary"] = now();
  main = serve(picked.lib, picked.raws, provider === "javascript" ? assetBytes : null, undefined);
  mainScope = picked.raws[0].scopeName;
  await loadScope(mainScope);
  timings["grammar"] = now();
  if (knobs.tier === "full" || knobs.switchAtCall >= 0) await ensureFull(main);
}

/** Serves an asset's grammars from a scanner lib; long lines wait for its full tier unless the provider has none. */
function serve(lib: OnigLibLike, raws: readonly any[], bytes: Uint8Array | null, pin: AssetPin | undefined): Served {
  // Bench knob tier=core: this tier serves every line, long ones included.
  const staged = new StagedLib(lib, bytes !== null ? features.longLineChars : Infinity, knobs.switchAtCall);
  const registry = new Registry({ onigLib: Promise.resolve(staged), loadGrammar: supplyGrammars(raws) } as any);
  const s: Served = { staged, registry, bytes, pin, full: "idle", fullPromise: null };
  served.push(s);
  for (const raw of raws) servedBy.set(raw.scopeName, s);
  return s;
}

let lazy: Promise<void> | null = null;
let lazyServed = false;
/** The page's prefetch attempts that joined the fetch in flight: its failure answers them. */
let asked: unknown[] = [];

/**
 * Fetches, checks and serves the lazy file's assets once; a failure is forgotten, so the next call fetches again. The
 * fetch has the start-up deadline, and a failure is always an HL_ code.
 */
function lazyAssets(): Promise<void> {
  if (__LUWU_HL_LAZY_PATH__ === "") return Promise.resolve();
  return (lazy ??= (async () => {
    await ready;
    const signal = AbortSignal.timeout(__LUWU_HL_LAZY_DEADLINE_MS__);
    // A network error, or no answer by the deadline, is a failed fetch as a bad status is.
    const cut = (): never => { throw new Error(`HL_LAZY_FETCH ${signal.aborted ? "timeout" : "network"}`); };
    const response = await fetch(absolute(__LUWU_HL_LAZY_PATH__), { credentials: "same-origin", signal }).catch(cut);
    if (!response.ok) throw new Error(`HL_LAZY_FETCH ${response.status}`);
    const entries = await readLazyFile(new Uint8Array(await response.arrayBuffer().catch(cut)), __LUWU_HL_LAZY_SHA256__);
    const javascript = provider === "javascript";
    // The core tier compiles each asset; the Oniguruma provider runs any grammar on the one lib selection made.
    const cores = await Promise.all(entries.map(async e => javascript
      ? await createCoreLib(e.bytes, features.overlapDigest, e.pin)
      : { lib: picked!.lib, grammars: assetGrammars(JSON.parse(new TextDecoder().decode(e.bytes))) }));
    const added = entries.map((e, i) => serve(cores[i]!.lib as OnigLibLike, cores[i]!.grammars, javascript ? e.bytes : null, e.pin));
    if (main!.full !== "idle") for (const s of added) void ensureFull(s);
  })().then(
    () => { lazyServed = true; asked = []; postLoader({ t: "lazy", ok: true }); },
    (cause: unknown) => {
      lazy = null;
      const message = String((cause as Error)?.message ?? cause);
      const failure = message.startsWith("HL_") ? message : `HL_LAZY_LOAD ${message}`;
      postLoader({ t: "lazy", ok: false, code: failure.split(" ")[0], attempts: asked });
      asked = [];
      throw new Error(failure);
    },
  ));
}

let s4: LexicalWorkerIdentity | null = null;
let resolveReady!: () => void, rejectReady!: (e: unknown) => void;
const ready = new Promise<void>((y, n) => { resolveReady = y; rejectReady = n; });
ready.catch(() => {});

function onInitialize(data: unknown): void {
  const req = s4 === null ? parseLexicalWorkerRequest(data) : undefined;
  if (req === undefined) return; // A duplicate or malformed initialize: the page's deadline owns it.
  s4 = Object.freeze({ epoch: req.epoch, attempt: req.attempt, request: req.request });
  const answer = (outcome: LexicalWorkerOutcome) => {
    post({ ...outcome, ...s4! });
    s4Answered = true;
    for (const m of held.splice(0)) post(m);
  };
  select(req).then(() => { answer({ type: "ready" }); resolveReady(); }, (cause: unknown) => {
    const message = cause instanceof Error ? cause.message : "";
    const code = isOwnedLexicalFailure(cause) ? cause.code : /^S4_[A-Z_]+$/.test(message) ? message as never : "S4_PROVIDER_INIT";
    answer({ type: "failed", code });
    rejectReady(cause);
  });
}

// Lazy tiers

/**
 * Loads and installs an asset's full tier once; false means its core keeps serving. The main asset's is canaried; a
 * lazy asset's, whose grammars hold no canary source, follows the main one's verdict on the same engine.
 */
function ensureFull(s: Served): Promise<boolean> {
  return (s.fullPromise ??= (async () => {
    if (s.bytes === null || (s !== main && !(await ensureFull(main!)))) { s.full = "failed"; return false; }
    s.full = "loading";
    try {
      const started = now();
      const mod = await loadLazy<{ createFullLib(asset: Uint8Array, pin?: AssetPin): Promise<OnigLibLike> }>(__LUWU_HL_ACCEL_FILE__);
      const lib = await mod.createFullLib(s.bytes, s.pin);
      if (s === main) {
        if (features.acceleratorCanary) {
          acceleratorCanary = probeLexicalProvider(asCanaryProvider(lib), currentLuwuCanary);
          if (acceleratorCanary !== "passed") { s.full = "failed"; return false; }
        } else acceleratorCanary = "skipped";
      }
      s.staged.installFull(lib);
      s.full = "ready";
      if (s !== main) return true;
      timings["accelerator"] = now() - started;
      postLoader({ t: "tier", tier: "full", canary: acceleratorCanary, at: performance.timeOrigin + now() });
      return true;
    } catch {
      if (s === main) acceleratorCanary = "load-failed";
      s.full = "failed";
      return false;
    }
  })());
}

let upgrade: ((g: object) => FullMethods) | null = null;

/** A served grammar by scope name, upgraded to the full interpreter once that has loaded. */
async function loadScope(scope: string): Promise<any> {
  let g = grammars.get(scope);
  if (g !== undefined) return g;
  const s = servedBy.get(scope);
  if (s === undefined) throw new Error(`ENG_NO_TARGET asset G has no grammar ${scope}`);
  g = await s.registry.loadGrammar(scope);
  if (g === null) throw new Error(`ENG_NO_TARGET ${scope}`);
  if (upgrade !== null) Object.assign(g, upgrade(g));
  grammars.set(scope, g);
  return g;
}

/** TM's full interpreter: intra-line incremental lexing and fast-forward for the engine. */
async function ensureTmFull(): Promise<void> {
  const main = grammars.get(mainScope);
  if (tmFull !== "core" || main === undefined) return;
  if (typeof main.tokenizeLineRecorded === "function") { tmFull = "full"; return; } // built with --tm-full
  if (__LUWU_HL_TMFULL_FILE__ === "") return;
  tmFull = "loading";
  try {
    (globalThis as Record<string, unknown>)["__hlTmVendor"] = TM_VENDOR;
    const mod = await loadLazy<{ upgradeGrammar(g: object): FullMethods; warmText(): string }>(__LUWU_HL_TMFULL_FILE__);
    upgrade = mod.upgradeGrammar;
    for (const g of grammars.values()) Object.assign(g, upgrade(g));
    for (const e of engines) e.grammarChanged();
    (globalThis as Record<string, unknown>)["__hlWarmText"] = mod.warmText();
    tmFull = "full";
    host.wake();
  } catch {
    tmFull = "failed";
  }
}

const currentTier = (): Tier => (main?.staged.hasFull ? "full" : "core");

// Engine host

const hostScope = { postMessage: (m: unknown, t: Transferable[]) => post(m, t), onmessage: null as ((e: MessageEvent) => void) | null };
const host = startWorkerHost(hostScope as unknown as HostScope, async (sink, opts) => {
  await ready;
  /** Long lines wait for their asset's full tier unless it failed or the bench knob pins the core. */
  const gate = (s: Served) => (line: string): boolean => {
    if (knobs.tier === "core" || s.full === "ready" || s.full === "failed" || !s.staged.isLong(line.length)) return true;
    void ensureFull(s).then(() => host.wake());
    return false;
  };
  const firstSink: typeof sink = (reply, transfer) => {
    sink(reply, transfer);
    if (!firstBatch && reply.t === "batch") {
      firstBatch = true;
      timings["firstBatch"] = now();
      setTimeout(() => {
        if (features.accelerate && knobs.tier === "staged" && provider === "javascript") for (const s of served) void ensureFull(s);
        void ensureTmFull();
      }, 0);
    }
  };
  // A target names its grammar by scope: "luau" is source.luau; "" is the asset's main grammar. A scope outside asset
  // G waits for the lazy file.
  const hosted = hostDocumentEngines(async (target, targetSink) => {
    const scope = target === "" ? mainScope : `source.${target}`;
    if (!servedBy.has(scope)) await lazyAssets();
    const g = adaptTextmateGrammar(await loadScope(scope), INITIAL, { identity: __LUWU_HL_LOADER_IDENTITY__ });
    const engine = new DocumentEngine(g, { sink: targetSink, postTask: null, features: { provisional: opts.provisional }, lineGate: gate(servedBy.get(scope)!) });
    engines.push(engine);
    return engine;
  }, firstSink);
  targetsOf = hosted.targets;
  return { engine: hosted, identity: workerIdentity(__LUWU_HL_LOADER_IDENTITY__, __LUWU_HL_LAZY_SHA256__) };
});
let targetsOf: () => readonly string[] = () => [];

function stats(): WorkerStats {
  const s = main?.staged.stats;
  const sum = (k: "gateRefusals" | "intraLine" | "fastForwarded") => engines.reduce((n, e) => n + e.ctx.stats[k], 0);
  return {
    tier: currentTier(), provider, coreCalls: s?.coreCalls ?? 0, fullCalls: s?.fullCalls ?? 0, longStrings: s?.longStrings ?? 0,
    firstFullCall: s?.firstFullCall ?? -1, coreCanary, acceleratorCanary, longLineWaits: sum("gateRefusals"), timings,
    fallback, tmFull, intraLine: sum("intraLine"), fastForwarded: sum("fastForwarded"), targets: [...targetsOf()], grammars: [...grammars.keys()],
    fullTiers: served.map(s => s.full),
  };
}

scope.onmessage = (event: MessageEvent) => {
  const m = event.data as { type?: unknown; t?: unknown; knobs?: Knobs; attempt?: unknown };
  if (m !== null && typeof m === "object") {
    if (m.type === "initialize") return onInitialize(m);
    if (m.t === "config") { knobs = m.knobs!; for (const s of served) s.staged.configure(knobs.switchAtCall); return; }
    // A prefetch whose file is already served answers at once; one in flight answers, by its attempt, when it settles.
    if (__LUWU_HL_LAZY_PATH__ !== "" && m.t === "prefetch") {
      if (lazyServed) postLoader({ t: "lazy", ok: true });
      else { asked.push(m.attempt); lazyAssets().catch(() => {}); }
      return;
    }
    if (m.t === "stats") { postLoader({ t: "stats", stats: stats() }); return; }
  }
  hostScope.onmessage?.(event);
};
