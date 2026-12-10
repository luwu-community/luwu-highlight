# @luwu/highlight-textmate

A fork of [vscode-textmate](https://github.com/microsoft/vscode-textmate) 9.3.2
(MIT), plus the role classifier and the grammar API the engine uses. Tokens and
states stay equal to the release for every API below.

## What the fork adds

- **Packed output.** `tokenizeLinePacked` returns role spans as a `Uint32Array`
  of `[start, (length << 8) | role]` pairs, without token objects. Lines of
  2^24 units or more come back as `[start, length, role]` triples.
- **Shared states.** Equal states are the same object (`===`), and
  `stateId(state)` is a small integer, so callers compare states by identity.
- **State-only mode.** `tokenizeLineStateOnly` computes the end state alone.
- **Intra-line incremental.** `tokenizeLineRecorded` keeps a record of the
  line; `retokenizeLineEdited(record, newLine, edit)` reruns only the iterations
  the edit can reach and equals a full tokenize of the new line.
- **Fast-forward.** `fastForwardTriggers(state)` gives the code units that could
  change anything in that state, derived from the compiled scanners; a line
  without them is one token with the state unchanged.
- **Frame references.** `tokenizeLineIds(lineText, prevState, table)` gives
  the tokens `tokenizeLine` gives, as an `Int32Array` of `[startIndex, id]`
  pairs plus the end state. The id names the token's whole scope list in a
  caller-owned `ScopeTable` (`new ScopeTable()`): one id per distinct scope
  path, given in the order first seen, with `size`, `parent(id)` (the path one
  scope shorter, -1 for a path of one scope) and `scopeName(id)` (its last
  scope). A deep line read this way costs time and memory linear in its depth,
  where `tokenizeLine` gives each token its whole list.
- **Slicing and codec.** `tokenizeLineSliced` steps a huge line under a
  deadline; `serializeState` and `deserializeState` move states between realms,
  and decoded states are `===` the receiver's own.
- **Lean registry.** Only `loadGrammar`, `setTheme`, `getColorMap` and
  `dispose`. `loadGrammar` asks the caller's loader for the initial scope and
  for every scope its grammars include, through the release's own dependency
  walk; `supplyGrammars(list)` builds that loader. Injections, `tokenTypes`
  and bracket selectors throw `VTM_LEAN_*`, and so does an included scope the
  loader does not supply, where the release would skip it silently.

## Entries

| Entry | What |
| --- | --- |
| `.` (`src/index.ts`) | `Registry`, `INITIAL`, `ScopeTable`, `supplyGrammars`, `classify`, `ROLE_*` and every method above |
| `./core` | The same interpreter without intra-line incremental, fast-forward and frame references, for the minimal start-up path |
| `./api`, `./roles`, `./supply`, `./features`, `./incremental`, `./triggers` | Types, the classifier, the grammar supplier, switches, and the parts the loader moves to a lazy chunk |

Roles (`src/roles.ts`): the innermost scope matching a rule prefix wins (comment
1, string 2, constant.numeric 3, constant 4, keyword.operator 5, keyword 6,
storage.type 8, storage 6, entity.name.function 7, support.function 7,
entity.name.type 8, support.type 8, variable 9, entity 9, support 9,
punctuation 10); 0 is the default and never emitted. Markdown inside doc
comments (`markup`, section names, link text, heading, list and code marks)
takes the comment role, because a block comment gives it no comment scope of
its own. VS Code's JSON grammars scope a string's quotes, a key's quotes and a
comment's marks as punctuation inside them, and those take the role of what
they enclose (string, type and comment). Bump `ROLE_CLASSIFIER_VERSION` with
any rule change; it is `luwu-roles/3 (JSON quotes and comment marks)` now.

## Vendored source

`vendor/vscode-textmate/` is upstream `src/` at tag v9.3.2 with the edits in
`patches/`, rebuilt by `tools/build-vendor.sh` from a clone of the tag
(`PIN.txt` has the chain; `tools/patch-depth.mjs` is its last step). Edit
the edit scripts, not the vendored files.
Switches (`src/features.ts`, `__LUWU_HL_TEXTMATE_<NAME>__`):
`SCOPE_PUSH_CACHE`, `FRAME_SCANNER_CACHE`, `MATCH_RULE_NO_FRAME`,
`INCREMENTAL` and `FAST_FORWARD`, all on; every combination is exact.

## Check

```sh
LUWU_HL_TARGET=luwu bash tools/run-check.sh [gate ...]
```

The gates run on one grammar target (`LUWU_HL_TARGET`, default `luwu`), with
the provider on that target's asset G as the JavaScript scanner. They are
written to `<scratch>/textmate/gates-<target>/` (`gates/` when the variable is
unset):

| Gate | Checks |
| --- | --- |
| `typecheck` | Strict `tsc` over `src/` and the vendored source |
| `tokens-*`, `state-*` | Token hashes and full per-line state projection against the release on Oniguruma, for every API, conformance and full corpora |
| `longline` | Long-line shapes up to the largest corpus lines, and two lines over 2^24 units |
| `edits-js`, `edits-onig`, `edits240` | Intra-line edits against a full tokenize and the release, including 120 chained keys on each 240k-unit line |
| `sliced`, `codec`, `ff`, `guards`, `mutation` | Slicing, the state codec, fast-forward sets, theme changes and the fail-closed throws, frozen scope arrays |
| `included` | The loader is asked for the same scopes in the same order as the release's, in both entries; a missing included grammar throws; an unknown initial scope gives `null` |
| `switches-off` | The state and guard gates with every switch off |
| `webkit-firstcall` | First calls in fresh Playwright WebKit pages |
| `depth-memory`, `depth-exact`, `depth-chain`, `depth-frozen` | Nested lines: the heap a line keeps, and the heap the grammar keeps after `tokenizeLine`, grow at most linearly with the line's depth; every token's `scopes` is frozen at any depth; on the JSON grammars, roles, end-state frames and each token's whole scope list at depth match the oracle's at depth 3, with no oracle run. `depth-chain` reads scope lists through `tokenizeLineIds`, which is not built yet |
| `vendor-rebuild`, `upstream-suite` | The rebuild equals `vendor/`; vscode-textmate's own suite on the fork with the strip reverted. Both need `LUWU_HL_VTM_CLONE` and are skipped without it |
