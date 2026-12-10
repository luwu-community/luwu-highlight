# @luwu/highlight-loader

Production loading for the highlighter, as parts a host assembles: a build
function that writes the worker chunk and its assets to a folder the host
serves, a page function that colours the host's CodeMirror views from that
worker, a prerender for static blocks, and the demo app (`apps/demo`) built
from them. One flat worker chunk is started from the page head, a minimal
exact core colours first, accelerators load lazily, a prerender colours the
first screen, a paint cache colours a reopened text, and Cloudflare Pages
header rules come with it.

## Start-up

```text
page HTML -- inline head script --> new Worker(worker-<hash>.js)   one flat chunk, also modulepreloaded
   |                         |----> fetch(asset-g-<hash>.json)      prefetch; the worker reads it with its pin
   |                         `----> indexedDB.open                  paint cache (not in the embed's head script)
   |- <pre class=lw-static>  static block: a prerender, coloured without JavaScript
   `- page module            the host's views, the page function, the start-up supervisor
worker: selector (probe, asset pin, provider, canary) -> minimal core -> textmate core -> DocumentEngine per target
   |- after the first batch: the full provider (canaried) and the full textmate interpreter, lazy
   |- on an engine-init failure only: the Oniguruma provider and onig.wasm, lazy
   `- on a lazy target's first open or a prefetch: fetch(lazy-<hash>.json), each asset in it read by its own pin
```

- The minimal core (`src/core/`) is exact and small: one scanner loop over the
  provider's own decoder, native executor and bounded families, without its
  combined finder, dispatch and memo. The full provider takes over after its
  canary passes. Lines of 2,000 units or more wait for it.
- One asset G serves every view target it carries: the `luwu` asset carries
  the Luwu grammar and the Luau grammar it includes, so a `luau` view is
  coloured from the same asset, and nothing more is fetched. The worker makes
  one engine per target, the `luau` one on the first view that names it.
- A build can carry further assets (`extraAssets`), for a host whose views
  follow grammars of different versions. Each gets its own worker chunk,
  accelerator chunk and supervisor, started when a view first names that
  asset; the head script starts only the first asset's worker. The
  Oniguruma fallback, the full TextMate interpreter and `onig.wasm` are
  shared.
- A build can also carry lazy assets (`lazyAssets`), whose targets the first
  asset's worker adds on first need: the first view of such a target, or the
  page's `prefetch()`, makes the worker fetch one file holding every lazy
  asset, checked by the SHA-256 the worker carries, and serve each asset from
  its own registry and tiers on the provider start-up already chose. Every
  visit pays the page's lazy record (the file's URL, hash and identity, and
  the lazy target names, so it grows with the number of lazy targets) and the
  code that reads the file. The worker fetches the file once per page and
  hashes it once; each tier then compiles each asset from those bytes once,
  checking the asset's pin: the core tier on first need, the full tier after
  the canary, and in the split topology the page grammar on the page.
  Measured in Bun (medians, unbundled), the file's hash takes 0.04 ms, a core
  compile 0.08 to 0.09 ms an asset, a full compile 0.16 to 0.21 ms, and the
  page grammar's 0.15 to 0.17 ms; the work the later tiers repeat comes to
  about 0.25 ms a page, after the first colours.
  A lazy target runs on the first worker whatever asset its view names. The
  fetch fails at the start-up's deadline when it has not answered by then,
  and every failure carries an HL_ code: `HL_LAZY_FETCH` with the status,
  `timeout` or `network`; `HL_LAZY_HASH` or `HL_LAZY_FORMAT` for the file;
  `HL_LAZY_LOAD` for any later step. A failed fetch keeps nothing and is
  reported once by each live view it refused. Those views drop the colours
  they carried from another target, and open again when shown, when another
  view of their target opens, or when the file arrives; those opens share one
  fetch. A lazy asset's full tier follows the first asset's canary, since its
  grammars hold none of the canary's sources. In the split topology a lazy
  target's page grammar asks for nothing: it waits until the worker has the
  file, whatever fetched it, and then reads it, an HTTP cache hit.
- The prerender and the paint cache are used only when their identity matches
  the worker's. The first worker's identity names the lazy file too, so no
  seed passes between builds whose lazy files differ. An edit drops a seeded
  line.
- `src/product/` holds verbatim copies of the playground's start-up runtime,
  pinned by `COPIED.sha256`.

## The build function

`@luwu/highlight-loader/build` (Bun or Node; it writes files):

```ts
import { buildHighlighter } from "@luwu/highlight-loader/build";

const hl = await buildHighlighter({ outDir: "dist/static/hl", publicPath: "/static/hl/", defaultDocument: text });
```

`buildHighlighter(options): Promise<HighlighterBuild>`. Options:

| Option | Default | What |
| --- | --- | --- |
| `outDir` | required | Where the worker chunk, its lazy chunks, asset G and `onig.wasm` are written (made if missing) |
| `publicPath` | required | The URL path `outDir` is served at, starting and ending with `/` |
| `defaultDocument` | none | The text the page opens first; its prerender is `defaultPrerender` |
| `defaultTarget` | the asset's main grammar | The view target of the default document and of views that name none |
| `asset` | `"luwu"` | Which asset G (`packages/provider/asset-g.config.json`): the first one, whose worker the head script starts |
| `extraAssets` | `[]` | Further assets G the page can colour views from, each with its own worker (below) |
| `lazyAssets` | `[]` | Assets G whose targets the first asset's worker adds on first need, from one lazy file (above). No other asset may serve their targets (`HL_LAZY_TARGETS`) |
| `dependencyRoot` | where this package resolves esbuild | The `node_modules` holding esbuild, terser and vscode-oniguruma |
| `scratchDir` | `luwu-highlight-build` in the OS temp folder | Intermediate files |
| `features` | production defaults | Loader features by name (table below) |
| `packageSwitches` | production defaults | Other packages' switches as `<package>.<name>`: `provider.dispatch`, `textmate.incremental`, `engine.statesOnly`, `editor.syncCall` |
| `provisional` | `true` | Guessed colours compiled in (the page can still turn them off) |
| `crossOriginIsolation` | `true` | COOP and COEP on the documents, CORP on the assets: the editor's SharedArrayBuffer path |
| `tmFull` | `false` | TM's full interpreter in the worker entry instead of a lazy chunk |
| `documents` | `["/", "/index.html"]` | Document paths the page headers apply to |
| `assets` | `[]` | Path patterns of the page's own assets, which get the asset headers too |
| `clean` | `false` | Remove `outDir`'s files first |

Nothing is written inside the highlighter's tree. The highlighter's own
packages resolve from its tree through their exports maps, so a host that
installs the dependencies elsewhere still builds; other modules resolve from
the importing file upward, then from `dependencyRoot`.

`HighlighterBuild`:

| Field | What |
| --- | --- |
| `identity` | `BuildIdentity`: `key`, the string every paint seed and cache record carries (asset G, TM's build, the role classifier, the stylesheet); `grammars`, per view target, every grammar file its colours come from, by git blob (below) |
| `targets` | The view targets the prerender serves: the first asset's (`["luwu", "luau"]`), then the lazy targets |
| `asset` | The first asset G |
| `assetBuilds` | Every asset G the page carries, `asset` first: `{ name, targets, identity, workerUrl, assetUrl, files }`, `files` naming its own `worker`, `asset-g` and `accel` files |
| `lazy` | The lazy file, or `null` without `lazyAssets`: `{ assets, targets, file, url, sha256, identity }`. `identity` is one `BuildIdentity` for every lazy target: its key names the file's bytes with the same TM build, role classifier and stylesheet as an asset's, and its `grammars` name each lazy target's grammar files |
| `files` | Files written to `outDir` for the first asset, by role: `worker`, `asset-g`, `accel`, `tm-full`, `onig-fallback`, `onig`, and `lazy` with lazy assets |
| `workerUrl`, `assetUrl` | Their URLs under `publicPath` |
| `head` | `{ script, sha256 }`: the inline head script (a classic script, before any module) and its base64 SHA-256 for a CSP `'sha256-...'` source. It starts the worker, fetches asset G and opens the paint cache |
| `headWithoutPaintCache` | The same without the paint cache: the embed's head script (item 14 below) |
| `modulepreload` | The worker chunk's URL for `<link rel="modulepreload">`, or `null` with the feature off |
| `stylesheet` | Static blocks' layout and the default palette as plain class rules (`.lw-static`, `.rN`, `.lw-rN`); a page's own rules of the same or higher specificity replace the palette |
| `defines` | Defines for the page bundle (Vite `define`, esbuild `define`), every value JSON text, every name `__LUWU_HL_<PACKAGE>_<NAME>__` |
| `alias` | Module aliases for the page bundle: an asset other than the default ships its own pin |
| `headers` | `HeaderRule[]` (`{ path, headers }`, Cloudflare Pages `_headers` semantics; `renderHeaders` from `@luwu/highlight-loader/headers` writes the file). Every file the head script requests has a rule, and no response takes its CSP from two rules. The document CSP allows both head scripts |
| `defaultPrerender` | The prerender of `defaultDocument`, or `null` |
| `prerender(text, options?)` | A prerender of any text (below) |
| `features` | The loader features in force |
| `mangledProps` | Property names mangled across the worker chunks |

`identity.grammars` is `{ luwu: GrammarIdentity[], luau: GrammarIdentity[] }`.
A target lists its own grammar first, then the asset's grammars it includes:
the Luwu and Luau pair include each other, so both targets name both files.
`GrammarIdentity` is `{ scopeName, repository, commit, path, gitBlob, sha256Lf,
bytesLf }`, as the asset's manifest records it; `gitBlob` is Git's blob id of
the file as committed upstream. A host compares these with its own pins; the
highlighter is not told which builds the host lists.

`highlighterAssets()` gives every asset G the highlighter has, as
`{ name, isDefault, targets, identity }`, from the generated files without
bundling, so a host can match its own pins to an asset before it builds.

`identity`, `workerUrl`, `assetUrl`, `head` and `modulepreload` are the
first asset's. The prerender serves the first asset's targets and the lazy
targets, each on its own asset's core tier as the first worker runs it; a lazy
target's prerender carries the lazy file's identity.

### The page bundle

The page imports the page function (below) and bundles it with
`hl.defines` (and `hl.alias`). Unbundled (tests, a dev server without
defines), set each define as a global before importing anything from the
highlighter: `globalThis[name] = JSON.parse(value)`.

## Prerender and static blocks

The prerender colours a text exactly as the worker's first tier does, with no
output folder, for a documentation build's static blocks:

```ts
import { createPrerenderer } from "@luwu/highlight-loader/build";

const pre = await createPrerenderer();           // { asset?, lazyAssets?, dependencyRoot?, scratchDir? }
const { block, html, seed } = pre.prerender(text, { target: "luau" });
```

`createPrerenderer(options?)` gives `{ identity, targets, prerender }`, the
same as the build function's given the same `asset` and `lazyAssets`, which
returns the same markup for the same text.
`prerender(text, { target?, plainRoles? })` gives a `Prerender`:

| Field | What |
| --- | --- |
| `target` | The view target (default: the asset's main grammar) |
| `text` | The text, line breaks normalized to `\n` |
| `html` | The static block's inner markup |
| `block` | The whole static block |
| `seed` | The same colours as data for the page function's `seed` (`{ identity, text, lineCount, prefix, pairs }`, C2 spans) |

The static block's markup is a stable contract (`src/staticBlock.ts`):

```html
<pre class="lw-static" data-lw-target="luwu" data-lw-identity="IDENTITY">INNER</pre>
```

- INNER is each line's text, HTML-escaped (`&`, `<`, `>`), lines joined by
  `\n`, every span of a non-default role as `<span class="rN">text</span>`
  with N the role id (1 comment, 2 string, 3 number, 4 constant, 5 operator,
  6 keyword, 7 function, 8 type, 9 variable, 10 punctuation).
- Default text and roles listed in `plainRoles` are bare text. Spans never
  nest. A multi-line token is one span per line.
- The block carries no style: the page colours `.rN` with plain class rules
  (the build's `stylesheet`, or its own). `data-lw-identity` is
  `identity.key`; a seed from the block checks it.
- `readStaticBlock(markup)` reads a block (or INNER) back into its text and
  spans; `staticHtml` and `staticBlock` write them.

### The static command

A build in another language, such as a documentation site's, colours its
examples through one long-running process that loads the grammar once:

```sh
bun tools/highlightStatic.ts [--asset luwu-0cee75a]
```

It reads one JSON request per line on stdin and writes one JSON answer per
line on stdout, in order, until stdin closes. A line ends at `\n` alone, not
at the U+2028 and U+2029 that JSON allows raw in a string; answers escape
both, so a reader that ends lines there too reads one answer per line:

```json
{"target": "luwu", "text": "local x = 1", "plainRoles": [5, 9, 10]}
{"html": "<span class=\"r6\">local</span> x = <span class=\"r3\">1</span>"}
```

- `target` is a view target of the asset (`luwu` or `luau`); `plainRoles` is
  optional.
- `html` is INNER, and its text is the request's text exactly: a `\r\n`
  line break keeps its `\r`, after the line's last span. A `\r` anywhere
  else is refused.
- A bad request gets `{"error": "..."}` and the process keeps serving.
- The answer is an object so that later fields can join `html`.
- `--asset` picks the asset G once, at start (default: the provider's
  default). One it does not have stops the process before any request, naming
  those it has.

## The page function

`@luwu/highlight-loader/page`:

```ts
import { createHighlighterPage } from "@luwu/highlight-loader/page";

const hl = createHighlighterPage({ clock });
const view = new EditorView({ parent, state: EditorState.create({ doc: text, extensions: [hl.extension("luwu")] }) });
await hl.seed(view, { prerender: staticBlockElement.outerHTML });
```

`createHighlighterPage(options): HighlighterPage`. Options:

| Option | Default | What |
| --- | --- | --- |
| `clock` | required | The host's active-time clock, `{ setTimeout(run, ms), clearTimeout(handle) }`, for the start-up deadline (below) |
| `boot` | the head script's | The head script's boot (`globalThis.__luwuBoot`) |
| `worker` | none | A worker the page started itself from `workerUrl`, instead of the head script's; the paint cache then opens here |
| `guess` | `true` | Guessed colours; change with `setGuess` |
| `plainRoles` | none | Roles the page's palette draws as plain text (no mark); change with `setPlainRoles`. The comment role cannot be listed |
| `paintCache` | `true` | Read and write the paint cache. Never opened when the head script was built without it |
| `pageEngine` | `true` | The page-side engine when the page is not cross-origin isolated |

`HighlighterPage`:

| Member | What |
| --- | --- |
| `extension(target?, asset?)` | The CodeMirror extension for views of a target (`"luwu"`, `"luau"`; default the build's `defaultTarget`, or the asset's main grammar when it has no grammar for that one), coloured from an asset (default the first), the same object for the same pair. Each view opens its own document on its asset's worker and closes it when destroyed. A lazy target's view opens on the first asset's worker whatever asset it names. A target neither that asset nor the lazy file serves throws `HL_NO_TARGET`, before any worker starts. The page creates and owns the views |
| `prefetch()` | Has the first asset's worker fetch and compile the lazy file now, as a lazy target's first view would. Resolves once its targets are served, whatever fetched them; rejects with the worker's HL_ code (above) when its own fetch failed, and a later call tries again; rejects with the start-up's code once the first worker failed to start, and with `HL_NO_LAZY` when the build has no lazy assets. Calls while one is in flight share it; an earlier fetch's failure never settles it |
| `seed(view, { prerender?, paintCache? })` | Colours a new view before the worker answers. A lazy target's seeds and cache records carry the lazy file's identity. `prerender` is a `Prerender.seed`, or static block markup (the whole block or INNER), used when it is of this view's text, target and build (markup without identity or target is taken as this build's and this view's). Otherwise, with `paintCache` (default on), the paint cache, when its record arrives before the worker's first batch. Resolves to `{ kind: "prerender" \| "cache" \| "none", lines }` |
| `setVisible(view, visible)` | Marks a view hidden (`false`) or shown (`true`). Call it where the page sets and clears `display: none` (below) |
| `guess`, `setGuess(on)` | The guess switch, for every view, current and future |
| `setPlainRoles(roles)` | Plain roles for every view; every view repaints |
| `onSettled(view, listener)` | Called with each version the worker settled for this view's document, and for no other document; returns an unsubscribe |
| `status` | `{ state, failure, provider, fallback, tier }`: `state` is `"starting"`, `"ready"` or `"failed"`; `failure` the failure code or `null`; `provider` `"javascript"` or `"oniguruma"` once started; `fallback` why the start-up left the JavaScript provider; `tier` `"core"`, then `"full"` |
| `failure` | The failure code, or `null` |
| `onStatus(listener)` | Called on each status change; returns an unsubscribe |
| `workerStats()` | The worker's counters (`WorkerStats`, `src/protocol.ts`) |
| `stats` | The page's counters: paint cache, first batch, seeds dropped on identity |
| `highlighter`, `worker`, `pageReady()` | The codemirror package's `Highlighter`, the worker, and a promise for the first page grammar |
| `assets` | The build's assets, the first one first |
| `assetWorker(asset)` | That asset's `AssetWorker`, or `null` until a view first names it: `{ asset, status, failure, onStatus, workerStats, stats, highlighter, worker, pageReady }`, the members above for its worker. The page's own members of those names are the first asset's |

A view whose extension moves to another target or asset in one transaction
that leaves its text alone keeps its colours as seeds, so it never shows
plain text while the other engine starts; the new engine's exact values
replace them line by line, the new worker's identity gate applies to them,
and a refusal by the new target drops them. Call `seed(view)` again after the move to write the view's new
colours to the paint cache.

Failure codes: an S4 start-up code (`src/product/failure.ts`: `S4_TIMEOUT`,
`S4_WORKER_FAILED`, `S4_FETCH_FAILED`, `S4_DIGEST_MISMATCH` and the rest), or
`ED_ENGINE_INIT` when the worker's engine failed to start. A failed page stays
failed: views keep their seeds and text, without new colours, and the page
function does not retry.

### The start-up deadline

The supervisor gives the worker `S4_DEADLINE_MS` (20,000) of the host's clock
from its creation to its answer. The clock is called detached, so a frozen or
hidden page that pauses its clock pauses the deadline. When it expires before
the worker answers, the supervisor terminates the worker and the status
becomes `failed` with `S4_TIMEOUT`.

### Hidden views

The page says which views are hidden: `setVisible(view, false)` where it sets
`display: none`, `setVisible(view, true)` where it clears it. Nothing is
inferred from layout or CodeMirror's `inView`.

- A hidden view sends the worker nothing. Edits that reach it (a rename across
  files, a settings change) compose into one pending change; replies for it
  repaint nothing. A view hidden in the task that made it does not open its
  document until shown.
- Shown again, it sends one message: an `edit` with the pending change, its
  viewport and the guess switch when it changed, or a `viewport` when nothing
  is pending, or an `open` with the whole text when the pending change grew
  larger than the document. Its document then goes first in the worker's
  background work.
- A document with an empty viewport gets no visible work, and background work
  only after every document that has a viewport.

### The paint cache

IndexedDB database `luwu-highlight-paint`, store `paint`, at most 8 records,
the oldest evicted. A record is `{ identity, lineCount, prefix, pairs, text,
savedAt }`, keyed `` `${identity}\u0000${hash(text)}` ``; `identity` is the
seed identity, `` `${identity.key}#${target}` ``, and `text` is the whole
document, which a read compares exactly. A view writes the cache only after
`seed(view, { paintCache: true })` (the default), and only for its own
document: `settled` is routed by document, and a quiet second after a version
settles, that view's text and spans are written. A view never seeded (a
warm-up view) writes nothing.

The record holds exact colours only. It is written when, a second of wall
time after `settled` for the current version, the view is quiet: no edit
since, every line of that version holding spans from an exact batch (a
states-only batch leaves its lines waiting), and no repaint queued. The
record is then gathered and written in background tasks, and an edit in
between abandons it.

### The embed: no paint cache

The embed's page uses `headWithoutPaintCache`, which never opens the
database, and `createHighlighterPage({ paintCache: false })`, which never
reads or writes it. `features: { persistedCache: false }` compiles the cache
out of a whole build instead.

## The build tool

`tools/build.ts` builds the demo app with the build function and Astro:

```sh
bun tools/build.ts [--out dir] [--deps node_modules] [--no-isolate] [--no-provisional] [--define name=value ...] [--no-astro] [--tm-full]
bun tools/serve.ts 4321
node tools/sizes.ts
```

- `--out dir`: the site (default `<scratch>/loader/dist`, where `serve`,
  `check` and `sizes` look). `--deps dir`: the dependency root, the
  `node_modules` holding esbuild, terser, vscode-oniguruma, Astro and
  CodeMirror (default `LUWU_HL_NODE_MODULES`, else the repository's). Nothing
  is written inside the repository: Astro builds a scratch copy of
  `apps/demo` (`<scratch>/loader/site`), with its caches there.
- The site is built for one grammar target (`LUWU_HL_TARGET`, default `luwu`):
  its asset G, its pin and its default buffer. The checks below must run with
  the same target as the build.
- The default build is cross-origin isolated, with guessed colours on.
  `--no-isolate` drops the isolation headers. `--no-provisional` compiles
  guessed colours out (engine `provisional`, editor `provisionalPaint` and
  `mapStale`); the page can also turn them off at run time with `?guess=0`.
- `--define` sets a loader feature (`persistedCache=false`) or another
  package's switch with its package prefix: `provider.dispatch=false`,
  `textmate.incremental=false`, `engine.statesOnly=false`,
  `editor.syncCall=false`.
- Every switch of every package is defined, so the minifier drops disabled
  code (esbuild with `_` property mangling and syntax minification, which
  folds the switches, then terser).
- It checks the prerender against the Oniguruma oracle and the header rules
  against the Pages merge rules.

## Features

`src/features.ts`, set by the build's `features` (`__LUWU_HL_LOADER_<NAME>__`):

| Feature | Default | What it does |
| --- | --- | --- |
| `stagedCore` | on | Minimal exact core first, then the full provider |
| `accelerate` | on | Load the full provider after the first batch |
| `longLineChars` | 2000 | Lines this long wait for the full provider |
| `acceleratorCanary` | on | Canary the full provider before it serves |
| `prerender` | on | Seeds from prerenders |
| `persistedCache` | on | IndexedDB paint cache |
| `modulepreload` | on | `<link rel=modulepreload>` for the worker chunk |
| `compileHints` | on | V8 compile-hint banner on the worker chunk |
| `overlapDigest` | on | Asset G's digest overlaps decode, parse and compile |
| `benchKnobs` | on | URL knobs: `cache=0`, `prerender=0`, `tier=core\|full\|staged`, `switchAt=<calls>`, `doc=<name>` |

`guess=0` is read whether or not `benchKnobs` is on.

## Check

```sh
bun tools/verify.ts     # strict tsc, the page function's units, builds, tools/check.ts in 3 browsers, sizes
bun tools/e2e.ts        # the end-to-end matrix the root check runs
bun test/page.ts        # the page function in happy-dom
bun test/handshake.ts   # the lazy file's handshake: page function and worker entry wired together
bun test/highlightStatic.ts  # the static command's line protocol, over the whole Luwu corpus
```

`test/page.ts` drives the page function unbundled on a fake worker: views per
target, hidden views, the guess switch, settled routing, seeds from a prerender
and its markup, the host's clock and the paint-cache switch.

`tools/check.ts` compares every rendered character's computed colour and every
line's spans across the whole document with the Oniguruma oracle, for the
prerender, the staged and single tiers, a switch at a given call, long-line
routing, accelerator failure and fallback, engine-init failure, the cache, and
typing in a long line.

`tools/e2e.ts` builds three variants and runs those checks plus the editor
scenarios on each, one browser at a time:

- default: isolated, guessing on, run as shipped and again with `?guess=0`,
  which must paint no guessed batch;
- split: isolated, with the editor's sync call compiled off;
- exact: guessing compiled off.

`tools/timing.ts` is an optional, unscored first-visit timing.

`test/acceptance/` holds the acceptance lines of the playground's items, bound
only from these READMEs.
