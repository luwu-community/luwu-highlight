# Adding or updating a grammar

**Only Luau, Luwu and the two configuration grammars have been tested.** Every
check, corpus and recorded hash in this repository is for those grammars. The
steps below are the ones the Luwu port followed in October 2026, so they are
known to work for a grammar close to Luau; the configuration targets, two small
grammars written here, followed them in November 2026. Nothing has been tried with an
unrelated copied grammar; for one, treat this as a map of the work rather than
a recipe.

## Updating the Luwu grammar

The common case: upstream changed `Luwu.tmLanguage.json` or the
`Luau.tmLanguage.json` it includes.

1. Copy the new files over `packages/provider/grammar/luwu/`. CRLF is fine: the
   build hashes them as LF.
2. Put the new commit in the `upstream` fields of
   `packages/provider/asset-g.config.json`.
3. Rebuild everything derived from the grammar:

   ```sh
   bun tools/regenerate.ts
   ```

   It writes asset G, its manifest and `src/assetGPin.ts`, then the corpus
   manifest and the oracle's token hashes in `tools/corpus/expected/`.
4. Read what it printed and the diff:
   - a `FALLBACK` line names a pattern with no exact JavaScript form. The
     asset still builds, but the page then starts on Oniguruma. See
     [Patterns the provider cannot run](#patterns-the-provider-cannot-run);
   - the `luau` target carries the same two files with the Luau grammar as
     its main one, so its asset and its hashes change with them.
5. Look for new slow patterns: `bun packages/provider/tools/sweep.ts`. See
   [Slow patterns](#slow-patterns).
6. Cover the new syntax. Take the upstream `.luwu` test files of the matching
   Luwu commit into `tools/corpus/luwu/upstream/` (and name that commit in
   `tools/recordCorpus.ts`), then run `bun tools/corpusCoverage.ts`: it lists
   the regular expressions the corpus still misses. Write lines for those
   under `tools/corpus/luwu/synthetic/`, rerun step 3, and check the scope
   names the new rules emit against the role rules
   (`packages/textmate/src/roles.ts`).
7. Run `bun tools/check.ts`.

The first update, to the grammar of luwu-lsp `0819a7b`, went this way: 12
scanner keys were new, none needed the fallback, the sweep flagged two of them
(the `declare` lines, now allowed after indentation), and one new family took
both. Upstream's tests had the new final fields only inside strings and no
bracketed attribute list, so one synthetic file covers those.

### A newer pair beside the current one

When a page lists two language server builds whose grammars differ, each
pair is two more targets, so an older build keeps its colours:

1. Copy the pair into a folder of its own, `packages/provider/grammar/<name>/`,
   with the license texts beside it, and add its two targets,
   `<luwu-name>` and `<luau-name>`, to `packages/provider/asset-g.config.json`
   with their `upstream` fields. Add its rows to `THIRD_PARTY_NOTICES.md`.
2. Name the targets in `tools/shared/targets.ts`; every Luwu-first target reads
   the one Luwu corpus. Take the matching Luwu commit's upstream test files
   into `tools/corpus/luwu/upstream/luwu-<commit>/` and add that folder to
   the Luwu corpus's `upstreams` in `tools/recordCorpus.ts`.
3. Follow steps 3 to 7 above with `LUWU_HL_TARGET` set to each new target.
   The older targets' hashes move too, because their corpus grew, but their
   assets do not.

A pair whose Luau grammar is the same file as an older pair's needs only its
Luwu target. The Luwu target's asset carries the Luau grammar its Luwu one
includes, and a page that picks that asset for a build colours the build's
`.luau` views from its `source.luau` root (`extension` in
`packages/loader/src/page/index.ts`); the older pair's Luau target already
holds the same file for a Luau-first asset.

The pair of luwu-lsp `b1398ae` went this way: 180 keys, none needing the
fallback; the sweep flagged nine native sources, and two new families and a
new form of two others took all nine
([Slow patterns](#slow-patterns)). Upstream's tests had no trait list in
parentheses, no fence on a `---` line, no type destructuring and no nested
type, so `12-trait-lists-fences-type-imports.luwu` covers those.

The pair of luwu-lsp `0cee75a` went this way: its Luau grammar is
`b1398ae`'s file, so it is one Luwu target, `luwu-0cee75a`. 208 keys, none
needing the fallback; the sweep flagged two native sources, and one new
family and a new follower of an older one took both
([Slow patterns](#slow-patterns)). Upstream's tests had no bundle type, no
error hint and no typed positional pattern, so
`13-bundles-error-hints-patterns.luwu` covers those.

The pair of luwu-lsp `e9b079e` went the same way: its Luau grammar is again
`b1398ae`'s file, so it is one Luwu target, `luwu-e9b079e`. 216 keys, none
needing the fallback. Upstream's tests had octal numbers only inside a
string, no `__ok` in a bodiless signature or after a colon, and no `match` at
the end of a line, so `14-integers-ok-operators.luwu` covers those, with each
integer suffix on each base and the ok operators in each form.

## What is grammar-neutral

- The textmate fork tokenizes any grammar vscode-textmate 9.3.2 accepts, within
  the limits below. Fast-forward trigger sets and the intra-line read bounds
  are derived from the compiled scanners, not written by hand.
- The engine, the page store, the page engine and the CodeMirror extension see
  only states, role ids and packed spans.
- The asset G build takes any grammar set: it derives the scanner keys,
  translates every pattern, tests each against Oniguruma and writes the asset
  with its pin. The Oniguruma fallback (vscode-oniguruma) runs any grammar
  unchanged.
- A grammar may include others by scope name. The build puts them in the same
  asset, and the registry loads them through the release's own dependency walk.

## Limits of the fork

The fork removes what Luau and Luwu do not use, and fails loudly instead of
behaving differently:

- the grammar must be parsed JSON (no plist reader);
- injections, `tokenTypes` and bracket selectors throw `VTM_LEAN_INJECTIONS` or
  `VTM_LEAN_SELECTORS`;
- an included scope the loader does not supply throws
  `VTM_LEAN_EXTERNAL_GRAMMAR`;
- `while` rules work, and the Luwu corpus reaches the ones its grammars have;
  captures that are tokenized again have no check of their own;
- a grammar with `\G` or an unbounded lookbehind still tokenizes, but every
  edit retokenizes the whole line;
- a pattern that turns on extended mode, `(?x)`, is refused by the fork's
  pattern reader (`packages/textmate/src/reach.ts`), which has no extended
  mode and would read its blanks and `#` comments as text. The grammar still
  tokenizes exactly, as with `\G`, but loses intra-line reuse on edits and the
  fast-forward of every state that holds the pattern. Token hashes cannot
  catch a misread pattern, since only the reader's derived trigger characters
  go wrong, so the `guards` check of `packages/textmate/tools/check.ts` holds
  the refusal;
- nesting has a memory rule:
  "Retained memory after tokenizing a line grows at most linearly with its
  nesting depth: each open begin/end rule costs a constant amount, whatever the
  depth." A grammar that opens one rule per bracket, as VS Code's JSON grammars
  do, makes every bracket a level. The fork works out a path's role from its
  parent's, and keeps a path's scope list only up to 256 scopes deep
  (`HL_SEGMENTS_KEPT` in the vendored `theme.ts`); past that, `tokenizeLine`
  builds and freezes each token's list at each call. That costs time on
  `tokenizeLine` only, which no page path calls: a repeat call on a line 1000
  deep took 96 to 210 ms with the fix, against 1.2 to 1.5 ms before, nearly
  all of it in `Object.freeze` (the lists stay frozen, since the API
  promises it). Its result is still quadratic in the
  depth by contract, as every token carries its whole list: a line 100000
  deep would need about 5e9 entries; `tokenizeLineIds` reads the same tokens
  with each list as one id. The `depth-memory`, `depth-exact` and `depth-chain`
  gates of `packages/textmate/tools/run-check.sh` hold the rule, and the checks
  against the release oracle leave out lines deeper than a target's bound
  (`deepest` in `tools/shared/targets.ts`), which must stay above 256.

A grammar that needs any of these needs the corresponding upstream code back
(`packages/textmate/tools/patch-ba.mjs` lists exactly what was removed). For
`(?x)` that means teaching `reach.ts` extended mode instead.

## A new target, step by step

A target is a grammar set with its own asset G. `luwu` is the default; `luau`
is the second one, the same pair with the Luau grammar as its main one.
`luaurc`, for Luau configuration files, and `luwu-playground`, for the
playground's strict JSON settings, are a pair written here in the same way:
each asset carries both grammars, the other one as a second root.

1. **Grammar files.** Put copied ones in `packages/provider/grammar/<target>/`
   with their license, and note the source in
   [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). Put one written here in
   `packages/provider/owned/<target>/` with a README on where its rules come
   from, and give it no `upstream` in the config: its identity then names this
   repository and the file's path here.
2. **Config.** Add the target to `packages/provider/asset-g.config.json`: the
   main grammar first, then every grammar it includes; an identity; the seed of
   the build's test strings; the output paths. `default` names the target
   whose pin becomes `src/assetGPin.ts`. A grammar that a page opens on its own
   rather than through an include gets `"root": true`: the build then scans
   from it as well as from the main grammar. A root also needs a target of its
   own, named after its scope, whose recorded hashes the checks hold it to.
3. **Build.** `bun packages/provider/tools/buildAssetG.ts`. The build fails
   when the set is not closed (an include of a scope the config does not list,
   or a listed grammar that is no root and that nothing includes), when a
   grammar has injections, or when a rule has a `begin` without an `end`.
4. **Corpus.** The Luwu port had 14 upstream test files and wrote 11 more from
   the grammar's rules, until the corpus reached 255 of the grammar's 260
   regular expressions and no input could be found for the other five
   (`bun tools/corpusCoverage.ts` measures it). Give
   `tools/shared/targets.ts` the new target's sets, documents and line forms
   (long-line shapes, a comment and a string, text that opens a state), then
   `bun tools/recordCorpus.ts` records the oracle's hashes.
5. **Roles.** `packages/textmate/src/roles.ts` maps scope names to role ids by
   prefix (`comment`, `string`, `keyword`, ...). Check what the grammar emits.
   Luwu needed one change: Markdown inside doc comments had no comment scope in
   block comments, so its scopes now map to the comment role. Bump
   `ROLE_CLASSIFIER_VERSION` with any rule change (it is part of every cache
   key).
6. **Canary.** `packages/loader/src/product/luwuCanary.ts` is probe data the
   start-up runs on the provider before trusting it. Its three patterns must be
   scanner sources of the grammar; they are for both Luau and Luwu.
7. **Engine heuristics.** Guessed colours start from a column-0 statement word
   (`packages/engine/src/provisional.ts`). The port measured, with the oracle,
   how often a line starting with each candidate word is entered in the root
   state, and added `class`, `trait`, `const` and `declare`. The warm-up text
   (`packages/engine/src/warmText.ts`) is still Luau code. For an unrelated
   grammar replace both, or build with `--no-provisional` and
   `--define engine.warmup=false`.
8. **Default buffer.** The demo prerenders the target's default buffer
   (`docs().initial` in `tools/shared/targets.ts`).
9. **Checks.** `bun tools/check.ts --targets <target>`.

## Patterns the provider cannot run

The build accepts a translation only when oniguruma-to-es produces it under
its strict policy with the `dgv` flags and no emulation options. Anything else
(a possessive quantifier, for one) gets a fallback mark, and so does an `end`
that refers back to its `begin` in a way other than the long-bracket close
`\]\1\]`. An asset with one mark makes the JavaScript provider decline at
start-up, and the page runs on Oniguruma: exact, but it downloads `onig.wasm`
(about 160 KB gzip). `buildAssetG.ts --require-native` turns a mark into a
build failure, and the root check uses it.

No target has such a pattern today: every key of the `luwu` and `luau` assets
(164 each, the same pair of grammars), of the `luwu-b1398ae` and
`luau-b1398ae` assets (180 each), of the `luwu-0cee75a` asset (208), of the
`luwu-e9b079e` asset (216), of the `luaurc` and `luwu-playground` assets
(24 each, the pair written here) and of the `json` and `jsonc` assets (19
each, all native) is native, bounded, or the long-bracket close.

## Slow patterns

Some patterns are exact as JavaScript RegExps but quadratic on a long line,
such as a lookahead past a whitespace run. The provider runs those through a
bounded family: hand-written, linear, and tested against Oniguruma
(`packages/provider/src/bounded/`).

- `tools/sweep.ts` times every key's native search on adversarial lines and
  flags the ones that grow faster than the line. It is a timing probe, not a
  gate.
- A family claims a source only when its spec renders back to that source byte
  for byte (`familySources.ts`), so a changed pattern silently returns to its
  native form, and the sweep flags it again.
- A new family needs its recogniser, its executor, a control in
  `tools/families.ts`, and a pass of that tool: the fuzz against Oniguruma, the
  work bound, and the broken copies.

The Luwu port ended with six families for 16 sources: three new ones (the
brace after an optional prefix, the Markdown link, the keyword at a line
start), a general run-lookahead family in place of the earlier
declaration-end one, the complex-type family with its keyword list as a
parameter, and the identifier family unchanged. The update to `0819a7b` added
a seventh, the line-start declaration, for two more sources. The `luaurc`
target added an eighth, the quoted key, for its two key patterns: their native
search is quadratic on a line of escaped quotes, where JavaScriptCore stops
and returns no match from 16,384 of them while Oniguruma still finds the key.
It went again when the configuration grammars came to find a key by its place
in an object, with no lookahead left for it to claim.
The pair of `b1398ae` added a ninth, the line-start fence, for the `---`
documentation line and its three fence lines, and a tenth, the keyword
follower, for the `match` and `case` lines, and gave the line-start keyword
its list in parentheses and the complex type its `export` arm: nine more
sources, 22 in each of its targets.
The pair of `0cee75a` added an eleventh, the item name, for a field named on
its own in a `.{...}` table, and gave the keyword follower a name followed by
a word, for a `case` arm that binds a name: two more sources, 24 in its
target.
The pair of `e9b079e` added none. Its `case` arm now leads with `(?<![.:])`
as its `match` arm does, and a source with no line-start arm is linear, so
the keyword follower no longer claims it and it runs native: 23 sources in
its target, and the sweep flags no native one.
