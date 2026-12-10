// The one seam between LOAD and TM plus the core tier.
// TM (packages/textmate): the forked interpreter without intra-line incremental lexing and fast-forward
// (src/core.ts); the worker loads the rest lazily (src/worker/tmFull.ts). `--tm-full` in tools/build.ts swaps in index.ts.
export { Registry, INITIAL, classify, ROLE_CLASSIFIER_VERSION, supplyGrammars } from "@luwu/highlight-textmate/core";
// Minimal exact core tier over PROV's asset G: BA's core G (LOAD owns the core, G1-b).
export { createLibG as createCoreLib, isEngineInitFailure } from "./core/mini2";
