// Demo page: one CodeMirror view with luwuHighlighting, plus the hooks the
// checks drive (window.__ed). Query parameters (debug build only):
//   pageEngine, syncCall, syncPark, provisionalPaint, mapStale, frameCoalesce = 0 | 1
//   syncDelay = ms the worker stalls on sync requests (forced deadline miss)
//   syncDeadline = the page's sync deadline in ms (0: every edit misses while the worker stays fast)
//   guess = 0 turns guessed colours off at run time (any build)
//   plain = role ids, comma-separated, painted with no mark (plainRoles; any build)
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { luwuHighlighting, pageGrammarFromTm, type EditorFeatures } from "../src/index.ts";
import { createHooks } from "../src/hooks.ts";
import { loadCombinedGrammar } from "./providerGrammar.ts";

const params = new URLSearchParams(location.search);
const flag = (k: keyof EditorFeatures): boolean | undefined => (params.has(k) ? params.get(k) === "1" : undefined);
const features: { -readonly [K in keyof EditorFeatures]?: boolean } = {};
for (const k of ["pageEngine", "syncCall", "syncPark", "provisionalPaint", "mapStale", "frameCoalesce"] as const) { const v = flag(k); if (v !== undefined) features[k] = v; }
const syncDelayMs = Number(params.get("syncDelay") ?? 0) || undefined;
const syncDeadlineMs = params.has("syncDeadline") ? Number(params.get("syncDeadline")) : undefined;

const base = new URL("./", location.href).href;
const worker = new Worker(`${base}worker.js`, { type: "module" });
let pageReady: Promise<void> | null = null;
const highlighting = luwuHighlighting({
  worker,
  pageGrammar: () => {
    const p = loadCombinedGrammar(base).then(({ grammar, INITIAL }) => pageGrammarFromTm(grammar as never, INITIAL));
    pageReady = p.then(() => undefined);
    return p;
  },
  features,
  guess: params.get("guess") !== "0",
  plainRoles: params.get("plain")?.split(",").map(Number),
  debug: { syncDelayMs, syncDeadlineMs },
});
let workerReady = false;
worker.addEventListener("message", (e: MessageEvent) => { if ((e.data as { t?: string }).t === "ready") workerReady = true; });

const LINE_PX = 20;
const theme = EditorView.theme({
  "&": { height: "720px", fontSize: "14px" },
  ".cm-scroller": { fontFamily: "monospace", lineHeight: `${LINE_PX}px`, overflow: "auto" },
  ".cm-content, .cm-line": { padding: "0" },
});

const hooks = createHooks({ lineHeight: LINE_PX, workerReady: () => workerReady, pageReady: () => pageReady });
const extensions = [highlighting, theme, hooks.probe];
const view = new EditorView({ parent: document.getElementById("editor") ?? document.body, state: EditorState.create({ doc: "", extensions }) });
hooks.install(view, extensions);
