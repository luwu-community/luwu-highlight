# Third-party notices

luwu-highlight is MIT-licensed (see [LICENSE](LICENSE)). It includes, vendors or
ships the third-party material below. Each keeps its own license; the license
texts are in the files named here.

## Vendored source

### vscode-textmate

- **Where:** `packages/textmate/vendor/vscode-textmate/src`, a modified copy.
- **Upstream:** [microsoft/vscode-textmate](https://github.com/microsoft/vscode-textmate)
  tag `v9.3.2`, commit `25b68dad91920b1ed79d357534b8c4582f62d80d`.
- **License:** MIT, Copyright (c) Microsoft Corporation.
- **Notice:** `packages/textmate/vendor/vscode-textmate/LICENSE.md` and the
  upstream `ThirdPartyNotices.txt` beside it, both unchanged. The changes are
  listed in `PIN.txt` and `packages/textmate/patches/`.
- **License text:** `packages/textmate/vendor/vscode-textmate/LICENSE.md` and
  `packages/textmate/vendor/vscode-textmate/ThirdPartyNotices.txt`.
- **Shipped:** yes, in the worker and page bundles.

### Luwu and Luau TextMate grammars

Both files come from
[luwu-community/luwu-lsp](https://github.com/luwu-community/luwu-lsp), the Luwu
fork of [luau-lsp](https://github.com/JohnnyMorganz/luau-lsp), at
`editors/code/syntaxes/`, copied unchanged with LF line endings. The note
beside them in luwu-lsp says the Luau grammar is generated from
[JohnnyMorganz/Luau.tmLanguage](https://github.com/JohnnyMorganz/Luau.tmLanguage);
the Luwu grammar builds on the same rules.

| File | Commit | Git blob | SHA-256 |
| --- | --- | --- | --- |
| `packages/provider/grammar/luwu/Luwu.tmLanguage.json` | `0819a7b83687a78f23c1a55f4ca9bd5fdf2bf0ef` | `2181cde1030c776b547158e15bf940f0e3a81c12` | `5333c2bbef5ff2fc8572e47d69491875eedd79eaaf71d8bf4d1b541c1020af00` |
| `packages/provider/grammar/luwu/Luau.tmLanguage.json` (included by the Luwu grammar) | `0819a7b83687a78f23c1a55f4ca9bd5fdf2bf0ef` | `b7029f2982fe22920a8cd4040fd302e379a46d6f` | `b58e663ea616aa508ff81ca85c5ae1231f92eab91d7edc6a4a56139f5558fcc9` |
| `packages/provider/grammar/luwu-b1398ae/Luwu.tmLanguage.json` | `b1398ae8161b40e7bf629dbc42cdce49fe337561` | `e844ed188312fdf6e2d0d6f588658ac31e84be58` | `979e7fc8c2d7293504aec5e72984aadd14bd344b7fa06ffa9f72a155c1c7a90d` |
| `packages/provider/grammar/luwu-b1398ae/Luau.tmLanguage.json` (included by the Luwu grammar) | `b1398ae8161b40e7bf629dbc42cdce49fe337561` | `09647c79a0ca552f9d2626bbbaaf683092cf8422` | `9510278e449932c56409e0f057b7545e12750b627eab89579757542f36c40fc8` |
| `packages/provider/grammar/luwu-0cee75a/Luwu.tmLanguage.json` | `0cee75ae45c4f408f1efed5e428f33bca0fcc2d5` | `23727d939b2e8d0dd9e3457bd343d45a30ef4fa3` | `0f923db834bddf1ca790dd27ece92b7997b44d9f4389ad8d41436e09c5906b63` |
| `packages/provider/grammar/luwu-0cee75a/Luau.tmLanguage.json` (included by the Luwu grammar) | `0cee75ae45c4f408f1efed5e428f33bca0fcc2d5` | `09647c79a0ca552f9d2626bbbaaf683092cf8422` | `9510278e449932c56409e0f057b7545e12750b627eab89579757542f36c40fc8` |
| `packages/provider/grammar/luwu-e9b079e/Luwu.tmLanguage.json` | `e9b079efe3a3148e19c979e2a9b094d934efab78` | `6c65baa138163e363bd82c42dd023f21502608cd` | `d29c292389ffa91f14c317d06cbc660e3cb787f39f6bcd78e2ca23e5aa0f43aa` |
| `packages/provider/grammar/luwu-e9b079e/Luau.tmLanguage.json` (included by the Luwu grammar) | `e9b079efe3a3148e19c979e2a9b094d934efab78` | `09647c79a0ca552f9d2626bbbaaf683092cf8422` | `9510278e449932c56409e0f057b7545e12750b627eab89579757542f36c40fc8` |

- **License:** MIT, Copyright (c) 2022 JohnnyMorganz (luwu-lsp carries
  luau-lsp's license unchanged), and MIT, Copyright (c) JohnnyMorganz
  (Luau.tmLanguage).
- **Notice:** beside each pair: `LICENSE-luwu-lsp.md` (luwu-lsp's
  `LICENSE.md` at that pair's commit; all four commits carry the same text) and
  `LICENSE-Luau.tmLanguage.md`.
- **License text:** `packages/provider/grammar/luwu/LICENSE-luwu-lsp.md` and
  `packages/provider/grammar/luwu/LICENSE-Luau.tmLanguage.md`; the files of
  the same names beside the `b1398ae`, `0cee75a` and `e9b079e` pairs are the
  same texts.
- **Shipped:** yes, each pair inside its two assets G, in
  `packages/provider/generated/`: the `0819a7b` pair in `luwu-asset-g.json`
  (the default) and `luau-asset-g.json`, the `b1398ae` pair in
  `luwu-b1398ae-asset-g.json` and `luau-b1398ae-asset-g.json`, the
  `0cee75a` pair in `luwu-0cee75a-asset-g.json` and the `e9b079e` pair in
  `luwu-e9b079e-asset-g.json`. Their Luau grammar is the `b1398ae` pair's
  file, so no Luau-first asset carries it again.

### JSON and JSON with Comments TextMate grammars

Both files come from [microsoft/vscode](https://github.com/microsoft/vscode)
at `extensions/json/syntaxes/`, copied unchanged. VS Code converted them from
[microsoft/vscode-JSON.tmLanguage](https://github.com/microsoft/vscode-JSON.tmLanguage)
at `9bd83f1c252b375e957203f21793316203f61f70`, as each file's `version`
field says.

| File | Commit | Git blob | SHA-256 |
| --- | --- | --- | --- |
| `packages/provider/grammar/vscode-json/JSON.tmLanguage.json` | `69047191fc427f2f92828279aae1d90d8eeda7ab` | `b53febdc8ad188b23b2ff42d9f5ff4eca6997531` | `d7238f1cc9033993b9816b0945cab4bb8ea108de0399663c551f28f913e94c70` |
| `packages/provider/grammar/vscode-json/JSONC.tmLanguage.json` | `69047191fc427f2f92828279aae1d90d8eeda7ab` | `ae5430630f65176c4d97999859d3c85a4f8d1b5b` | `9f927bb3aa53e66efc3cace9d2fa1185822b2adfa3f4a9299e7c078f136e1ee2` |

- **License:** MIT, Copyright (c) 2015 - present Microsoft Corporation (VS
  Code), and MIT, Copyright (c) 2015 simonzack, zertosh, benvie
  (vscode-JSON.tmLanguage at the commit VS Code converted from).
- **Notice:** beside them: `grammar/vscode-json/LICENSE-vscode.txt` (VS
  Code's `LICENSE.txt` at the commit above) and
  `LICENSE-vscode-JSON.tmLanguage.txt` (that repository's `LICENSE` at
  `9bd83f1c`).
- **Shipped:** yes, both files inside each of `json-asset-g.json` and
  `jsonc-asset-g.json` in `packages/provider/generated/`.

## Dependencies bundled into the demo build

These come from npm at the exact versions in the package manifests and are
bundled into the files the demo serves.

| Package | Version | License | Copyright |
| --- | --- | --- | --- |
| vscode-oniguruma (glue and `onig.wasm`, fallback path) | 2.0.1 | MIT | Microsoft Corporation |
| Oniguruma, compiled into `onig.wasm` | 6.9.5_rev1 | BSD-2-Clause | K.Kosako |
| @codemirror/state | 6.7.1 | MIT | Marijn Haverbeke and others |
| @codemirror/view | 6.43.9 | MIT | Marijn Haverbeke and others |
| style-mod, w3c-keyname, crelt, @marijn/find-cluster-break (CodeMirror dependencies) | per the lockfile | MIT | Marijn Haverbeke |

- **License text:** `packages/loader/licenses/vscode-oniguruma/LICENSE.txt`
  (vscode-oniguruma's) and `packages/loader/licenses/vscode-oniguruma/NOTICES.txt`
  (Oniguruma's, which `onig.wasm` is compiled from), copied unchanged from the
  package at the version above. A distribution of the built demo carries them.

Build and test tools (not shipped): Astro 7.2.9 (MIT), Vite 8.2.2 (MIT),
esbuild 0.28.2 (MIT), terser 5.31.6 (BSD-2-Clause), TypeScript 6.0.3
(Apache-2.0), playwright-core 1.62.1 (Apache-2.0), vscode-textmate 9.3.2 (MIT,
the unmodified release, as the test oracle), oniguruma-to-es 4.3.6 (MIT,
Copyright (c) 2024-2026 Steven Levithan; it translates the grammars' patterns
when asset G is built, and its output, the plan, ships in asset G).

## Test corpora

### Luau

- **Where:** `tools/corpus/luau/`, every `.lua` and `.luau` file of a Luau
  source snapshot with its paths kept (375 files). The checks read it; nothing
  ships.
- **Upstream:** the [Luau](https://github.com/luau-lang/luau) repository
  (`tests/` and `bench/`), as carried by the Luwu fork the corpus was taken
  from.
- **License:** MIT, Copyright (c) 2019-2025 Roblox Corporation and Copyright (c)
  1994-2019 Lua.org, PUC-Rio: `tools/corpus/luau/LICENSE.txt` and
  `tools/corpus/luau/lua_LICENSE.txt`.
- **Files with their own notices,** kept verbatim in the file headers:
  - `bench/tests/shootout/*.lua` and `bench/gc/test_LB_mandel.lua`: MIT,
    Copyright (c) 2017 Gabriel de Quadros Ligneul;
  - `bench/tests/shootout/scimark.lua`: MIT, Copyright (C) 2006-2010 Mike Pall;
  - `bench/tests/sunspider/3d-morph.lua`, `3d-raytrace.lua` and
    `bench/gc/test_SunSpider_3d-raytrace.lua`: BSD-style, Copyright (C) 2007
    Apple Inc.;
  - `bench/tests/sunspider/math-cordic.lua`: BSD-style, Copyright (C) Rich
    Moore;
  - `bench/other/regex.lua`: BSD 2-Clause, per its header;
  - `bench/other/LuauPolyfillMap.lua`: MIT, Roblox luau-polyfill;
  - `bench/other/boatbomber-HashLib/`: MIT, Copyright (c) 2021 boatbomber
    (`LICENSE` beside it).

### Luwu

- **Where:** `tools/corpus/luwu/upstream/`, one folder per commit with the
  paths kept, each file listed with its SHA-256 and source path in
  `tools/corpus/luwu/manifest.json`. The checks read them; nothing ships.
- **Upstream:** [luwu-community/luwu](https://github.com/luwu-community/luwu),
  files unchanged:
  - `luwu-aa8a44d/`: commit `aa8a44dce0c9a11d414d3b8a4a10e37ada76dae9`, the
    submodule commit of luwu-lsp at
    `0819a7b83687a78f23c1a55f4ca9bd5fdf2bf0ef`: the 14 files of
    `tests/conformance/` and the 3 of `tests/require/`;
  - `luwu-faed473/`: commit `faed473d491b4b2980fe050bd209e1d4c70bcd2e`, the
    submodule commit of luwu-lsp at
    `b1398ae8161b40e7bf629dbc42cdce49fe337561`: the 25 files of
    `tests/conformance/` and the 27 of `tests/require/`;
  - `luwu-f0bedbe/`: commit `f0bedbe7edb6fd48e2b9247ee58cea2ae830f638`, the
    submodule commit of luwu-lsp at
    `0cee75ae45c4f408f1efed5e428f33bca0fcc2d5`: the 34 files of
    `tests/conformance/` and the 27 of `tests/require/`;
  - `luwu-c715cd8/`: commit `c715cd8e9f98e5383563e897d4f851a7b0a3b7c5`, the
    submodule commit of luwu-lsp at
    `e9b079efe3a3148e19c979e2a9b094d934efab78`: the 41 files of
    `tests/conformance/`, the 27 of `tests/require/` and the 2 of
    `tests/ast_usability/`.
- **License:** MIT, Copyright (c) 2026 Luwu contributors, Copyright (c)
  2019-2025 Roblox Corporation and Copyright (c) 1994-2019 Lua.org, PUC-Rio:
  the `LICENSE.txt` in each folder, the repository's `LICENSE.txt` at that
  commit (the same text at all four).
- `tools/corpus/luwu/synthetic/` is this repository's own work. A few of its
  lines are adapted from the Luwu repository's `rfcs/classes/classes.md`,
  `rfcs/destructuring.md`, `rfcs/declare-statements.md` and
  `rfcs/attributes-for-types-variables-fields-classes.md` (MIT, as above).

### Luau configuration

- **Where:** `tools/corpus/luaurc/upstream/`, one folder per repository and
  commit with the files' paths kept and the repository's license file beside
  them. Each file is listed with its SHA-256, source path and license in
  `tools/corpus/luaurc/manifest.json`. The checks read them; nothing ships.
- **JSONTestSuite:** [nst/JSONTestSuite](https://github.com/nst/JSONTestSuite)
  at `1ef36fa01286573e846ac449e8683f8833c5b26a`: the 318 files of
  `test_parsing/` and the 22 of `test_transform/`, unchanged. MIT, Copyright
  (c) 2016 Nicolas Seriot: `upstream/jsontestsuite-1ef36fa/LICENSE`.
- **VS Code:** [microsoft/vscode](https://github.com/microsoft/vscode) at
  `2c33b50b16c472efe58357d1d2a8a5414bc23fbf`: `test.json` and
  `tsconfig_off.json` of
  `extensions/vscode-colorize-tests/test/colorize-fixtures/`, unchanged. MIT,
  Copyright (c) 2015 - present Microsoft Corporation:
  `upstream/vscode-2c33b50b/LICENSE.txt`.
- **luwu-lsp:** at `0819a7b83687a78f23c1a55f4ca9bd5fdf2bf0ef`: its `.luaurc`
  and `editors/code/syntaxes/.luaurc`, unchanged. MIT, Copyright (c) 2022
  JohnnyMorganz: `upstream/luwu-lsp-0819a7b/LICENSE.md`.
- **Luwu:** at `aa8a44dce0c9a11d414d3b8a4a10e37ada76dae9`: `tests/.luaurc`,
  unchanged. MIT, as for the Luwu corpus: `upstream/luwu-aa8a44d/LICENSE.txt`.
- **The Luwu playground:** three configuration files of its tests at
  `0b3ab3d3db066a106b9c1f142561a0897dfc69c1`, with its `LICENSE`; see the next
  section.
- `tools/corpus/luaurc/synthetic/` is this repository's own work: one file per
  case of the Luau configuration reader, hand-written files, and the seeded
  output of `tools/luaurcFuzz.ts`.

## Copied from the Luwu playground

These files are PRMS's own work, contributed under this repository's MIT
license (copyright Luwu Community).

- `packages/loader/src/product/`: the start-up runtime of an earlier,
  unpublished version of the Luwu playground, verbatim and pinned by
  `COPIED.sha256`.
- `packages/provider/src/contract/`: the playground's provider contract types.
- `packages/provider/reference/landed/`: the playground's earlier JavaScript
  RegExp provider and its sealed plan for an earlier Luau grammar (luwu-lsp
  `e6fdfc0`), a code-size reference.
- `tools/corpus/luaurc/upstream/luwu-playground-0b3ab3d/`: three `.luaurc`
  and `luaurc.json` files of the playground's tests, unchanged, for the
  configuration grammar's checks.
