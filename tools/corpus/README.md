# Test corpus

Nothing here ships. `tools/shared/targets.ts` builds each grammar target's
corpus sets from these folders, and `tools/recordCorpus.ts` records what the
checks compare against.

## `luau/`

Every `.lua` and `.luau` file of the Luau source snapshot the checks have always
used (375 files), with their paths kept, because the token hashes depend on the
walk order.

## `luwu/`

215 Luwu files, listed with their SHA-256 in `luwu/manifest.json`. A file that
no longer matches its entry fails the load. Every Luwu-first target reads all
of them, so one corpus covers each pair the highlighter has.

- `upstream/luwu-aa8a44d/`: the 17 `.luwu` files of
  [luwu-community/luwu](https://github.com/luwu-community/luwu) at
  `aa8a44dce0c9a11d414d3b8a4a10e37ada76dae9`, unchanged. That is the Luwu
  commit of the `luwu` target's language server pair.
- `upstream/luwu-faed473/`: the 52 `.luwu` files of the same repository at
  `faed473d491b4b2980fe050bd209e1d4c70bcd2e`, unchanged, the Luwu commit of
  the `luwu-b1398ae` target's pair.
- `upstream/luwu-f0bedbe/`: the 61 `.luwu` files of the same repository at
  `f0bedbe7edb6fd48e2b9247ee58cea2ae830f638`, unchanged, the Luwu commit of
  the `luwu-0cee75a` target's pair.
- `upstream/luwu-c715cd8/`: the 70 `.luwu` files of the same repository at
  `c715cd8e9f98e5383563e897d4f851a7b0a3b7c5`, unchanged, the Luwu commit of
  the `luwu-e9b079e` target's pair.
- `synthetic/`: 15 files written for this corpus from the Luwu grammars'
  rules, to reach what the upstream tests do not. Upstream has final fields
  only inside strings and no bracketed attribute list, so
  `11-final-attributes-declare.luwu` covers those and the `declare` forms.
  `12-trait-lists-fences-type-imports.luwu` covers what the `b1398ae`
  grammar adds: trait lists in parentheses, fences on `---` lines, type
  destructuring and nested types.
  `13-bundles-error-hints-patterns.luwu` covers what the `0cee75a` grammar
  adds beyond its upstream tests: bundle types, error hints, typed positional
  patterns, a field pattern after a `|`, a pattern's rest and `Self` in a
  type. `14-integers-ok-operators.luwu` covers what the `e9b079e` grammar
  adds beyond its upstream tests: octal numbers, each integer suffix on each
  base, `__ok` in a signature and after a colon, `match` at a line's end,
  `case` after other code on its line, and the ok operators in each form.
  `08-grammar-edges.luwu` holds lines that are not valid Luwu, because
  the grammar has rules for them.
  `10-default-buffer.luwu` is the demo's default buffer.

Together the two parts reach 266 of the `luwu` target's 271 Luwu regular
expressions, 287 of the `luwu-b1398ae` target's 292, 332 of the
`luwu-0cee75a` target's 337 and 335 of the `luwu-e9b079e` target's 340, and
172 of the 176 of the Luau grammar each includes. The five Luwu ones they
miss, in all four, are the identifier
fallback of the class and trait headers, and the `keyword`
rule's `local`, `const` and `function` patterns; no input was found that
reaches them. `bun tools/corpusCoverage.ts` measures this on the oracle and
lists the misses.

## `luaurc/`

The Luau configuration grammar's files (`.luaurc`, `.robloxrc`) and the JSON
settings files read beside them, 970 in all, listed with their SHA-256, source
and license in `luaurc/manifest.json`.

- `upstream/`: copies, unchanged, in one folder per repository and commit
  with the repository's license file beside them: the 340 parsing and
  transform files of JSONTestSuite, VS Code's two JSON colorize fixtures, the
  `.luaurc` files of luwu-lsp and Luwu, and three of the Luwu playground's
  test configurations.
- `synthetic/reader/`: one file per case of the Luau configuration reader
  (208), named by the case and the file name it was read under.
- `synthetic/fuzz/`: 400 seeded files from `tools/luaurcFuzz.ts`, runs of the
  reader's tokens and the characters around them.
- `synthetic/long/minified.json`: one valid JSON document of 250,000 units on
  one line, at most 8 brackets deep, from `tools/luaurcLong.ts` with a fixed
  seed: the long line every configuration target types into, as a large
  minified file.
- `synthetic/`, the numbered files: written from the reader's rules, for
  comments, doc comments, strings and their line continuations, values, text
  beyond ASCII, line ends, a byte order mark, an empty file, structure the
  reader refuses, and the playground's `.luwu-playground.json` shapes.

## Sets and recorded hashes

`expected/<target>.json` holds the oracle's token hash of each set: release
vscode-textmate 9.3.2 on pinned Oniguruma, every file from the initial state.

| Target | Set | Files | Hash |
| --- | --- | --- | --- |
| `luwu` | `upstream` | the 69 upstream files | `4b06f0bc` |
| `luwu` | `synthetic` | the 13 synthetic files | `754e832f` |
| `luwu` | `conformance` | both | `8e6fa9c8` |
| `luwu` | `full` | both, plus the Luau corpus without its long files (Luau code is Luwu code) | `cfc3f98` |
| `luau` | `conformance` | `luau/tests/conformance/` (59 files) | `58571c58` |
| `luau` | `full` | every Luau file whose longest line is at most 2,000 units | `5a3ba9c5` |
| `luwu-b1398ae` | `upstream` | the 69 upstream files | `7ef43891` |
| `luwu-b1398ae` | `synthetic` | the 13 synthetic files | `dac3140a` |
| `luwu-b1398ae` | `conformance` | both | `aa0f19ce` |
| `luwu-b1398ae` | `full` | both, plus the Luau corpus without its long files | `1dd1025c` |
| `luau-b1398ae` | `conformance` | `luau/tests/conformance/` (59 files) | `22cc81a6` |
| `luau-b1398ae` | `full` | every Luau file whose longest line is at most 2,000 units | `d1a6db27` |
| `luaurc` | `upstream` | the 348 copied files | `771eb131` |
| `luaurc` | `synthetic` | the 622 files written here | `89710649` |
| `luaurc` | `conformance` | both | `c159e58d` |
| `luaurc` | `full` | both, without the 4 files with a line over 2,000 units | `a5aaa475` |
| `luwu-playground` | `upstream` | the same 348 files, under the strict settings grammar | `7503c680` |
| `luwu-playground` | `synthetic` | the same 622 files | `ae18e82e` |
| `luwu-playground` | `conformance` | both | `6d5b337f` |
| `luwu-playground` | `full` | as for `luaurc` | `c1ab36c` |
| `json` | `upstream` | the copied files at most 1,000 brackets deep: 346 | `99caba6e` |
| `json` | `synthetic` | the written files at most 1,000 brackets deep: 621 | `5d1934f0` |
| `json` | `conformance` | both | `30cad05b` |
| `json` | `full` | both, without the minified line | `256cadd6` |
| `jsonc` | `upstream` | as for `json`, under VS Code's JSON with Comments grammar | `d0120cf0` |
| `jsonc` | `synthetic` | as for `json` | `21b99b0` |
| `jsonc` | `conformance` | both | `4f7137d1` |
| `jsonc` | `full` | as for `json` | `115ebb80` |

A hash is the hexadecimal of a 32-bit value without leading zeros, so
`cfc3f98` is whole.

Each target also has a `long` set: the files left out of `full`, including the
two 240k-unit lines of the Luau corpus, and for the configuration targets
JSONTestSuite's 100k and 250k-unit lines, a 30k-unit reader case and the
minified line. Those three are also the files past the `json` and `jsonc`
depth bound (`deepest` in `tools/shared/targets.ts`), so on those targets the
minified line is the whole `long` set.

```sh
bun tools/recordCorpus.ts            # after a grammar or corpus change
bun tools/recordCorpus.ts --check    # recompute and compare
```

## Licenses

- `luau/`: MIT (`luau/LICENSE.txt`, `luau/lua_LICENSE.txt`); files with their
  own headers keep them, and `luau/bench/other/boatbomber-HashLib/LICENSE`
  covers that folder.
- `luwu/upstream/`: MIT (the `LICENSE.txt` in each commit's folder, the same
  text in both).
- `luwu/synthetic/`: this repository's MIT license.
- `luaurc/upstream/`: MIT, each folder under the license file beside it.
- `luaurc/synthetic/`: this repository's MIT license.

See [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).

Never add held-out benchmark sets here.
