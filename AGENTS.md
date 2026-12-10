# luwu-highlight

Exact TextMate syntax highlighting for Luwu and Luau in the browser: a
JavaScript RegExp scanner provider, a fork of vscode-textmate, an incremental
document engine, a CodeMirror 6 extension and a production loader, plus an
Astro demo that assembles them. Only Luau/Luwu has been tested.

Working documents: `project-context/README.md`, in the private repository
only.
Architecture: [docs/architecture.md](docs/architecture.md).
Grammar updates: [docs/adding-a-grammar.md](docs/adding-a-grammar.md).

## Grammar targets

`packages/provider/asset-g.config.json` defines two: `luwu`, the default that
everything ships with (the Luwu grammar and the Luau grammar it includes), and
`luau`, the same pair with the Luau grammar first, a second target kept
checked. A check or a build runs on the target in
`LUWU_HL_TARGET`.

## Commands

Run from the repository root with Bun 1.4.0 (Node 24 for the size table and
the Node rows).

| Command | Purpose |
| --- | --- |
| `bun install` | Install workspace dependencies (hoisted, exact versions) |
| `bun tools/check.ts` | Everything: typecheck, the generated files, each package's check on every target, the huge-document test, the end-to-end matrix on the default target |
| `bun tools/check.ts --only typecheck,provider --targets luwu` | Selected groups (`typecheck`, `generated`, `provider`, `textmate`, `engine`, `huge`, `editor`, `loader`, `e2e`) and targets |
| `bun tools/regenerate.ts` | After a grammar or corpus change: asset G, manifests and pin for every target, then the corpus manifests and the recorded oracle hashes |
| `bun tools/corpusCoverage.ts` | Which regular expressions of the grammars the corpus reaches, and which it misses |
| `bun packages/loader/tools/build.ts [--out dir] [--deps node_modules]` | Build the demo with the build function into `<scratch>/loader/dist` (or `--out`), writing nothing in the repository |
| `bun packages/loader/tools/serve.ts 4321` | Serve the build with its `_headers` at http://127.0.0.1:4321 |
| `node packages/loader/tools/sizes.ts` | Download table (gzip-9, Brotli-11) of the last build |
| `bun packages/loader/tools/highlightStatic.ts [--asset name]` | Static blocks for another build, such as a documentation site: one JSON request per line on stdin, one answer per line on stdout ([loader README](packages/loader/README.md#the-static-command)) |
| `bun tools/hugeDocument.ts [--file path]` | Huge-document regression (synthetic, and a real file when given) |

Each package's own check is its `check` script; the package READMEs say what it
covers.

## Environment

| Variable | Use |
| --- | --- |
| `LUWU_HL_TARGET` | The grammar target of a check or a build: `luwu` (default), `luau`, `luwu-b1398ae`, `luau-b1398ae`, `luwu-0cee75a`, `luwu-e9b079e`, `luaurc`, `luwu-playground`, `json` or `jsonc`. `tools/check.ts` sets it for each step |
| `LUWU_HL_SCRATCH` | Build and check output (default: a folder in the OS temp directory) |
| `LUWU_HL_NODE_MODULES` | The dependency root, a `node_modules` folder outside the repository (a host's hoisted install); the loader's build tool also takes it as `--deps` |
| `LUWU_HL_MIN_FREE_GB` | `tools/check.ts` does not start a step with less free space than this on the scratch drive (default 0: no floor), and reports it as not run |
| `LUWU_HL_BENCH_LOCK` | Lock file the browser checks hold, so they never overlap other heavy work (unset: no lock) |
| `LUWU_HL_VTM_CLONE` | Clone of vscode-textmate at v9.3.2 with its `node_modules`; enables the textmate `vendor-rebuild` and `upstream-suite` gates, which are skipped without it |
| `LUWU_HL_HUGE_FILE` | A real huge file for `tools/hugeDocument.ts` and `tools/profileHuge.ts` |
| `LUWU_HL_TIMING_FIXTURE` | An older start-up build for the optional timing comparison (`packages/loader/tools/timing.ts`) |

## Rules

- Exactness is the contract: every change keeps token and state parity with
  vscode-textmate plus Oniguruma. The oracle's token hashes are recorded in
  `tools/corpus/expected/`, one file per target ([corpus](tools/corpus/README.md)).
  Each language server pair is a pair of grammar files with two targets, one
  Luwu-first and one Luau-first, so a grammar update moves both of its
  targets, and a new pair is two new targets beside the others.
  The configuration pair written here, `luaurc` and `luwu-playground`, moves
  together the same way.
- Feature switches are build-time defines named `__LUWU_HL_<PACKAGE>_<NAME>__`,
  read in each package's `src/features.ts`. Guessed colours are the exception
  that also has a run-time switch (`guess`).
- Never edit generated or vendored material by hand:
  - asset G, its manifest (`packages/provider/generated/`) and
    `src/assetGPin.ts` come from `packages/provider/tools/buildAssetG.ts`;
  - `tools/corpus/luwu/manifest.json`, `tools/corpus/luaurc/manifest.json` and
    `tools/corpus/expected/` come from `tools/recordCorpus.ts`, and
    `tools/corpus/luaurc/synthetic/fuzz/` from `tools/luaurcFuzz.ts`, and
    `tools/corpus/luaurc/synthetic/long/` from `tools/luaurcLong.ts`;
  - `packages/textmate/vendor/` comes from `tools/build-vendor.sh`;
  - `packages/loader/src/product/` is pinned by `COPIED.sha256`;
  - `packages/loader/src/worker/generated/` comes from
    `packages/loader/build/tmVendor.ts` (run by `tools/regenerate.ts`);
  - `packages/provider/grammar/`, `tools/corpus/luau/`,
    `tools/corpus/luwu/upstream/`, `tools/corpus/luaurc/upstream/` and
    `packages/provider/reference/` are verbatim copies. A grammar written here
    lives in `packages/provider/owned/`, with a README on where its rules come
    from.
- Browser checks run one browser at a time and cap `browser.close()` at 15 s.
- Comments follow the user's comment style: rare, one line, the reason rather
  than the action, and no references to internal research.
- Do not create a remote, push, publish or deploy unless the user asks.
