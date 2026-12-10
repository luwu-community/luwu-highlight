// Checks of the lazy file's handshake between the page function and the first worker, wired together as a browser runs
// them: the real page function in a simulated DOM (happy-dom, as test/page.ts) and the real worker entry on the same
// global scope (as test/worker.ts), messages crossing as tasks in order, and a fake network that serves the build's
// files and fails or stalls the lazy file on demand. A stalled fetch fails at its deadline and the next open recovers;
// every failure is reported with an HL_ code, once per live view's open and never by the page grammar; a prefetch
// settles on its own attempt's answer, and is refused once the first worker failed to start; the split topology's page
// grammar waits for the worker's file, so each retry costs one fetch; the build's prerender of a lazy target is taken.
// Each scenario runs in its own process, since the worker entry is one module per process.
//   bun test/handshake.ts [scenario]
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const SCENARIOS = ["deadline", "codes", "stale", "start-failed", "split-fast", "reports", "prerender"] as const;
const scratch = `${(process.env["LUWU_HL_SCRATCH"] ?? `${tmpdir()}/luwu-highlight`).replaceAll("\\", "/")}/loader/handshake-test`;
const CONTEXT = `${scratch}/context.json`;
const JSON_TEXT = "{\n  \"name\": \"luwu\",\n  \"list\": [1, true, null]\n}";
/** The lazy fetch's deadline in these checks; the build gives the worker the start-up deadline. */
const DEADLINE_MS = 300;

interface Context {
  readonly outDir: string;
  readonly defines: Record<string, string>;
  readonly identity: string;
  readonly assetUrl: string;
  readonly onig: string;
  readonly lazy: { readonly url: string; readonly sha256: string; readonly identity: string };
  readonly prerender: { readonly seed: unknown; readonly block: string; readonly identity: string } | { readonly error: string };
}

const scenario = process.argv[2];
if (scenario === undefined) {
  // The parent: one build, then each scenario in its own process.
  const { buildHighlighter } = await import("../build/index");
  const build = await buildHighlighter({ outDir: `${scratch}/out`, publicPath: "/static/hl/", scratchDir: `${scratch}/build`, clean: true, lazyAssets: ["luaurc", "json"] });
  let prerender: Context["prerender"];
  try {
    const p = build.prerender(JSON_TEXT, { target: "json" });
    prerender = { seed: p.seed, block: p.block, identity: p.seed.identity };
  } catch (e) {
    prerender = { error: String((e as Error)?.message ?? e) };
  }
  const context: Context = {
    outDir: `${scratch}/out`, defines: build.defines, identity: build.identity.key, assetUrl: build.assetUrl, onig: build.files.onig!,
    lazy: { url: build.lazy!.url, sha256: build.lazy!.sha256, identity: build.lazy!.identity.key }, prerender,
  };
  mkdirSync(scratch, { recursive: true });
  writeFileSync(CONTEXT, JSON.stringify(context));
  const failures: string[] = [];
  for (const name of SCENARIOS) {
    const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), name], { encoding: "utf8", timeout: 120_000 });
    const out = run.stdout ?? "";
    for (const line of out.split("\n")) if (line.startsWith("FAIL ")) failures.push(line.slice(5));
    if (run.status !== 0 && !out.includes("FAIL ")) failures.push(`${name}: exit ${run.status} ${(run.stderr ?? "").slice(-400)}`);
    if (!out.includes(`SCENARIO ${name} DONE`)) failures.push(`${name}: never finished`);
  }
  if (failures.length > 0) { for (const f of failures) console.log(`FAIL ${f}`); console.log(`HANDSHAKE UNITS FAILED (${failures.length})`); process.exit(1); }
  console.log("HANDSHAKE UNITS OK");
  process.exit(0);
}

// A scenario's process: the build's context, the DOM, the network, the worker entry and the page function.
const ctx = JSON.parse(readFileSync(CONTEXT, "utf8")) as Context;
const failures: string[] = [];
const check = (cond: unknown, what: string) => { if (!cond) failures.push(`${scenario}: ${what}`); };
const tick = (ms = 0) => new Promise<void>(r => setTimeout(r, ms));
const waitFor = async (cond: () => boolean, ms = 4000) => { const end = performance.now() + ms; while (!cond() && performance.now() < end) await tick(5); return cond(); };
const outcome = (p: Promise<void>, ms = 3000) => Promise.race([p.then(() => "resolved", (e: unknown) => `rejected ${String((e as Error)?.message ?? e)}`), tick(ms).then(() => "pending")]);
const ORIGIN = "https://hl.test";

const { Window } = await import("happy-dom");
const win = new Window({ url: `${ORIGIN}/app/`, width: 1024, height: 768 });
const g = globalThis as Record<string, unknown>;
for (const name of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Text", "DocumentFragment", "MutationObserver", "ResizeObserver",
  "IntersectionObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "getSelection", "Range", "KeyboardEvent", "MouseEvent",
  "InputEvent", "FocusEvent", "CompositionEvent", "CustomEvent", "DOMRect", "HTMLStyleElement", "CSSStyleSheet", "ShadowRoot"]) {
  const value = (win as unknown as Record<string, unknown>)[name];
  if (value !== undefined) g[name] = typeof value === "function" && /^[a-z]/.test(name) ? (value as Function).bind(win) : value;
}
for (const [name, value] of Object.entries(ctx.defines)) g[name] = JSON.parse(value);

// The network: every fetch counted by caller, the lazy file answering, failing, cut off or stalled on demand. A stalled
// fetch settles only when the signal it was given aborts.
const fetches: { path: string; from: string }[] = [];
const net = { lazy: "ok" as "ok" | "503" | "offline" | "stall", delayMs: 0, mainFails: false, beforeLazyFailure: null as null | (() => void) };
g["location"] = { origin: ORIGIN };
g["fetch"] = async (input: string, init?: { signal?: AbortSignal }) => {
  const url = new URL(String(input), ORIGIN);
  const from = (new Error().stack ?? "").includes("pageGrammar") ? "page" : "worker";
  fetches.push({ path: url.pathname, from });
  const isLazy = url.pathname === ctx.lazy.url;
  if (isLazy && net.delayMs > 0) await tick(net.delayMs);
  if (isLazy && net.lazy === "stall") {
    await new Promise((_, reject) => {
      const signal = init?.signal;
      if (signal === undefined) return;
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  }
  if (isLazy && net.lazy === "offline") { net.beforeLazyFailure?.(); throw new TypeError("Failed to fetch"); }
  const file = `${ctx.outDir}/${url.pathname.slice("/static/hl/".length)}`;
  let status = existsSync(file) ? 200 : 404;
  if (isLazy && net.lazy === "503") { net.beforeLazyFailure?.(); status = 503; }
  if (net.mainFails && url.pathname === ctx.assetUrl) status = 503;
  const bytes = status === 200 ? new Uint8Array(readFileSync(file)) : new Uint8Array(0);
  return {
    type: "basic", status, ok: status === 200, url: url.href, redirected: false,
    headers: new Headers({ "content-type": url.pathname.endsWith(".wasm") ? "application/wasm" : "application/json", "content-length": String(bytes.length) }),
    body: new Response(bytes).body, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
};
const lazyFetches = (from?: string) => fetches.filter(f => f.path === ctx.lazy.url && (from === undefined || f.from === from)).length;

// The page's Worker object; the worker entry runs on globalThis. Each message crosses as a task, in order.
const fromWorker: { t?: string; [k: string]: unknown }[] = [];
class Bridge {
  terminated = false;
  onmessage: ((e: unknown) => void) | null = null;
  private readonly listeners = new Map<string, Set<(e: unknown) => void>>();
  postMessage(m: unknown): void {
    if (this.terminated) return;
    setTimeout(() => { if (!this.terminated) (g["onmessage"] as (e: { data: unknown }) => void)({ data: m }); }, 0);
  }
  addEventListener(type: string, l: (e: unknown) => void): void { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(l); }
  removeEventListener(type: string, l: (e: unknown) => void): void { this.listeners.get(type)?.delete(l); }
  terminate(): void { this.terminated = true; }
  deliver(data: unknown): void { const e = { type: "message", data, preventDefault() {} }; this.onmessage?.(e); for (const l of [...(this.listeners.get("message") ?? [])]) l(e); }
}
const bridge = new Bridge();
g["postMessage"] = (m: unknown) => { fromWorker.push(m as never); setTimeout(() => { if (!bridge.terminated) bridge.deliver(m); }, 0); };
Object.assign(g, {
  __LUWU_HL_LOADER_IDENTITY__: ctx.identity, __LUWU_HL_ACCEL_FILE__: "./accelerator.ts", __LUWU_HL_ONIG_FILE__: "./oniguruma.ts",
  __LUWU_HL_TMFULL_FILE__: "", __LUWU_HL_ASSET_PATH__: ctx.assetUrl, __LUWU_HL_WASM_PATH__: `/static/hl/${ctx.onig}`,
  __LUWU_HL_LAZY_PATH__: ctx.lazy.url, __LUWU_HL_LAZY_SHA256__: ctx.lazy.sha256, __LUWU_HL_LAZY_DEADLINE_MS__: DEADLINE_MS,
});
await import("../src/worker/main");

const { EditorState } = await import("@codemirror/state");
const { EditorView } = await import("@codemirror/view");
const { createHighlighterPage } = await import("../src/page/index");

const errors: string[] = [];
const realError = console.error;
console.error = (...a: unknown[]) => { errors.push(a.map(x => (x instanceof Error ? `Error(${x.message})` : String(x))).join(" ")); };
const wallClock = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (h: unknown) => clearTimeout(h as number) };
const mount = (text: string, extension: unknown) => {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  return new EditorView({ parent, state: EditorState.create({ doc: text, extensions: [extension as never] }) });
};
const marks = (view: InstanceType<typeof EditorView>) => [...view.contentDOM.querySelectorAll("[class*=lw-r]")].map(el => `${el.className}:${el.textContent}`).join();
const refusals = () => errors.filter(e => e.includes("ENG_NO_TARGET"));
const pageGrammarReports = () => errors.filter(e => e.includes("page grammar"));
async function readyPage(options: Record<string, unknown> = {}) {
  const page = createHighlighterPage({ worker: bridge as never, clock: wallClock, paintCache: false, ...options });
  await waitFor(() => page.status.state !== "starting", 20_000);
  return page;
}

switch (scenario) {
  // A lazy fetch that never answers fails at its deadline, as a failed fetch: the view is refused with the deadline's
  // code, and once the network is back one retry fetches again and colours it.
  case "deadline": {
    net.lazy = "stall";
    const page = await readyPage({ pageEngine: false });
    const view = mount("[1]", page.extension("json"));
    check(await waitFor(() => refusals().length > 0, DEADLINE_MS + 4000), `a stalled lazy fetch was not refused within its deadline: ${JSON.stringify(errors)}`);
    check(refusals().length === 1 && refusals()[0]!.includes("ENG_NO_TARGET: HL_LAZY_FETCH timeout"), `the deadline's refusal: ${JSON.stringify(errors)}`);
    net.lazy = "ok";
    page.setVisible(view, false);
    page.setVisible(view, true);
    check(await waitFor(() => marks(view) !== ""), "after the deadline, the view shown again was not coloured");
    check(lazyFetches() === 2, `the retry after the deadline made ${lazyFetches() - 1} fetches`);
    check((await outcome(page.prefetch())) === "resolved", "a prefetch after the recovered fetch did not resolve");
    break;
  }

  // A network error is an HL_ code, in the view's refusal and in a prefetch's rejection, not the browser's words.
  case "codes": {
    net.lazy = "offline";
    const page = await readyPage({ pageEngine: false });
    mount("[1]", page.extension("json"));
    check(await waitFor(() => refusals().length > 0), "an offline lazy fetch was not refused");
    check(refusals().length === 1 && refusals()[0]!.includes("ENG_NO_TARGET: HL_LAZY_FETCH network"), `an offline refusal: ${JSON.stringify(errors)}`);
    const got = await outcome(page.prefetch());
    check(got === "rejected HL_LAZY_FETCH", `an offline prefetch: ${got}`);
    break;
  }

  // A prefetch made after a view's fetch failed, but before that failure reached the page, settles on its own fetch.
  case "stale": {
    net.lazy = "503";
    const page = await readyPage({ pageEngine: false });
    let p: Promise<void> | null = null;
    net.beforeLazyFailure = () => {
      net.beforeLazyFailure = null;
      setTimeout(() => { net.lazy = "ok"; p = page.prefetch(); }, 0);
    };
    const view = mount(JSON_TEXT, page.extension("json"));
    await waitFor(() => p !== null);
    const made = p as Promise<void> | null;
    const got = made === null ? "never made" : await outcome(made);
    check(got === "resolved", `a prefetch whose own fetch succeeded: ${got}`);
    check(lazyFetches() === 2, `the view's open and the prefetch made ${lazyFetches()} fetches`);
    check(await waitFor(() => marks(view) !== ""), "the refused view was not coloured once the file arrived");
    break;
  }

  // Once the first worker failed to start, a prefetch is refused with its start-up code, one waiting among them.
  case "start-failed": {
    net.mainFails = true;
    const page = createHighlighterPage({ worker: bridge as never, clock: wallClock, paintCache: false });
    const waiting = page.prefetch();
    await waitFor(() => page.status.state !== "starting", 20_000);
    const failure = page.status.failure;
    check(page.status.state === "failed" && failure !== null && failure.startsWith("S4_"), `the page's start-up: ${JSON.stringify(page.status)}`);
    for (const [what, p] of [["waiting", waiting], ["first", page.prefetch()], ["second", page.prefetch()]] as const) {
      const got = await outcome(p);
      check(got === `rejected ${failure}`, `the ${what} prefetch after a failed start-up: ${got}`);
    }
    break;
  }

  // The split topology on a failure faster than a frame: the page grammar fetches nothing and reports nothing, so each
  // open costs one fetch and one report; once the file can be had, one retry colours the view and the page reads the
  // file once, from the worker's fetch.
  case "split-fast": {
    net.lazy = "offline";
    const page = await readyPage();
    check(page.highlighter.link.topology === "split", `the topology is ${page.highlighter.link.topology}`);
    const view = mount(JSON_TEXT, page.extension("json"));
    await tick(600);
    check(lazyFetches("worker") === 1 && lazyFetches("page") === 0, `a first open made ${lazyFetches("worker")} worker and ${lazyFetches("page")} page fetches`);
    check(refusals().length === 1 && pageGrammarReports().length === 0, `a first open's reports: ${JSON.stringify(errors)}`);
    page.setVisible(view, false);
    page.setVisible(view, true);
    await tick(600);
    check(lazyFetches("worker") === 2 && lazyFetches("page") === 0, `a retry made ${lazyFetches("worker") - 1} worker and ${lazyFetches("page")} page fetches`);
    check(refusals().length === 2 && pageGrammarReports().length === 0, `a retry's reports: ${JSON.stringify(errors)}`);
    net.lazy = "ok";
    page.setVisible(view, false);
    page.setVisible(view, true);
    check(await waitFor(() => marks(view) !== "" && lazyFetches("page") === 1), `once the file could be had: coloured ${marks(view) !== ""}, ${lazyFetches("page")} page reads`);
    check(lazyFetches("worker") === 3 && errors.length === 2, `once the file could be had: ${lazyFetches("worker")} worker fetches, ${JSON.stringify(errors)}`);
    break;
  }

  // One failed fetch under three live views and one destroyed while it was in flight: three reports, each the
  // refusal of a live view's open, and none from the page grammar.
  case "reports": {
    net.lazy = "503";
    net.delayMs = 40;
    const page = await readyPage();
    const views = [mount("[1]", page.extension("json")), mount("[2]", page.extension("json")), mount("[3]", page.extension("json"))];
    const gone = mount("[4]", page.extension("json"));
    await tick(10);
    gone.destroy();
    await tick(800);
    check(lazyFetches("worker") === 1, `four opens made ${lazyFetches("worker")} fetches`);
    check(errors.length === 3 && errors.every(e => e === "luwu engine: ENG_NO_TARGET: HL_LAZY_FETCH 503"), `one failed fetch, three live views: ${JSON.stringify(errors)}`);
    void views;
    break;
  }

  // The build's prerender of a lazy target carries the lazy file's identity, and the page takes it, its seed and its
  // static block, once the first worker is ready.
  case "prerender": {
    const page = await readyPage({ pageEngine: false });
    const pre = ctx.prerender;
    if ("error" in pre) { check(false, `the build has no prerender of the json target: ${pre.error}`); break; }
    check(pre.identity === `${ctx.lazy.identity}#json`, `the json prerender's identity: ${pre.identity}`);
    const view = mount(JSON_TEXT, page.extension("json"));
    check((await page.seed(view, { prerender: pre.seed as never })).kind === "prerender", "the page refused the build's json prerender seed");
    const other = mount(JSON_TEXT, page.extension("json"));
    check((await page.seed(other, { prerender: pre.block })).kind === "prerender", "the page refused the build's json static block");
    break;
  }

  default: check(false, `no scenario ${scenario}`);
}
console.error = realError;
for (const f of failures) console.log(`FAIL ${f}`);
console.log(`SCENARIO ${scenario} DONE`);
process.exit(failures.length > 0 ? 1 : 0);
