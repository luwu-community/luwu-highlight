export { luwuHighlighting, createHighlighter, controllerOf, Highlighter, Controller, type HighlighterOptions, type LuwuHighlightingOptions, type Topology, type EditorStats } from "./extension.ts";
export { FEATURES, TUNING, DEBUG_BUILD, resolveFeatures, type EditorFeatures } from "./features.ts";
export type { PageGrammar } from "@luwu/highlight-engine/page";
export { startWorkerHost, type HostedEngine, type HostScope, type ReplyPost, type WorkerHost } from "./workerHost.ts";
export { ROLE_NAMES, roleClass, roleTheme } from "./roles.ts";
export { pageGrammarFromTm, type TmPageGrammarLike } from "./tmPageGrammar.ts";
export { hostDocumentEngine, hostDocumentEngines, type EngineFactory, type SliceableEngine } from "./engineHost.ts";
