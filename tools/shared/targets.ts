// The grammar targets the checks run on: the provider's asset targets (packages/provider/build/targets.ts) with
// the corpora and documents the checks use, defined here per target name. LUWU_HL_TARGET picks one; the default is
// the provider's default target.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { ASSET_TARGET_NAMES, AssetTarget, DEFAULT_ASSET_TARGET } from "../../packages/provider/build/targets.ts";
import { HL_SEGMENTS_KEPT } from "../../packages/textmate/vendor/vscode-textmate/src/theme.ts";
import { loadManifestCorpus, loadTree, LONG_LINE, maxLine, type CorpusFile } from "./corpus.ts";
import { EXPECTED_HASHES, LUAU_CORPUS, LUAURC_CORPUS, LUWU_CORPUS, SEALED_PLAN } from "./paths.ts";

export interface ExpectedSet { readonly files: number; readonly hash: string; readonly tokens: number; readonly lines: number }

/**
 * The documents the checks open: the demo's default buffer, a small one, a source of pasted lines, and three sizes
 * to scroll and jump in.
 */
export interface TargetDocs { readonly initial: CorpusFile; readonly small: CorpusFile; readonly paste: CorpusFile; readonly M: CorpusFile; readonly L: CorpusFile; readonly XL: CorpusFile }

/** Lines in the target grammar's own forms, for the checks that build lines rather than read them. */
export interface TargetLines {
  /** Long-line shapes by name, each built from a count n, run beside the checks' Luau shapes; no name of theirs. */
  readonly shapes: Readonly<Record<string, (n: number) => string>>;
  /** A comment and a string around a filler, for lines past the packed layout's 2^24 units. */
  readonly comment: (filler: string) => string;
  readonly string: (filler: string) => string;
  /** Text whose lines end in states other than the root, for the fast-forward check. */
  readonly openers: readonly string[];
}

interface Corpora {
  /** Sets with a recorded oracle token hash, by name; "conformance" is the target's own corpus. */
  readonly pinned: Readonly<Record<string, () => CorpusFile[]>>;
  /** Every file the target is checked on; split by line length into "full" and "long". */
  readonly all: () => CorpusFile[];
  readonly docs: () => TargetDocs;
  readonly lines: TargetLines;
  /** The most brackets a file or built line may open at once and still be checked against the oracle. */
  readonly deepest: number;
  /** Files joined into one document by the rule this target's joined documents follow, its report printed. */
  readonly join: (label: string, name: string, files: readonly CorpusFile[]) => CorpusFile;
}

/** A file or built line a check leaves out of its oracle comparisons, as its log prints it. */
export interface LeftOut { readonly target: string; readonly what: string; readonly depth: number; readonly deepest: number }

const LUAU_LINES: TargetLines = {
  shapes: {},
  comment: (filler) => `-- ${filler}`,
  string: (filler) => `local s = "${filler}" .. z`,
  openers: ["x = [[", "x = [==[", "--[[", "--[=[", "--[===[", 'x = "', "x = '", "x = `", "x = `a {f(\"", "x = `{`b", "x = `{ --[[", "local function f(a: string, b = \"", "type T = { k: \"", "--[[\n```lua", "--[[ ```luau", "--[==[\n@param x", "x = \"\\", "x = '\\z"],
};

const names = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
/** Shapes both configuration dialects read alike. */
const CONFIG_SHAPES: TargetLines["shapes"] = {
  arrays: (n) => `${"[".repeat(n)}${"]".repeat(n)}`,
  objects: (n) => `${'{"a":'.repeat(n)}true${"}".repeat(n)}`,
  keys: (n) => `{${names(n, "k").map((k) => `"${k}": true`).join(", ")}}`,
  unclosed: (n) => `"${"a".repeat(n)}`,
  spacesBeforeColon: (n) => `"k"${" ".repeat(n)}: true`,
  spacesNoColon: (n) => `"k"${" ".repeat(n)}x`,
  keysNoColon: (n) => '"k" '.repeat(n),
};
const configString = (filler: string) => `{"k": "${filler}", "j": true}`;
/** Lines that leave an object, an array or a value's place open: the frames both configuration grammars keep. */
const CONFIG_OPENERS: readonly string[] = ["{", "[", '{"k": ', '{"k": [', "[{"];
const LUAURC_LINES: TargetLines = {
  shapes: {
    ...CONFIG_SHAPES,
    singleKeys: (n) => `{${names(n, "k").map((k) => `'${k}' : false`).join(", ")}}`,
    strings: (n) => `[${'"s", '.repeat(n)}'q']`,
    escapes: (n) => `"${"\\n\\\"".repeat(n)}"`,
    skips: (n) => `"${"\\z ".repeat(n)}"`,
    slashComment: (n) => `true // ${"word ".repeat(n)}`,
    notComments: (n) => "//=".repeat(n),
  },
  comment: (filler) => `// ${filler}`,
  string: configString,
  openers: [...CONFIG_OPENERS, '"a\\', "'a\\", '{"k": "v\\', '"a\\z', "'a\\z  ", '"a\\z\n', '"a\\z\n\n'],
};
// Strict JSON has no comment and no string that goes on past its line: beyond the root, its grammar's states are the
// frames of an open object, array and value's place.
const LUWU_PLAYGROUND_LINES: TargetLines = {
  shapes: {
    ...CONFIG_SHAPES,
    strings: (n) => `[${'"s", '.repeat(n)}"q"]`,
    escapes: (n) => `"${"\\n\\\"\\u0041".repeat(n)}"`,
    numbers: (n) => `[${"-1.5e+3, 0, ".repeat(n)}1]`,
    notNumbers: (n) => "1.".repeat(n),
    trailingComma: (n) => `[1,${" ".repeat(n)}]`,
    commas: (n) => `[${"1, ".repeat(n)}]`,
    slashes: (n) => `true // ${"word ".repeat(n)}`,
  },
  comment: (filler) => `// ${filler}`,
  string: configString,
  openers: CONFIG_OPENERS,
};
// VS Code's JSON grammars, the same rules under two scope suffixes: comments of both kinds in either, and a string, an
// object, an array and a value that go on past their line.
const JSON_LINES: TargetLines = {
  shapes: {
    ...CONFIG_SHAPES,
    strings: (n) => `[${'"s", '.repeat(n)}"q"]`,
    escapes: (n) => `"${"\n\\\"\u0041".repeat(n)}"`,
    badEscapes: (n) => `"${"\\x".repeat(n)}"`,
    numbers: (n) => `[${"-1.5e+3, 0, ".repeat(n)}1]`,
    notNumbers: (n) => `[${"01 ".repeat(n)}]`,
    slashes: (n) => `true // ${"word ".repeat(n)}`,
    blocks: (n) => "/* a */ ".repeat(n),
    docBlocks: (n) => "/** a */".repeat(n),
    noSeparators: (n) => `[${"1 ".repeat(n)}]`,
  },
  comment: (filler) => `// ${filler}`,
  string: configString,
  openers: ["{", "[", '{"k": ', '{"k": "v', '{"k', '"a', "/* a", "/** a", '[{"a": [', "[1, /* x"],
};

const luauFile = (file: string): CorpusFile => ({ file, text: readFileSync(`${LUAU_CORPUS}/${file}`, "utf8") });
const joined = (name: string, files: readonly CorpusFile[]): CorpusFile => ({ file: name, text: files.map((f) => f.text).join("\n") });

/** The Luau Playground's default buffer, verbatim. */
const LUAU_DEFAULT_BUFFER = `-- Welcome to the Luau Playground!
-- Write your code here and click Run

local function greet(name: string): string
    return \`Hello, {name}!\`
end

print(greet("World"))

-- Try some Luau features:
local numbers = {1, 2, 3, 4, 5}
local sum = 0
for _, n in numbers do
    sum += n
end
print("Sum:", sum)
`;

/** VS Code's own JSON colorize fixture, the JSON targets' default buffer */
const VSCODE_FIXTURE = "upstream/vscode-2c33b50b/extensions/vscode-colorize-tests/test/colorize-fixtures/test.json";

/**
 * The most brackets open at once in a file the JSON targets check against the oracle. VS Code's JSON grammars open one
 * rule per bracket, so a token's scopes are as many as the brackets around it, and the recorded hash, defined over every
 * token's scope text, grows with the square of the depth. Past this bound the files leave the JSON targets' sets:
 * - the two JSONTestSuite files 100000 deep would need about 5e9 scopes a line, some 40 GiB: impossible here;
 * - the 5001-deep reader case (synthetic/reader/F11.luaurc) is a trade: its line is about 2.25e9 characters of scope
 *   text, one oracle pass takes 81 s and peaks at 4.8 GiB, and the checks walk it about 40 times across the two targets.
 * Today this leaves out exactly those three; the 500-deep JSONTestSuite file stays, and the luaurc and luwu-playground
 * targets keep every file. Depth is checked on those three without the oracle instead (decided by the coordinator,
 * 2026-11-15).
 */
const JSON_DEEPEST = 1000;
// The oracle checks paths on both sides of each depth limit in the engine; the scope-list limit is the first.
if (JSON_DEEPEST <= HL_SEGMENTS_KEPT)
  throw new Error(`HL_TARGET: the oracle's depth bound ${JSON_DEEPEST} must stay above the engine's scope-list limit ${HL_SEGMENTS_KEPT}`);

/**
 * Brackets counted as they come, strings and comments included: the most open at once, which can only overstate a
 * depth, and how many are still open at the end. A bracket inside a string can hide one the grammar leaves open, so a
 * text with none left open by this count may still end inside a frame.
 */
function brackets(text: string): { readonly most: number; readonly open: number } {
  let open = 0, most = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x5b || c === 0x7b) most = Math.max(most, ++open);
    else if ((c === 0x5d || c === 0x7d) && open > 0) open--;
  }
  return { most, open };
}

/**
 * Both configuration dialects are checked on the one configuration corpus, every file in each, as a page may open any
 * file in either; a target given `deepest` leaves out the files with more brackets open at once. Its joined documents
 * take only the files that close every bracket they open (`joinWithin`).
 */
function configCorpora(name: string, lines: TargetLines, initial: string, small: string, deepest = Infinity): Corpora {
  const load = (prefix?: string) => loadManifestCorpus(LUAURC_CORPUS, prefix).filter((f) => leaveOut(name, f.file, f.text, deepest) === null);
  return {
    pinned: {
      upstream: () => load("upstream/"),
      synthetic: () => load("synthetic/"),
      conformance: () => load(),
    },
    all: () => load(),
    docs: () => {
      const corpus = load();
      const named = (file: string) => corpus.find((f) => f.file === file)!;
      // The joined documents leave out the long-line files, so a scroll or a jump meets many lines rather than one.
      const short = corpus.filter((f) => maxLine(f.text) <= LONG_LINE);
      const join = joinWithin(name, deepest);
      const paste = join("paste", "configuration written files, joined", short.filter((f) => /^synthetic\/\d/.test(f.file)));
      const M = join("M", "configuration synthetic files, joined", short.filter((f) => f.file.startsWith("synthetic/")));
      const L = join("L", "configuration corpus, joined", short);
      join.report("; XL is L twice");
      return { initial: named(initial), small: named(small), paste, M, L, XL: joined("configuration corpus, joined twice", [L, L]) };
    },
    lines,
    deepest,
    join: (label, name, files) => {
      const join = joinWithin(name, deepest);
      const doc = join(label, name, files);
      join.report();
      return doc;
    },
  };
}

const printed = new Set<string>();

/**
 * Joins configuration files into one document. Every configuration grammar opens a frame per bracket, so a file that
 * leaves brackets open would nest every file after it one level deeper (json's corpus joined once reached 1055 frames,
 * and the luaurc corpus repeated by the huge-document check reached 64,143), so the joins take only the files that close
 * every bracket they open, by `brackets`. Each file still runs alone in the checks that take single files. On a target
 * with a bound, a joined document past it fails; report() prints, once a process, how many files each left out.
 */
function joinWithin(target: string, deepest: number) {
  const leftOut: string[] = [];
  const join = (label: string, name: string, files: readonly CorpusFile[]): CorpusFile => {
    const closed = files.filter((f) => brackets(f.text).open === 0);
    leftOut.push(`${label} ${files.length - closed.length} of ${files.length}`);
    const doc = joined(name, closed);
    const { most } = brackets(doc.text);
    if (most > deepest) throw new Error(`HL_JOINED_DEPTH: ${target}'s ${name} is ${most} brackets deep, past the bound of ${deepest}`);
    return doc;
  };
  join.report = (note = "") => {
    const counts = leftOut.join(", ");
    const key = `${target}: joined ${counts}`;
    if (leftOut.length === 0 || printed.has(key)) return;
    printed.add(key);
    console.error(`joined documents on ${target} leave out the files that leave brackets open: ${counts}${note}`);
  };
  return join;
}

/** The record of a text past `deepest`, printed once a process so no run hides it; null for a text within the bound. */
function leaveOut(target: string, what: string, text: string, deepest: number): LeftOut | null {
  if (deepest === Infinity) return null;
  const depth = brackets(text).most;
  if (depth <= deepest) return null;
  const key = `${target}\n${what}`;
  if (!printed.has(key)) {
    printed.add(key);
    console.error(`left out of the oracle checks on ${target}: ${what}, ${depth} brackets deep, past the bound of ${deepest}`);
  }
  return { target, what, depth, deepest };
}

const LUAU: Corpora = {
  pinned: { conformance: () => loadTree(LUAU_CORPUS, `${LUAU_CORPUS}/tests/conformance`) },
  all: () => loadTree(LUAU_CORPUS),
  docs: () => ({
    initial: { file: "default buffer", text: LUAU_DEFAULT_BUFFER },
    small: luauFile("tests/conformance/strings.luau"),
    paste: luauFile("tests/conformance/basic.luau"),
    M: luauFile("tests/conformance/iter.luau"),
    L: luauFile("bench/tests/vibemark67/git.lua"),
    XL: luauFile("bench/tests/vibemark67/typeset.lua"),
  }),
  lines: LUAU_LINES,
  deepest: Infinity,
  join: (_label, name, files) => joined(name, files),
};

/** Every Luwu-first target is checked on the whole Luwu corpus, since a project written for one build opens on another. */
const luwu = (upstream: string): Corpora => ({
  pinned: {
    upstream: () => loadManifestCorpus(LUWU_CORPUS, "upstream/"),
    synthetic: () => loadManifestCorpus(LUWU_CORPUS, "synthetic/"),
    conformance: () => loadManifestCorpus(LUWU_CORPUS),
  },
  // Luau code is Luwu code, so a Luwu target is also checked on the whole Luau corpus.
  all: () => [...loadManifestCorpus(LUWU_CORPUS), ...loadTree(LUAU_CORPUS)],
  docs: () => {
    const corpus = loadManifestCorpus(LUWU_CORPUS);
    const named = (file: string) => {
      const found = corpus.find((f) => f.file === file);
      if (found === undefined) throw new Error(`HL_TARGET: the Luwu corpus has no ${file}`);
      return found;
    };
    const whole = joined("luwu corpus, joined", corpus);
    return {
      initial: named("synthetic/10-default-buffer.luwu"),
      small: named(`upstream/${upstream}/tests/conformance/classes_fixes_vm.luwu`),
      paste: named(`upstream/${upstream}/tests/conformance/classes.luwu`),
      M: named(`upstream/${upstream}/tests/conformance/classes_fixes_compiler.luwu`),
      L: whole,
      XL: joined("luwu corpus, joined twice", [whole, whole]),
    };
  },
  lines: LUAU_LINES,
  deepest: Infinity,
  join: (_label, name, files) => joined(name, files),
});

const CORPORA: Readonly<Record<string, Corpora>> = {
  luau: LUAU,
  luwu: luwu("luwu-aa8a44d"),
  "luau-b1398ae": LUAU,
  "luwu-b1398ae": luwu("luwu-faed473"),
  "luwu-0cee75a": luwu("luwu-f0bedbe"),
  "luwu-e9b079e": luwu("luwu-c715cd8"),
  luaurc: configCorpora("luaurc", LUAURC_LINES, "synthetic/00-config.luaurc", "synthetic/02-strings.luaurc"),
  "luwu-playground": configCorpora("luwu-playground", LUWU_PLAYGROUND_LINES, "synthetic/10-features.luwu-playground.json", "synthetic/12-strict-edges.luwu-playground.json"),
  json: configCorpora("json", JSON_LINES, VSCODE_FIXTURE, "synthetic/12-strict-edges.luwu-playground.json", JSON_DEEPEST),
  jsonc: configCorpora("jsonc", JSON_LINES, VSCODE_FIXTURE, "synthetic/01-comments.luaurc", JSON_DEEPEST),
};

export class Target extends AssetTarget {
  readonly expectedPath: string;
  readonly #corpora: Corpora;
  readonly #sets = new Map<string, CorpusFile[]>();

  constructor(name: string) {
    super(name);
    const corpora = CORPORA[name];
    if (corpora === undefined) throw new Error(`HL_TARGET: no corpus is defined for ${name}`);
    this.#corpora = corpora;
    this.expectedPath = `${EXPECTED_HASHES}/${name}.json`;
  }

  /** Whether asset G reproduces the reference provider's sealed plan, the only grammar that provider serves. */
  reproducesSealedPlan(): boolean {
    return this.pin().artifact.sha256 === createHash("sha256").update(readFileSync(SEALED_PLAN)).digest("hex");
  }

  /** Names of the sets with a recorded oracle hash: the pinned ones, then "full". */
  get pinnedSets(): string[] {
    return [...Object.keys(this.#corpora.pinned), "full"];
  }

  /** A pinned set, "full" (no line longer than LONG_LINE units) or "long" (the rest). */
  corpus(name: string): CorpusFile[] {
    let files = this.#sets.get(name);
    if (files === undefined) {
      const pinned = this.#corpora.pinned[name];
      if (pinned !== undefined) files = pinned();
      else if (name === "full") files = this.#corpora.all().filter((f) => maxLine(f.text) <= LONG_LINE);
      else if (name === "long") files = this.#corpora.all().filter((f) => maxLine(f.text) > LONG_LINE);
      else throw new Error(`HL_TARGET: ${this.name} has no corpus ${name}`);
      this.#sets.set(name, files);
    }
    return files;
  }

  /** The recorded oracle token hash of a pinned set (tools/recordCorpus.ts writes the file). */
  expected(set: string): ExpectedSet {
    const sets = (JSON.parse(readFileSync(this.expectedPath, "utf8")) as { sets: Record<string, ExpectedSet> }).sets;
    const row = sets[set];
    if (row === undefined) throw new Error(`HL_TARGET: no recorded hash for ${this.name} ${set}`);
    return row;
  }

  docs(): TargetDocs {
    return this.#corpora.docs();
  }

  /**
   * Files joined into one document by the rule the target's joined documents follow, for a check that builds its own:
   * on a configuration target, only the files that close every bracket they open, printed and checked as docs() does.
   */
  join(label: string, name: string, files: readonly CorpusFile[]): CorpusFile {
    return this.#corpora.join(label, name, files);
  }

  get lines(): TargetLines {
    return this.#corpora.lines;
  }

  /** The most brackets a checked file or built line opens at once (Infinity: no bound), as the oracle's cost grows with the square of a depth. */
  get deepest(): number {
    return this.#corpora.deepest;
  }

  /**
   * A built line past this target's depth bound, printed and returned so the check can say what it left out; null for
   * a line it checks against the oracle. Deeper lines are covered by packages/textmate's oracle-free depth gates.
   */
  leaveOut(what: string, line: string): LeftOut | null {
    return leaveOut(this.name, what, line, this.#corpora.deepest);
  }
}

export const TARGET_NAMES: readonly string[] = ASSET_TARGET_NAMES;
export const DEFAULT_TARGET = DEFAULT_ASSET_TARGET;

export function target(name: string): Target {
  return new Target(name);
}

/** The target whose main grammar is `scope`: an asset's other roots are checked on their own targets. */
export function targetOfScope(scope: string): Target {
  const name = TARGET_NAMES.find((n) => target(n).scope === scope);
  if (name === undefined) throw new Error(`HL_TARGET: no target's main grammar is ${scope}`);
  return target(name);
}

/** The target this process checks. */
export const TARGET = target(process.env.LUWU_HL_TARGET ?? DEFAULT_TARGET);
