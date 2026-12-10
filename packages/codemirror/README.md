# @luwu/highlight-codemirror

A CodeMirror 6 extension that colours a view from the engine running in a
worker, and colours edited visible lines inside the edit's own update, so the
colours land in the same frame as the keystroke. Pinned to `@codemirror/view`
6.43.15 and `@codemirror/state` 6.7.1. A page built with the loader uses its
page function (`@luwu/highlight-loader/page`), which wraps this package.

## Usage

Page:

```ts
import { EditorView } from "@codemirror/view";
import { luwuHighlighting } from "@luwu/highlight-codemirror";

const worker = new Worker(workerUrl, { type: "module" });
const view = new EditorView({ extensions: [luwuHighlighting({ worker, pageGrammar, guess: true })] });
```

Worker: call `startWorkerHost(self, makeEngine)`, where `makeEngine` returns
`hostDocumentEngine(new DocumentEngine(grammar, { sink, postTask: null }))` for
one grammar, or `hostDocumentEngines((target, sink) => engine, sink)` for several:
one engine per target, made (and awaited, when the factory returns a promise) on
the first `open` that names it, requests queued meanwhile, each request routed to
its document's engine, `states` replies tagged with the target, and background
slices first for the engine whose document was looked at last. A factory that
throws (or whose promise rejects) refuses the target: the `open` is answered with
`ENG_NO_TARGET` and the factory's message, the refused document's later requests
are dropped until it is re-opened or closed, and the next `open` of that target
calls the factory again; until then the target's failed engine takes no place
in the background order. A request for an unknown document is answered with
`ENG_NO_DOC`. On the page, a refusal is logged once for a view still there,
none for one destroyed before the answer. The refused view drops the colours it
carried from another target, keeps its own target's seeds, and sends nothing
until it opens again: when it is shown, when another view of its target opens on
the same worker, or on `Highlighter.retry()`.
[`demo/worker.ts`](demo/worker.ts) is the template, and
[`demo/providerGrammar.ts`](demo/providerGrammar.ts) builds the grammar from
asset G.

Options of `luwuHighlighting` (and of `createHighlighter`, without `target`):

- `worker`: the engine worker (one worker can serve many views);
- `target`: the grammar of this extension's views, on a worker that serves
  several; sent on `open`;
- `pageGrammar`: `(target) => Promise<PageGrammar>`, a page-side grammar per
  target for the split topology (`pageGrammarFromTm`), loaded on the first view
  of that target;
- `guess`: guessed colours, default `true` (below);
- `plainRoles`: role ids the page's palette draws exactly as plain text (its
  colour and no other style); their spans get no mark, so each drawn line
  carries fewer DOM nodes (on Luau, roles 9 and 10 are about half the marks).
  The comment role cannot be listed: text inside a comment is always inside a
  comment span;
- `onReady`: called with the worker's grammar identity;
- `features`, `debug`: overrides honoured only in debug builds.

`createHighlighter(options)` gives a `Highlighter` for the views of one worker:
`extension(target?)` (one object per target), `setGuess(on)` and
`setPlainRoles(roles)` for every view, `setVisible(view, visible)`,
`onSettled(view, listener)`, `identity`, `topology` and `stats`.
`luwuHighlighting(options)` is `createHighlighter(options).extension(options.target)`.
`controllerOf(view)` gives the view's `Controller`: `setGuess(on)`,
`setVisible`, `onSettled`, `seed` and `dropSeeds` for paint seeds, and `stats`.

Each view is one document: it opens on the worker in the microtask after the
view is made, and closes when the view is destroyed. A view whose extension
is replaced by another target's or another worker's, in a transaction that
leaves its text alone, keeps its spans as seeds in the new controller until
the new engine's exact values replace them.

## Hidden views

The page marks a view hidden with `setVisible(view, false)` and shown with
`setVisible(view, true)`; nothing is inferred from layout. A hidden view sends
nothing: its edits compose into one pending change (a list of line splices, or
the whole text once they outgrow the document) and its replies repaint nothing.
Shown, it sends one `edit` with the change, its viewport and the guess switch
when that changed, or a `viewport` when nothing is pending, or an `open`.

## Messages to the worker

Every page message is a `HostMessage` (`src/protocol.ts`):

- `{ k: "init", shared, debug, provisional }`: once per worker; `shared` is
  the SharedArrayBuffer reply area (`{ ctl, data }`) or `null`;
- `{ k: "req", req, sync? }`: one engine request (the engine README lists the
  fields); `sync` is the reply slot when the reply may come back through the
  shared area.

The worker posts the engine's replies as they are.

## Contract for the page's colours

A page that colours roles itself, or adds semantic colours, relies on these:

- A role's colour is set by a plain class rule on `.lw-rN` (N the role id), so
  it also applies to a span nested in another role's span. The default palette
  is a base theme; a page rule of the same specificity or higher wins.
- The highlighter's marks are never given the highest precedence: the
  extension uses no `Prec` wrapper. CodeMirror makes higher-precedence marks
  the inner elements, so a mark the page adds at `Prec.highest` nests inside
  the role marks, and its class colours the text.
- Text inside a comment is inside a span of the comment role (role 1), and the
  comment role cannot be a plain role, with exceptions that come from the
  pair's grammars: a fenced code block inside a `--[[ ]]` block comment is
  coloured as code, its indentation with no role, under both targets; and
  under `luwu`, the Luwu grammar gives the indentation before a list mark and
  a link's `[`, `](` and `)` in a block comment no scope, so they have no
  role. Fences in `---` line comments stay comment.

## Topologies

Chosen once per worker:

- **sync**, when `syncCall` is on and the page is cross-origin isolated: the
  update posts the edit and spins up to 16 ms on a SharedArrayBuffer reply. A
  miss abandons the slot; the reply still arrives as a message and is applied.
  After four misses in a row (a busy or single-processor device, where the
  spin holds the processor the worker needs) the wait is parked: edits take the
  worker's reply as a message, and a 4 ms probe after half a second without
  edits tries the wait again, first after 1 s, then after a pause that doubles
  up to 30 s while probes keep missing (`syncPark`).
- **split**, when `pageEngine` is on and a page grammar is given: a page-side
  engine colours the edited lines from a trusted worker end state, within 6 ms
  and 200 lines.
- **async** otherwise.

Background batches update the store at once, and their view refresh runs at
most once per frame, never between an input and its paint.

## Guessed colours

`provisionalPaint` paints the engine's provisional batches until exact ones
replace them, and `mapStale` keeps an edited line's old spans, mapped through
the edit, until its exact answer lands. Both are on. `guess: false` (or
`setGuess(false)`) turns both off at run time and tells the engine to stop
sending provisional batches for that document. The demo and the loader's page
take `?guess=0`.

## Switches

`src/features.ts`, overridden by `__LUWU_HL_EDITOR_<NAME>__` defines:
`pageEngine`, `syncCall`, `syncPark`, `provisionalPaint`, `mapStale` and
`frameCoalesce`, all on, plus `DEBUG` (off) for run-time overrides. Tuning:
16 ms sync deadline, four misses to park and the probe above, 200 lines, 6 ms
page budget, 4,096-unit page line limit, 4 MiB shared area.

## Demo and check

```sh
bun demo/build.ts      # static demo into demo/dist
bun demo/serve.ts      # http://127.0.0.1:8417/coi/ (isolated) and /plain/
bun test/check.ts      # simulator, sync protocol, several engines on one worker, demo scenarios in 3 browsers
```

The demo and the check use one grammar target (`LUWU_HL_TARGET`, default
`luwu`): its asset G, its oracle and its documents.

Demo query parameters: `pageEngine`, `syncCall`, `syncPark`,
`provisionalPaint`, `mapStale`, `frameCoalesce` (`0` or `1`), `syncDelay` (ms
the worker stalls on sync requests), `syncDeadline` (the page's sync deadline
in ms), `guess=0` and `plain` (role ids, comma-separated).

`demo/check.ts` runs eight scenarios per browser and configuration (typing, a
deep jump, a multiline flip, a burst across a line insert, a 500-line paste,
scrolling, a deep jump in a large file and typing after it). After each it
compares the visible lines' painted roles and the whole page store with a fresh
Oniguruma tokenization. Configurations cover each switch, both topologies,
`guess=0` (which must paint no guessed batch), plain roles 9 and 10 (which
must paint no mark), a slow worker (every reply
late: the wait must park after four misses and stay parked, or, with
`syncPark` off, keep spinning) and a zero deadline with a fast worker (the
wait must park, and a probe must bring it back).
`--site <origin>` runs the same scenarios on a served build of the demo app.
