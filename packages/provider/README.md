# @luwu/highlight-provider

A JavaScript RegExp scanner provider for vscode-textmate (`IOnigLib`), exact
against Oniguruma on the Luwu and Luau grammars, and the build step for its
asset.

## Asset G

One file per grammar target holds the grammars and a plan indexed by their own
scanner sources. `asset-g.config.json` lists the targets:

| Target | Grammars | Asset |
| --- | --- | --- |
| `luwu` (default) | `grammar/luwu/Luwu.tmLanguage.json`, and the `Luau.tmLanguage.json` it includes | `generated/luwu-asset-g.json` (66,698 B, 7,793 B gzip) |
| `luau` | The same pair, `Luau.tmLanguage.json` first | `generated/luau-asset-g.json` (66,698 B, 7,727 B gzip) |

Per key the plan has one of:

- the native JavaScript pattern;
- a bounded variant, for a pattern whose native search is quadratic on a long
  line;
- nothing, for the end of a long bracket, which is resolved per line;
- a fallback mark, for a pattern with no exact JavaScript form.

At `create()` the provider:

- checks the size and the SHA-256 against a pin (`src/assetGPin.ts` is the
  default target's);
- decodes the asset as fatal UTF-8 and JSON;
- re-derives the scanner keys and compares their hash;
- compiles every pattern once with the `dgv` flags.

A failure after the pin is marked as an engine-init failure, so start-up can
fall back to Oniguruma before any document is coloured. An asset with a
fallback mark fails the same way, on purpose.

## Building it

```sh
bun tools/buildAssetG.ts                    # every target: asset, manifest, and the default pin
bun tools/buildAssetG.ts --check            # exit 1 unless every output reproduces byte for byte
bun tools/buildAssetG.ts --require-native   # also exit 1 when a key has a fallback mark
bun tools/buildAssetG.ts --target=luau      # one target
```

For each target the build:

- reads the grammars as LF bytes, so a CRLF checkout pins the upstream blob;
- loads them into release vscode-textmate and takes every source it can scan
  from its own rules, from the main grammar and from each grammar the config
  marks `"root": true`, which a page opens without any include;
- translates each source with oniguruma-to-es under a strict policy;
- binds a bounded family to a source only when the family's spec renders back
  to that source byte for byte (`src/bounded/familySources.ts`);
- runs every runtime executor against pinned Oniguruma at every start position
  of about 1,400 test strings, and checks the provider's source analyses the
  same way;
- marks a key that fails any of this for the fallback, and prints it;
- with `omitUnreadFields` (every target), ships the grammars without the
  fields vscode-textmate never reads: the display `name`, `fileTypes`,
  `information_for_contributors` and every rule's `comment`
  (`tools/assetG/unread.ts`). The identity still names the upstream file's
  hash, and the exactness check compares the asset's grammars with the
  upstream files reduced the same way.

The manifest beside each asset records the grammar hashes, tool versions,
counts and the pin. A grammar update is the new file and a rerun;
[Adding a grammar](../../docs/adding-a-grammar.md) has the whole procedure.

Each asset carries its variant specs in field `v`. Two config fields exist to
reproduce an asset built before that, byte for byte, and no target uses them
now: `legacyVariants` keeps that asset's variant numbers (its specs then travel
in the pin), and `identity.providerArtifact` names the plan the provider's
identity reports.

## Bounded families

Ten families, each linear in the line length (`src/bounded/`):

| Family | Shape |
| --- | --- |
| `luwu-run-lookahead-v1` | Zero-width lookaheads past a whitespace run, such as `(?=\s*do\b\|\s*[=;])\|^(?!\s*[\|&])` |
| `luwu-complex-type-scope-end-v2` | The end of a type annotation, with its keyword list, its line-start `export type` or `export` arm, and its optional `extern type` arm |
| `luwu-identifier-before-colon-v1` | `[a-zA-Z_][a-zA-Z0-9_]*(?=\s*:)` |
| `luwu-optional-prefix-brace-v1` | `(\.)?\s*(\{)` |
| `luwu-delimited-link-v1` | The Markdown link `(\[)([^\]\n]*)(\])(\()([^)\n]*)(\))` |
| `luwu-line-start-keyword-v1` | `^\s*\b(implements)\b(?=\s+[a-zA-Z_])`, and with `\|\s*\(` for a list in parentheses |
| `luwu-line-start-declaration-v1` | `^\s*(declare)\s+(function)\b`, and the `declare name` line with its excluded words |
| `luwu-line-start-fence-v1` | A `---` documentation line, `^\s*(---)(?!\s*` and three backticks `)`, and its fence lines such as `^\s*(---)\s*(` and three backticks `luau?)\s*$` |
| `luwu-keyword-follower-v1` | Keyword arms such as `match` and `case`, each led by `(?<![.:])` or `^\s*` and followed past a whitespace run by one of a list of words or units, or by a name and one of a list of words |
| `luwu-item-name-v1` | A name standing alone as an item, such as a field in `.{name, email}`: `(?:^\|(?<=[{,;]))\s*\b([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?:[,;}]\|--\|$))` |

The `luwu` and `luau` targets use 18 variants, the `luwu-b1398ae` and
`luau-b1398ae` targets 22, the `luwu-0cee75a` target 24 and the `luwu-e9b079e`
target 23, whose `match` and `case` source has no line-start arm left and runs
native; the configuration and JSON targets use none. A new form of a family
keeps the specs of the forms before it, so an asset built before it is
unchanged.

## Exports

| Entry | What |
| --- | --- |
| `.` | `createSealedJsProviderFactory(pin?)`, `providerGrammars(provider)` (the verified grammars, main first, deep-frozen), `loadAssetGrammars(bytes, pin?)` (pin and parse only, for the Oniguruma path), `ASSET_G_PIN`, `ASSET_G_SHA256`, `ASSET_G_BYTE_LENGTH`, `FEATURES` |
| `./textmate-adapter` | `toTextMateOnigLib(provider)` |
| `./asset-g.json` | The default target's asset G |
| `./contract` | The provider contract types shared with the start-up runtime |
| `./landed/*` | The reference provider in `reference/landed/`, whose sealed plan is for an earlier Luau grammar (code size; checks of a target that reproduces that plan) |

```ts
import { createSealedJsProviderFactory, providerGrammars } from "@luwu/highlight-provider";
import { toTextMateOnigLib } from "@luwu/highlight-provider/textmate-adapter";
import { Registry, supplyGrammars } from "@luwu/highlight-textmate";

const provider = await createSealedJsProviderFactory().create({ artifactBytes });
const grammars = providerGrammars(provider);
const registry = new Registry({ onigLib: Promise.resolve(toTextMateOnigLib(provider)), loadGrammar: supplyGrammars(grammars) });
const grammar = await registry.loadGrammar("source.luwu");
```

Pass another target's pin (the `pin` object in its manifest) to
`createSealedJsProviderFactory` to load that target's asset.

## Switches

`src/features.ts`, overridden by `__LUWU_HL_PROVIDER_<NAME>__` defines. Every
combination is exact; they trade speed, bytes and checks.

| Switch | Default | Off (or on) means |
| --- | --- | --- |
| `EIGHT_BIT_COPY` | on | No 8-bit line copy (it only ever applies in JavaScriptCore) |
| `REAPPEND_NEWLINE` | on | Copy the whole line through JSON instead of re-appending its `\n` |
| `TEXT_DECODER_COPY` | off | On: copy through TextEncoder/TextDecoder (slower in WebKit) |
| `SKIP_CAPTURE_RERUN` | on | Always re-run the winning pattern for its captures |
| `DISPATCH` | on | Use one marker alternation instead of first-character buckets |
| `LITERAL_STARTS_WITH` | on | Match single literals with sticky RegExps instead of `startsWith` |
| `UNFROZEN_CAPTURES` | on | Freeze memoized results instead of copying on reuse |
| `LAZY_COMPLEX_TABLE` | on | Build the complex-type boundary table for the whole line at once |
| `LIGHT_CHECKS` | on | Keep the run-time checks the pin already guarantees |

## Check

```sh
LUWU_HL_TARGET=luwu bun tools/exactness.ts      # --no-webkit, --no-node, --only=<prefixes>
bun tools/families.ts                           # --quick, --only=<family>
bun tools/builderControls.ts
bun tools/buildAssetG.ts --check --require-native
```

`tools/exactness.ts` runs on one target (`LUWU_HL_TARGET`, default `luwu`).
Every row drives this provider through release vscode-textmate 9.3.2 and
compares with the same release on pinned Oniguruma (`(?WDS)` prefix):

- token hashes and full per-line state parity on the target's corpus, in Bun
  and in Node, in both lookbehind modes;
- a replay of every scanner call the oracle made (traces are recorded on first
  use into the scratch folder);
- a capture mutation gate and the long-line shapes;
- the lazy complex-type table and every bounded variant of the asset, each
  against Oniguruma at every start position;
- a first call in a fresh WebKit page.

`tools/families.ts` covers the bounded families on every target's sources: a
differential fuzz against Oniguruma that includes starts inside surrogate
pairs, twenty broken copies that the fuzz must catch, and the declared work
bound on lines up to 65,536 units, with a quadratic copy that must break it.

`tools/builderControls.ts` runs the asset build on small made-up grammars:
what it must refuse, what it must mark for the fallback, and that its
differential catches a wrong translation and a wrongly bound variant.

`tools/configRules.ts` holds the configuration grammars to the readers they
colour for (`owned/luaurc/README.md`): each row is a text cut into spans, and
on the oracle every unit of a span must take the span's role.

`tools/negativeControls.ts` breaks one technique at a time and expects the check
to fail; `tools/featureMatrix.ts` runs the switch combinations;
`tools/sweep.ts`, `tools/sizes.ts` and `tools/sanityTiming.ts` are unscored
measurements. `tools/sanityTiming.ts` compares with the reference provider, so
it needs a target that reproduces that provider's sealed plan; no target does
now.
