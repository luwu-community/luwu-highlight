// Unit checks of the lazy file and its build: one file, named by its content and valid JSON, carries the lazy assets'
// exact bytes and pins; its reader refuses a changed or cut file; the build points the first asset's worker at it and
// no other, gives the page one lazy record with one identity, and refuses lazy targets that another asset serves. Its
// prerender serves the lazy targets under that identity, with their own assets' colours, as createPrerenderer does
// given the same lazy assets. A build with no lazy assets carries no pointer at all.
//   bun test/lazy.ts
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { buildHighlighter, createPrerenderer, highlighterAssets } from "../build/index";
import { readLazyFile, writeLazyFile } from "../src/lazyFile";
import { assetTarget } from "../../provider/build/targets.ts";

const failures: string[] = [];
const check = (cond: unknown, what: string) => { if (!cond) failures.push(what); };
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const scratch = `${(process.env["LUWU_HL_SCRATCH"] ?? `${tmpdir()}/luwu-highlight`).replaceAll("\\", "/")}/loader/lazy-test`;
const refusal = async (run: () => Promise<unknown>): Promise<string> => {
  try { await run(); return "none"; } catch (e) { return String((e as Error)?.message ?? e); }
};
const LAZY = ["luaurc", "json"];
const LAZY_TARGETS = ["luaurc", "luwu-playground", "json", "json.comments"];

// 1. The file: content-named, valid JSON, each asset's exact bytes and pin in the order the build named them.
const build = await buildHighlighter({
  outDir: `${scratch}/out`, publicPath: "/static/hl/", scratchDir: `${scratch}/build`, clean: true, extraAssets: ["luwu-b1398ae"], lazyAssets: LAZY,
});
const lazy = build.lazy;
check(lazy !== null && lazy !== undefined, "a build with lazy assets reports no lazy file");
if (lazy) {
  const bytes = new Uint8Array(readFileSync(`${scratch}/out/${lazy.file}`));
  check(lazy.file === `lazy-${sha(bytes).slice(0, 10)}.json` && build.files.lazy === lazy.file, `the lazy file is not named by its content: ${lazy.file}`);
  check(lazy.url === `/static/hl/${lazy.file}` && lazy.sha256 === sha(bytes), `the lazy file's URL or hash: ${lazy.url} ${lazy.sha256}`);
  let parsed: unknown = null;
  try { parsed = JSON.parse(new TextDecoder().decode(bytes)); } catch { /* checked below */ }
  check(Array.isArray(parsed) && parsed.length === LAZY.length + 1, "the lazy file is not one JSON array of the pins and each asset");
  const entries = await readLazyFile(bytes, sha(bytes));
  check(entries.length === LAZY.length, `the reader found ${entries.length} assets`);
  for (const [i, name] of LAZY.entries()) {
    const target = assetTarget(name);
    check(entries[i] !== undefined && sha(entries[i]!.bytes) === sha(target.assetBytes()), `asset ${i} is not ${name}'s exact bytes`);
    check(entries[i] !== undefined && JSON.stringify(entries[i]!.pin) === JSON.stringify(target.pin()), `asset ${i}'s pin is not ${name}'s`);
  }
  check(sha(writeLazyFile(entries)) === sha(bytes), "writing the entries read back does not give the same file");
  check(JSON.stringify(lazy.targets) === JSON.stringify(LAZY_TARGETS), `the lazy targets: ${JSON.stringify(lazy.targets)}`);
  check(JSON.stringify(lazy.assets) === JSON.stringify(LAZY), `the lazy assets: ${JSON.stringify(lazy.assets)}`);

  // 2. One identity for the file: its content, with the same TM build, role classifier and stylesheet as the assets'.
  const suffix = (key: string) => key.slice(key.indexOf("."));
  check(lazy.identity.key === `g${sha(bytes).slice(0, 16)}${suffix(build.identity.key)}`, `the lazy identity does not name the file: ${lazy.identity.key}`);
  const reported = new Map(highlighterAssets().map(a => [a.name, a.identity.grammars]));
  for (const target of LAZY_TARGETS) {
    const own = (lazy.identity.grammars[target] ?? []).map(g => g.gitBlob);
    const from = LAZY.map(name => reported.get(name)?.[target]).find(g => g !== undefined)?.map(g => g.gitBlob);
    check(own.length > 0 && JSON.stringify(own) === JSON.stringify(from), `the ${target} target's grammar files: ${JSON.stringify(own)}`);
  }

  // 3. The pointer: in the first asset's worker only; the page gets the URL, the hash, the identity and the targets.
  const workerText = (i: number) => readFileSync(`${scratch}/out/${build.assetBuilds[i]!.files.worker}`, "utf8");
  check(workerText(0).includes(lazy.url) && workerText(0).includes(lazy.sha256), "the first asset's worker does not point at the lazy file");
  check(!workerText(1).includes("lazy-") && !workerText(1).includes(lazy.sha256), "another asset's worker points at the lazy file");
  const record = JSON.parse(build.defines["__LUWU_HL_LOADER_LAZY__"] ?? "null");
  check(JSON.stringify(record) === JSON.stringify({ url: lazy.url, sha256: lazy.sha256, identity: lazy.identity.key, targets: LAZY_TARGETS }),
    `the page's lazy record: ${JSON.stringify(record)}`);

  // 4. The reader refuses a changed byte and a file cut short, each under its own hash.
  const changed = bytes.slice();
  changed[changed.length - 3] ^= 1;
  check((await refusal(() => readLazyFile(changed, sha(bytes)))).startsWith("HL_LAZY_HASH"), "a changed lazy file was read");
  const cut = bytes.slice(0, bytes.length - 40);
  check((await refusal(() => readLazyFile(cut, sha(cut)))).startsWith("HL_LAZY_FORMAT"), "a lazy file cut short was read");
}

// 4a. Every define a worker file reads is set by the build: none is left as a name.
for (const a of build.assetBuilds) {
  const text = readFileSync(`${scratch}/out/${a.files.worker}`, "utf8");
  const left = [...new Set(text.match(/__LUWU_HL_\w+__/g) ?? [])];
  check(left.length === 0, `the ${a.name} worker reads defines the build never set: ${left}`);
}

// 4b. The prerender of a lazy target: the lazy file's identity, its own asset's colours, and the same from
// createPrerenderer given the same lazy assets; the first asset's targets keep theirs.
if (lazy) {
  const TEXT = "{\n  \"languageMode\": \"strict\", // mode\n  \"aliases\": {}\n}";
  const alone = await createPrerenderer({ scratchDir: `${scratch}/prerender`, lazyAssets: LAZY });
  for (const [target, asset] of [["json", "json"], ["json.comments", "json"], ["luaurc", "luaurc"], ["luwu-playground", "luaurc"]] as const) {
    let got = "";
    try {
      const p = build.prerender(TEXT, { target });
      const own = await createPrerenderer({ scratchDir: `${scratch}/prerender`, asset });
      const want = own.prerender(TEXT, { target });
      got = p.seed.identity !== `${lazy.identity.key}#${target}` ? `identity ${p.seed.identity}`
        : JSON.stringify(p.seed.pairs) !== JSON.stringify(want.seed.pairs) ? "colours other than its asset's"
        : !p.block.includes(`data-lw-identity="${lazy.identity.key}"`) ? "a static block under another identity"
        : JSON.stringify(alone.prerender(TEXT, { target }).seed) !== JSON.stringify(p.seed) ? "createPrerenderer's differs"
        : "ok";
    } catch (e) {
      got = String((e as Error)?.message ?? e);
    }
    check(got === "ok", `the ${target} prerender: ${got}`);
  }
  check(build.prerender("local a = 1", { target: "luwu" }).seed.identity === `${build.identity.key}#luwu`, "the first asset's prerender changed identity");
  check(LAZY_TARGETS.every(t => build.targets.includes(t) && alone.targets.includes(t)), `the prerender's targets: ${build.targets}, ${alone.targets}`);
}

// 5. Refusals before anything is written: a lazy target another asset serves, or one asset named twice.
const refused = (lazyAssets: string[], asset?: string) => refusal(() =>
  buildHighlighter({ outDir: `${scratch}/refused`, publicPath: "/static/hl/", scratchDir: `${scratch}/build-refused`, ...(asset ? { asset } : {}), lazyAssets }));
check((await refused(["json", "jsonc"])).startsWith("HL_LAZY_TARGETS"), "two lazy assets serving the same targets were built");
check((await refused(["luau"])).startsWith("HL_LAZY_TARGETS"), "a lazy asset serving the first asset's targets was built");
check((await refused(["luwu"], "luwu")).startsWith("HL_ASSETS"), "an asset named both eager and lazy was built");

// 6. No lazy assets: no file, no record, and the worker carries an empty pointer.
const plain = await buildHighlighter({ outDir: `${scratch}/plain`, publicPath: "/static/hl/", scratchDir: `${scratch}/build-plain`, clean: true });
check(plain.lazy === null && plain.files.lazy === undefined, "a build without lazy assets reports a lazy file");
check(plain.defines["__LUWU_HL_LOADER_LAZY__"] === "null", `a build without lazy assets gives the page a lazy record: ${plain.defines["__LUWU_HL_LOADER_LAZY__"]}`);
check(!readFileSync(`${scratch}/plain/${plain.files.worker}`, "utf8").includes("lazy-"), "a build without lazy assets points its worker at a lazy file");

if (failures.length > 0) { for (const f of failures) console.log(`FAIL ${f}`); console.log(`LAZY UNITS FAILED (${failures.length})`); process.exit(1); }
console.log("LAZY UNITS OK");
process.exit(0);
