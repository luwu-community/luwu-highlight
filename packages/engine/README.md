# @luwu/highlight-engine

The document engine: exact line states for many documents, repaired
incrementally after every edit, with the message protocol between the worker
and the page, the page's store and the page-side engine.

## Pieces

| File | What |
| --- | --- |
| `src/engine.ts` | `DocumentEngine`: requests, visible-first replies, background slices, state tables, guessed batches, warm-up |
| `src/document.ts` | `DocumentModel`: one document's line records and repair loop; the record budget |
| `src/protocol.ts` | Requests (`open`, `edit`, `viewport`, `pull`, `close`, `guess`), replies (`batch`, `states`, `settled`, `error`, `ready`) and the exactness rule |
| `src/client.ts` | `SpanStore`: the page's copy of the spans, applying the exactness rule |
| `src/page.ts` | `PageEngine`, `StateTable`: colours edited visible lines on the page from a trusted end state |
| `src/textmateAdapter.ts` | `adaptTextmateGrammar`: the textmate fork as the engine's grammar |
| `src/lineCache.ts`, `provisional.ts`, `schedule.ts`, `pack.ts`, `warmText.ts` | Line cache, guessed entering states, task posting, packing, warm-up text (Luau code: under the Luwu grammar it warms the rules Luau-style code reaches, not the Luwu-only ones) |
| `src/shim/` | The same grammar surface over stock vscode-textmate, for the checks |

## Messages

`src/protocol.ts` (protocol 1). Lines are 0-based; a viewport is
`[vpFrom, vpTo)`, and an empty one (`vpTo <= vpFrom`) is a document nobody
looks at: no visible work, and background work after every document with a
viewport. Each document has its own `docId` and versions that only grow.

Requests, page to worker:

| `t` | Fields | What |
| --- | --- | --- |
| `open` | `docId`, `version`, `text`, `vpFrom?`, `vpTo?`, `wantStates?`, `guess?`, `target?` | Opens (or replaces) a document; `wantStates` asks for `states` tables; `target` names the grammar on a worker that serves several |
| `edit` | `docId`, `version`, `changes`, `vpFrom?`, `vpTo?`, `guess?` | `changes` are `LineSplice`s `{ from, oldTo, lines }`, each in the lines the previous one left |
| `viewport` | `docId`, `version`, `vpFrom`, `vpTo`, `guess?` | The visible range changed |
| `pull` | `docId`, `version`, `fromLine`, `toLine` | Sends lines `[fromLine, toLine)` again, exact |
| `close` | `docId` | Drops the document |
| `guess` | `docId`, `on` | Guessed colours on or off for the document; `guess` on `edit` and `viewport` does the same in the same message |

Replies, worker to page:

| `t` | Fields | What |
| --- | --- | --- |
| `batch` | `docId`, `version`, `kind`, `firstLine`, `lineCount`, `pairs`, `prefix`, `startState`, `endStates`, `exact`, `statesOnly`, `layout`, `exactTo`, `lineTotal` | Spans of lines `[firstLine, firstLine + lineCount)` at `version`; `kind` is `visible`, `pull`, `background` or `provisional`; spans are C2 (below) |
| `states` | `entries`, `target?` | New end-state ids (`{ id, data }`), before the first batch that uses them; `target` names the grammar that decodes them |
| `settled` | `docId`, `version`, `lineTotal` | Every line of the document at `version` is exact and posted |
| `error` | `docId` (or `null`), `code`, `message` | `ENG_STALE_VERSION`, `ENG_NO_DOC`, `ENG_NO_TARGET`, `ED_ENGINE_INIT` and others |
| `ready` | `protocol`, `identity` | The worker's engine is ready, with its grammar identity |

C2 spans: per line, pairs of `[start, (length << 8) | role]` in UTF-16 units,
non-default roles only. The exactness rule the page applies is at the top of
`src/protocol.ts`.

A `batch` in detail (`SpanBatch`, `src/protocol.ts:125-146`):

| Field | Holds |
| --- | --- |
| `pairs` | `Uint32Array`, the spans of every line in the batch, one after another. The page slices it with `subarray` (`src/client.ts:131`), so a plain array fails |
| `prefix` | `Uint32Array` of `lineCount + 1` offsets into `pairs`, counted in array entries, not spans: line `k`'s spans are `pairs[prefix[k]]` up to `pairs[prefix[k + 1]]`, two entries per span. One line with one span is `pairs = [0, (5 << 8) \| 3]`, `prefix = [0, 2]` |
| `layout` | `"pairs"`, as above, or `"wide"`: three entries per span, `[start, length, role]`, used when a line in the batch has 2^24 units or more (`src/pack.ts:11`) |
| `startState` | The state id entering `firstLine`. Id 0 is the initial state: line 0 always enters 0, and 0 is never sent in `states` |
| `endStates` | `Uint32Array` of `lineCount` state ids, the state at the end of each line. Ids come from the worker's `states` tables. The page keeps them as each line's end state, and its page engine reads line `i`'s entering state from line `i - 1`'s end (`src/client.ts:172-178`) |
| `exact` | `false` only for a provisional batch (guessed entering state). The page drops those while guessed colours are off |
| `statesOnly` | End states without spans: `pairs` empty, `prefix` all zero. Its lines keep waiting for spans |
| `exactTo` | Lines `[0, exactTo)` of the document are exact at `version`, so `0 <= exactTo <= lineTotal`. Informational: the page does not read it, nor `startState` or `lineTotal` |
| `lineTotal` | The document's line count at `version` |

On the page (`src/client.ts:112-147`), a line counts as exact when a batch
with `exact: true` and `statesOnly: false` reaches it: the batch's version is at
least the line's, and no newer edit replaced the line. `kind` only decides how
soon the view repaints. `settled` counts only at the page's current version
(`src/client.ts:157-161`). Exact lines plus `settled` are what the loader's
paint cache waits for.

## How a line is computed

A record is a pure function value: (text, entering state) gives (exit state,
spans). The engine trusts only the chain `rec[k].enter === rec[k - 1].exit`,
starts repairs at the first break, and stops when a stored record's entering
state matches. In order, cheapest first:

1. re-adopt the line's previous record when text and entering state match;
2. fast-forward a line with none of its state's trigger units;
3. the line cache, keyed by entering state and text;
4. intra-line retokenizing for lines under edit, under a 16 MiB record budget
   (least recently edited evicted first);
5. slicing for huge lines;
6. a plain tokenize, or state-only more than 64 lines above the viewport.

Requests make the viewport exact and post it first; 4 ms background slices do
the rest, then post `settled`.

## Guessed colours

When the exact frontier is at least 200 lines above the viewport, the engine
sends a provisional batch from a guessed entering state. The page never lets a
guess replace an exact value, and exact batches always replace guesses. Guesses
are on by default; an `open` with `guess: false`, or a `guess` request, turns
them off for one document at run time, and `__LUWU_HL_ENGINE_PROVISIONAL__ =
false` compiles them out.

## Switches

`src/features.ts`, overridden by `__LUWU_HL_ENGINE_<NAME>__` defines; tests
pass run-time overrides to the constructor.

| Switch | Default | What it does |
| --- | --- | --- |
| `lineCache` | on | Content-keyed line cache |
| `fastForward` | on | Trigger-free lines skip the tokenizer |
| `readopt` | on | Re-adopt superseded records |
| `intraLine` | on | Intra-line retokenizing for lines under edit |
| `lineSlicing` | on | Resumable huge lines |
| `statesOnly` | on | States only above the viewport, spans after settle |
| `warmup` | on | Idle warm-up once per grammar |
| `provisional` | on | Guessed batches |
| `stateDiffs` | on | `states` tables for page-side engines |

## Check

```sh
LUWU_HL_TARGET=luwu bun test/check.ts [--grammar tm|shim] [--quick]
```

It runs on one grammar target (`LUWU_HL_TARGET`, default `luwu`). Strict `tsc`,
then:

- `test/exactness.ts`: token hashes; open and settle every corpus file in 12
  feature configurations; edit replay with every keystroke checked against a
  fresh Oniguruma tokenization, settled and with unfinished repairs; typing in
  the 240k-unit lines under the record budget;
- `test/simProtocol.ts`: the protocol under late, deferred, partial, racy and
  sync-overtaking delivery, with a page engine;
- `test/workerSmoke.ts`: a real Bun worker;
- `test/units.ts`: the document order and the guess switch on `edit` and
  `viewport`.

Reports go to `<scratch>/engine/`.
