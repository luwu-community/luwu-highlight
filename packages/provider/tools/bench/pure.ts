// Runtime-neutral benchmark and parity logic shared by the Bun/Node command
// line (core.ts, cli.ts, trace.ts) and the browser pages (browser/page.ts).
// No node: imports here: each host supplies file access, gc and its runtime
// label through BenchHost, so the timed loops are the same code everywhere.
import * as textmate from "vscode-textmate/release/main.js";
import * as onig from "vscode-oniguruma/release/main.js";
import { toTextMateOnigLib } from "@luwu/highlight-provider/textmate-adapter";

export const EXPECTED_WASM = "76ebc1f0d87b2e7449a45ff3cd1a1546a9f05f54bdac44ee03e8a2b8348897be";
export type Engine = "onig" | "js";
export interface CorpusFile { readonly file: string; readonly text: string }
export type OnigLib = import("vscode-textmate").IOnigLib;
export interface JsFactoryModule { createSealedJsProviderFactory(): { create(input: { artifactBytes: Uint8Array }): Promise<any> } }
export interface RunOptions { corpus: string; rounds: number; label: string; parity: boolean }

export const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };

/** What a runtime provides to the shared benchmark loops. */
export interface BenchHost {
  readonly runtime: string;
  /** Called between timed passes, outside the timed window. */
  gc(): void | Promise<void>;
  /** Creates the engine's TextMate lib; timed as part of cold start. */
  makeLib(engine: Engine): Promise<OnigLib>;
  /** The (?WDS) Oniguruma oracle, for parity checks. */
  oracleLib(): Promise<OnigLib>;
  loadGrammar(lib: OnigLib): Promise<{ registry: any; grammar: any }>;
}

// ---------- engines ----------
/** Loads the pinned onig.wasm after checking its SHA-256 (hex, computed by the host). */
export async function loadOnigWasm(bytes: ArrayBuffer, sha256Hex: string) {
  if (sha256Hex !== EXPECTED_WASM) throw new Error("BENCH_WASM_IDENTITY");
  await onig.loadWASM(bytes);
}
/** Parity oracle and speed target: pinned Oniguruma with the (?WDS) prefix, no wrappers. Needs the wasm loaded. */
export function onigLib(): OnigLib {
  return {
    createOnigScanner: (sources) => onig.createOnigScanner(sources.map(s => `(?WDS)${s}`)),
    createOnigString: (s) => onig.createOnigString(s),
  };
}
export async function createJsProvider(mod: JsFactoryModule, artifactBytes: Uint8Array): Promise<any> {
  return mod.createSealedJsProviderFactory().create({ artifactBytes });
}
export const jsLibFor = (provider: any): OnigLib => toTextMateOnigLib(provider) as OnigLib;

// ---------- tokenization ----------
export async function loadGrammarFromText(lib: OnigLib, grammarText: string, grammarPath: string) {
  const raw = textmate.parseRawGrammar(grammarText, grammarPath);
  const registry = new textmate.Registry({
    onigLib: Promise.resolve(lib),
    loadGrammar: async (scope: string) => (scope === raw.scopeName ? raw : null),
  });
  const grammar = await registry.loadGrammar(raw.scopeName);
  if (grammar === null) throw new Error("BENCH_GRAMMAR");
  return { registry, grammar };
}

/** FNV-1a over (line, startIndex, scopes) so parity is a single comparable value. */
function fnv(h: number, s: string) {
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}
export function tokenizeFiles(grammar: any, files: readonly CorpusFile[], withHash: boolean) {
  let h = 2166136261, tokens = 0;
  const started = performance.now();
  for (const { text } of files) {
    let stack = textmate.INITIAL;
    for (const line of text.split(/\r?\n/)) {
      const r = grammar.tokenizeLine(line, stack, 0);
      stack = r.ruleStack;
      tokens += r.tokens.length;
      if (withHash) for (const t of r.tokens) { h = fnv(h, `${t.startIndex}:${t.scopes.join(" ")};`); }
      if (withHash) h = fnv(h, "\n");
    }
  }
  return { ms: performance.now() - started, tokens, hash: withHash ? h.toString(16) : null };
}

// ---------- modes ----------
export async function runCorpus(host: BenchHost, engine: Engine, opts: RunOptions, files: readonly CorpusFile[]) {
  const bytes = files.reduce((n, f) => n + f.text.length, 0);
  // Cold: provider/artifact validation + registry + grammar + first full pass.
  await host.gc();
  const coldStart = performance.now();
  const lib = await host.makeLib(engine);
  const libMs = performance.now() - coldStart;
  const { grammar } = await host.loadGrammar(lib);
  const first = tokenizeFiles(grammar, files, true);
  const coldMs = performance.now() - coldStart;
  const warm: number[] = [];
  for (let r = 0; r < opts.rounds; r++) { await host.gc(); warm.push(tokenizeFiles(grammar, files, false).ms); }
  let parity: null | { oracleHash: string; equal: boolean } = null;
  if (opts.parity && engine === "js") {
    const { grammar: oracle } = await host.loadGrammar(await host.oracleLib());
    const o = tokenizeFiles(oracle, files, true);
    parity = { oracleHash: o.hash!, equal: o.hash === first.hash };
  }
  return {
    kind: "corpus", label: opts.label, engine, runtime: host.runtime, corpus: opts.corpus, files: files.length, codeUnits: bytes,
    tokens: first.tokens, tokenHash: first.hash, libInitMs: +libMs.toFixed(1), coldMs: +coldMs.toFixed(1),
    warmMs: warm.map(x => +x.toFixed(1)), warmMedianMs: +median(warm).toFixed(1), parity,
  };
}

/**
 * Single-line prefixes of the longest real line, fresh rule stack each time.
 * With `minPassMs` > 0 each prefix repeats until the pass lasts that long and
 * `ms` is per repetition (for coarse browser timers); 0 times one call.
 */
export async function runLongLine(host: BenchHost, engine: Engine, opts: RunOptions, files: readonly CorpusFile[], minPassMs = 0) {
  let longest = "", source = "";
  for (const f of files) for (const l of f.text.split(/\r?\n/)) if (l.length > longest.length) { longest = l; source = f.file; }
  const { grammar } = await host.loadGrammar(await host.makeLib(engine));
  const oracle = opts.parity && engine === "js" ? (await host.loadGrammar(await host.oracleLib())).grammar : null;
  const rows: any[] = [];
  const budgetMs = 15_000;
  for (const n of [1000, 4000, 16000, 64000, longest.length]) {
    const line = longest.slice(0, n);
    await host.gc();
    let r: any, reps = 0, elapsed: number;
    const t = performance.now();
    do { r = grammar.tokenizeLine(line, textmate.INITIAL, 0); reps++; elapsed = performance.now() - t; } while (elapsed < minPassMs);
    const ms = elapsed / reps;
    let equal: boolean | null = null;
    if (oracle) {
      const o = oracle.tokenizeLine(line, textmate.INITIAL, 0);
      equal = JSON.stringify(o.tokens) === JSON.stringify(r.tokens);
    }
    rows.push({ length: line.length, ms: +ms.toFixed(minPassMs > 0 ? 3 : 1), tokens: r.tokens.length, parity: equal, ...(minPassMs > 0 ? { reps } : {}) });
    if (elapsed > budgetMs) { rows.push({ stopped: `exceeded ${budgetMs} ms budget` }); break; }
  }
  return { kind: "longline", label: opts.label, engine, runtime: host.runtime, source, rows };
}

// ---------- scanner-call trace replay ----------
export interface Trace {
  corpus: string;
  scanners: string[][];
  lines: string[];
  /** Flat [scanner, line, start, resultOffset] per call. */
  calls: Int32Array;
  /** Flat results: [index, captureCount, s0, e0, s1, e1, ...] or [-1]. */
  results: Int32Array;
}

/** Engine surface shared by the JS provider and raw vscode-oniguruma. */
export interface ReplayEngine {
  createScanner(sources: string[]): { findNextMatchSync(s: any, start: number, options?: number): any; dispose(): void };
  createString(s: string): { dispose(): void } & object;
}
/** Raw vscode-oniguruma with the (?WDS) prefix. Needs the wasm loaded. */
export function onigReplayEngine(): ReplayEngine {
  return {
    createScanner: (sources) => {
      const sc = new onig.OnigScanner(sources.map(s => `(?WDS)${s}`));
      return { findNextMatchSync: (s: any, p: number) => sc.findNextMatchSync(s, p), dispose: () => sc.dispose() };
    },
    createString: (s) => new onig.OnigString(s),
  };
}
export function jsReplayEngine(provider: any): ReplayEngine {
  return {
    createScanner: (sources) => provider.createOnigScanner(sources),
    createString: (s) => provider.createOnigString(s),
  };
}

/**
 * Replays the trace. Strings are created when their line is first used and
 * disposed when the next line starts, mirroring TextMate's per-line lifetime.
 * When `check` is set, every result is compared with the oracle.
 */
export function replay(trace: Trace, engine: ReplayEngine, check: boolean) {
  const scanners = trace.scanners.map(s => engine.createScanner(s));
  let mismatches = 0, first: string | null = null;
  let current = -1, str: any = null;
  const { calls, results } = trace;
  const t = performance.now();
  for (let i = 0; i < calls.length; i += 4) {
    const line = calls[i + 1]!;
    if (line !== current) { str?.dispose(); str = engine.createString(trace.lines[line]!); current = line; }
    const r = scanners[calls[i]!]!.findNextMatchSync(str, calls[i + 2]!, 0);
    if (check) {
      let o = calls[i + 3]!;
      const idx = results[o++]!;
      let ok = true;
      if (idx === -1) ok = r === null;
      else if (r === null || r.index !== idx || r.captureIndices.length !== results[o]) ok = false;
      else {
        const n = results[o++]!;
        for (let k = 0; k < n; k++) {
          const c = r.captureIndices[k];
          // Unmatched captures report 0xffffffff; the trace stores Int32.
          if ((c.start | 0) !== results[o++] || (c.end | 0) !== results[o++]) { ok = false; break; }
        }
      }
      if (!ok) { mismatches++; first ??= `call ${i / 4} scanner ${calls[i]} line ${line} start ${calls[i + 2]}`; }
    }
  }
  const ms = performance.now() - t;
  str?.dispose();
  for (const s of scanners) s.dispose();
  return { ms, calls: calls.length / 4, mismatches, firstMismatch: first };
}

/** One checked pass (per-call parity, also the warm-up), then `rounds` timed passes. */
export async function runReplay(host: BenchHost, engine: Engine, opts: RunOptions, trace: Trace, e: ReplayEngine) {
  const check = replay(trace, e, true);
  const times: number[] = [];
  for (let r = 0; r < opts.rounds; r++) { await host.gc(); times.push(replay(trace, e, false).ms); }
  return {
    kind: "replay", label: opts.label, engine, runtime: host.runtime, corpus: opts.corpus, calls: check.calls,
    mismatches: check.mismatches, firstMismatch: check.firstMismatch, checkedPassMs: +check.ms.toFixed(1),
    ms: times.map(x => +x.toFixed(1)), medianMs: +median(times).toFixed(1),
  };
}
