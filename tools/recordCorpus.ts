// Records what the checks compare against: the identity of every file of the corpora with a manifest
// (tools/corpus/luwu/manifest.json, tools/corpus/luaurc/manifest.json) and, per target, the oracle's token hash of
// each pinned corpus set (tools/corpus/expected/<target>.json).
//   bun tools/recordCorpus.ts            write them
//   bun tools/recordCorpus.ts --check    recompute; exit 1 unless every file matches byte for byte
// Rerun after a grammar or corpus change, then read the diff.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { CONFIG_EXTENSIONS, CORPUS_EXTENSIONS, splitLines, walk } from "./shared/corpus.ts";
import { TM, oracleGrammar, tokenHash } from "./shared/oracle.ts";
import { EXPECTED_HASHES, LUAURC_CORPUS, LUWU_CORPUS, ONIG_WASM_SHA256 } from "./shared/paths.ts";
import { TARGET_NAMES, target } from "./shared/targets.ts";

/** A folder of files copied unchanged from one commit of a repository, with that repository's MIT license file beside them. */
interface Upstream { readonly folder: string; readonly repo: string; readonly commit: string; readonly license: string }
interface Origin { readonly source: string; readonly license: string }
interface ManifestCorpus {
  readonly root: string;
  readonly description: string;
  readonly extensions: readonly string[];
  readonly upstreams: readonly Upstream[];
  /** Where a file under synthetic/ comes from, by its path. */
  readonly synthetic: (file: string) => Origin;
}

const LINES = "Lines count what the token hash tokenizes: the text split on \\n, so a trailing newline adds one empty line.";
const LUWU = { repo: "luwu-community/luwu", commit: "aa8a44dce0c9a11d414d3b8a4a10e37ada76dae9" };
const MANIFEST_CORPORA: readonly ManifestCorpus[] = [
  {
    root: LUWU_CORPUS,
    description: `Luwu highlighter exactness corpus. ${LINES}`,
    extensions: CORPUS_EXTENSIONS,
    upstreams: [
      { folder: "upstream/luwu-aa8a44d/", ...LUWU, license: "LICENSE.txt" },
      { folder: "upstream/luwu-faed473/", repo: "luwu-community/luwu", commit: "faed473d491b4b2980fe050bd209e1d4c70bcd2e", license: "LICENSE.txt" },
      { folder: "upstream/luwu-f0bedbe/", repo: "luwu-community/luwu", commit: "f0bedbe7edb6fd48e2b9247ee58cea2ae830f638", license: "LICENSE.txt" },
      { folder: "upstream/luwu-c715cd8/", repo: "luwu-community/luwu", commit: "c715cd8e9f98e5383563e897d4f851a7b0a3b7c5", license: "LICENSE.txt" },
    ],
    synthetic: () => ({ source: "synthetic: written for this corpus from the Luwu grammar's rules; a few lines adapted from luwu rfcs/classes/classes.md, rfcs/destructuring.md, rfcs/declare-statements.md and rfcs/attributes-for-types-variables-fields-classes.md", license: "MIT (luwu-highlight; adapted rfc lines MIT, luwu-community/luwu)" }),
  },
  {
    root: LUAURC_CORPUS,
    description: `Luau configuration highlighter exactness corpus: .luaurc and .robloxrc files, and the JSON settings files read beside them. ${LINES}`,
    extensions: CONFIG_EXTENSIONS,
    upstreams: [
      { folder: "upstream/jsontestsuite-1ef36fa/", repo: "nst/JSONTestSuite", commit: "1ef36fa01286573e846ac449e8683f8833c5b26a", license: "LICENSE" },
      { folder: "upstream/luwu-aa8a44d/", ...LUWU, license: "LICENSE.txt" },
      { folder: "upstream/luwu-lsp-0819a7b/", repo: "luwu-community/luwu-lsp", commit: "0819a7b83687a78f23c1a55f4ca9bd5fdf2bf0ef", license: "LICENSE.md" },
      { folder: "upstream/luwu-playground-0b3ab3d/", repo: "luwu-playground", commit: "0b3ab3d3db066a106b9c1f142561a0897dfc69c1", license: "LICENSE" },
      { folder: "upstream/vscode-2c33b50b/", repo: "microsoft/vscode", commit: "2c33b50b16c472efe58357d1d2a8a5414bc23fbf", license: "LICENSE.txt" },
    ],
    synthetic: (file) => ({
      source: file.startsWith("synthetic/reader/")
        ? "synthetic: one input per case of the Luau configuration reader (Luau Config/src/Config.cpp parseJson over Ast/src/Lexer.cpp), named by the case and the file name it was read under"
        : file.startsWith("synthetic/fuzz/")
          ? "synthetic: tools/luaurcFuzz.ts, seed 7"
          : file.startsWith("synthetic/long/")
            ? "synthetic: tools/luaurcLong.ts, seed 0x10e6"
            : "synthetic: written for this corpus from the reader's rules and the shapes of real configuration and settings files",
      license: "MIT (luwu-highlight)",
    }),
  },
];

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const outputs: [string, string][] = [];

function upstreamOrigin(corpus: ManifestCorpus, file: string): Origin {
  const u = corpus.upstreams.find((up) => file.startsWith(up.folder));
  if (u === undefined) throw new Error(`HL_CORPUS_ORIGIN ${corpus.root}/${file}: under no listed upstream folder`);
  return { source: `${u.repo}@${u.commit}:${file.slice(u.folder.length)}`, license: `MIT (${u.folder}${u.license})` };
}

// 1. Each corpus manifest, from the files on disk: upstream first, then synthetic, each in sorted path order.
for (const corpus of MANIFEST_CORPORA) {
  const root = `${corpus.root}/`;
  const files = [...walk(`${root}upstream`, corpus.extensions), ...walk(`${root}synthetic`, corpus.extensions)].map((path) => {
    const bytes = readFileSync(path), file = path.slice(root.length);
    const origin = file.startsWith("synthetic/") ? corpus.synthetic(file) : upstreamOrigin(corpus, file);
    return { file, ...origin, lines: splitLines(bytes.toString("utf8")).length, bytes: bytes.length, sha256: sha256(bytes) };
  });
  outputs.push([`${root}manifest.json`, `${JSON.stringify({
    description: corpus.description,
    upstreamLicenses: corpus.upstreams.map((u) => ({ file: `${u.folder}${u.license}`, sha256: sha256(readFileSync(`${root}${u.folder}${u.license}`)) })),
    files,
  }, null, 1)}\n`]);
}
// The manifests must be current before the sets are read through them.
if (!process.argv.includes("--check")) for (const [path, body] of outputs) writeFileSync(path, body);

// 2. Oracle token hashes per target and pinned set.
for (const name of TARGET_NAMES) {
  const t = target(name);
  const grammar = await oracleGrammar(t);
  const manifest = JSON.parse(readFileSync(t.manifest, "utf8")) as { grammars: { scopeName: string; sha256Lf: string }[] };
  const sets = Object.fromEntries(t.pinnedSets.map((set) => {
    const files = t.corpus(set);
    return [set, { files: files.length, ...tokenHash(grammar, TM.INITIAL, files) }];
  }));
  outputs.push([t.expectedPath, `${JSON.stringify({
    target: name,
    oracle: `release vscode-textmate 9.3.2 + vscode-oniguruma 2.0.1 (onig.wasm sha256 ${ONIG_WASM_SHA256}), every scanner source prefixed (?WDS); each file tokenized from INITIAL with initial scope ${t.scope}`,
    grammars: manifest.grammars.map((g) => ({ scopeName: g.scopeName, sha256Lf: g.sha256Lf })),
    hash: "FNV-1a over `${startIndex}:${scopes.join(' ')};` per token and \\n per line",
    sets,
  }, null, 1)}\n`]);
  console.log(JSON.stringify({ target: name, sets: Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, v.hash])) }));
}

if (process.argv.includes("--check")) {
  const stale = outputs.filter(([path, body]) => !existsSync(path) || readFileSync(path, "utf8") !== body).map(([path]) => path);
  if (stale.length > 0) { console.error(`recordCorpus: stale: ${stale.join(", ")}`); process.exit(1); }
  console.log("recordCorpus: manifest and hashes reproduce");
} else {
  mkdirSync(EXPECTED_HASHES, { recursive: true });
  for (const [path, body] of outputs) writeFileSync(path, body);
}
