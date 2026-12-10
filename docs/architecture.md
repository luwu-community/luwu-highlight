# Architecture

How the packages fit together, from the first byte to a keystroke's colours.

## The stack

```text
page (main thread)                                   worker (one flat chunk)
  head script: starts the worker, prefetches          start-up selector: capability probe,
  asset G, opens the paint cache                      asset G pin, provider, canary
  prerendered first screen (HTML, no JS)              minimal exact core first, full provider
  CodeMirror 6 + luwuHighlighting                     after its canary (lazy chunk)
    SpanStore: the page's copy of the spans           vscode-textmate fork (core entry;
    PageEngine: colours edited lines (split)          incremental and fast-forward lazy)
    SyncCaller: shared-buffer reply (isolated)        DocumentEngine: exact line states
  messages <------------------------------------->    worker host: slices, sync replies
```

- **Provider** (`packages/provider`). Implements vscode-textmate's scanner
  interface (`IOnigLib`) with JavaScript RegExps. The regular expressions come
  from asset G, one file with the grammars (Luwu and the Luau grammar it
  includes) and a plan indexed by their own scanner sources. Its SHA-256 is
  pinned in code, and every pattern is compiled once at start-up; any failure
  there is an engine-init failure, so start-up can fall back to Oniguruma.
  Patterns that are quadratic as RegExps run through bounded, linear
  executors.
- **TextMate fork** (`packages/textmate`). vscode-textmate 9.3.2 with packed
  output (role spans as `Uint32Array` pairs), hash-consed states (equal states
  are the same object), a state-only mode, intra-line incremental tokenizing
  from a record, sliced tokenizing of huge lines, fast-forward trigger sets and
  a state codec. `src/core.ts` is the small entry; `src/index.ts` adds the
  incremental and fast-forward code.
- **Engine** (`packages/engine`). `DocumentEngine` keeps one exact record per
  line and repairs from the first break to a state fixpoint. Lines are computed
  cheapest first: re-adoption, fast-forward, a content-keyed line cache,
  intra-line retokenizing, slicing, then a plain tokenize. Replies are packed
  batches; `settled` follows when every line of a version is exact and sent.
- **CodeMirror extension** (`packages/codemirror`). Turns batches into
  decorations over the visible ranges and decides the topology once per worker.
- **Loader** (`packages/loader`). Builds the worker graph, `_headers`, the head
  script, the prerender and the demo page. Its minimal core is one scanner loop
  over the provider's own decoder and executors. Long lines (2,000 units or
  more) wait for the full provider; the minimal core never handles them.

## Grammar targets

`packages/provider/asset-g.config.json` names eight targets, each a grammar
set with its own asset G and pin, two per pair of grammar files:

- `luwu`, the default: the Luwu grammar of luwu-lsp `0819a7b` and the Luau
  grammar it includes for fenced code in doc comments.
- `luau`: the same pair with the Luau grammar as the main one (it includes
  the Luwu grammar for fenced Luwu code in its block comments), kept as a
  second, checked target. A page colours a `luau` view from the `luwu` asset,
  which carries the same Luau grammar.
- `luwu-b1398ae` and `luau-b1398ae`: the same two forms of the pair of
  luwu-lsp `b1398ae`. A page that lists that build loads `luwu-b1398ae` as a
  second asset, in a worker of its own started at the first view that needs
  it.
- `luaurc` and `luwu-playground`: the two configuration grammars written here
  (`packages/provider/owned/luaurc/`), for `.luaurc` and `.robloxrc` and for
  the playground's strict JSON settings. Each asset carries both, the other
  one as a second root that a page starts from without any include, so
  either asset colours both views.
- `json` and `jsonc`: VS Code's JSON and JSON with Comments grammars
  (`packages/provider/grammar/vscode-json/`), copied unchanged, each asset
  carrying both in the same way. They are checked on the configuration
  corpus, less the files more than 1,000 brackets deep.

A page loads the configuration and JSON assets lazily (`lazyAssets`): one
file holding both, which the first worker fetches on the first view of one of
their targets or on the page's prefetch, so every visit pays only a pointer
(`packages/loader/README.md`, "Start-up").

A build for a target differs from another only in the asset, its pin and the
demo's prerendered default buffer. The checks run on one target at a time (`LUWU_HL_TARGET`), with that target's
oracle, corpus and documents from `tools/shared/targets.ts`; `bun
tools/check.ts` runs every package's check on each.

## A keystroke

The page applies the edit to its `SpanStore`, posts it to the worker, and then
colours the edited visible lines before CodeMirror paints:

- **sync** (cross-origin isolated, the default): the page spins up to 16 ms on
  a SharedArrayBuffer reply slot. A miss abandons the slot, and the reply still
  arrives later as an ordinary message. Four misses in a row park the wait,
  so edits take the worker's reply as a message; a short probe in a quiet
  moment tries it again.
- **split** (not isolated, or the sync call switched off): a page-side
  `PageEngine` tokenizes from a trusted end state the worker sent, within 6 ms
  and 200 lines, and never catches up beyond that.
- **async**: the worker's visible reply, a frame later.

Larger edits (pastes), deep jumps and long lines always take the worker's
visible reply.

## The exactness rule

The page store applies batches line by line in arrival order. Each batch line
is remapped through every newer edit; a line a newer edit replaced is skipped;
a value never replaces a newer one; a guess never replaces an exact value; and
an exact value replaces a guess even when the guess is newer, because a reply
read from the shared buffer can bring a guess ahead of an exact value still in
the message queue.
The engine keeps unfinished repairs across edits and re-sends every line whose
spans or states changed, so the store converges to the exact document.

## Guessed colours

Two features paint something before the exact answer, and both are on by
default:

- `provisional` (engine) with `provisionalPaint` (editor): after a deep jump the
  engine guesses an entering state above the viewport and sends a provisional
  batch, which exact batches always replace;
- `mapStale` (editor): an edited line keeps its old spans, mapped through the
  edit, until its exact answer lands.

`luwuHighlighting({ guess: false })`, `Controller.setGuess(false)` or `?guess=0`
on the demo turns both off at run time: the engine stops sending provisional
batches for the document, and the page ignores any that arrive and paints edited
lines plain until the exact answer lands. `build.ts --no-provisional` compiles
them out instead.

## Switches

Each package has `src/features.ts`: named booleans with production defaults,
overridden by bundler defines `__LUWU_HL_<PACKAGE>_<NAME>__` (`PROVIDER`,
`TEXTMATE`, `ENGINE`, `EDITOR`, `LOADER`). The loader build defines every
switch, so the minifier drops disabled code; `--define editor.syncCall=false`
and the like pass a package switch through. They are build options, not user
settings, apart from the guess switch above.

## Where the checks live

| Package | Command | Oracle |
| --- | --- | --- |
| provider | `bun tools/exactness.ts`, `bun tools/families.ts`, `bun tools/builderControls.ts`, `bun tools/configRules.ts` | release vscode-textmate on Oniguruma: token hashes, state parity, call replay, long lines, WebKit first call; each bounded family and the asset build against Oniguruma itself; the configuration grammars against their readers' rules |
| textmate | `bash tools/run-check.sh` | the same release: every API's tokens and states, edits, slicing, codec, fast-forward, upstream suite |
| engine | `bun test/check.ts` | a fresh Oniguruma tokenization after every keystroke, a protocol simulator, a real worker |
| codemirror | `bun test/check.ts` | painted DOM roles and the whole page store against Oniguruma, in three browsers |
| loader | `bun tools/verify.ts` | every rendered character's colour and every line's spans, in three browsers |
| all | `bun tools/check.ts` | the above on every target, the generated files, the huge-document test and `tools/e2e.ts` on three demo builds of the default target |
