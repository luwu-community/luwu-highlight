// Unit checks of the split topology's page grammar for lazy targets, in Bun with a fake fetch serving the build's
// files: it reads the lazy file once the first asset's canary has passed, colours each lazy target as its own asset's
// core does, shares one fetch between calls in flight and the targets of one file, forgets a failed fetch, and
// refuses a target the file does not hold.
//   bun test/pageGrammar.ts
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { buildHighlighter } from "../build/index";
import { loadLazyPageGrammar } from "../src/page/pageGrammar";
import { referenceLines } from "./reference";

const failures: string[] = [];
const check = (cond: unknown, what: string) => { if (!cond) failures.push(what); };
const ORIGIN = "https://hl.test";
const scratch = `${(process.env["LUWU_HL_SCRATCH"] ?? `${tmpdir()}/luwu-highlight`).replaceAll("\\", "/")}/loader/page-grammar-test`;
const outDir = `${scratch}/out`;
const build = await buildHighlighter({ outDir, publicPath: "/static/hl/", scratchDir: `${scratch}/build`, clean: true, lazyAssets: ["luaurc", "json"] });
const lazy = build.lazy!;
const first = (JSON.parse(build.defines["__LUWU_HL_LOADER_ASSETS__"]!) as { assetUrl: string; pin: never }[])[0]!;

// The build's files by URL, every fetch counted, the lazy file made to fail on demand.
const fetched = new Map<string, number>();
let failing = false;
(globalThis as Record<string, unknown>)["fetch"] = async (input: string) => {
  const url = new URL(String(input), ORIGIN);
  fetched.set(url.pathname, (fetched.get(url.pathname) ?? 0) + 1);
  const file = `${outDir}/${url.pathname.slice("/static/hl/".length)}`;
  const status = failing && url.pathname === lazy.url ? 503 : existsSync(file) ? 200 : 404;
  return new Response(status === 200 ? new Uint8Array(readFileSync(file)) : null, { status });
};
const count = (path: string) => fetched.get(path) ?? 0;
const load = (target: string) => loadLazyPageGrammar(first.assetUrl, first.pin, lazy.url, lazy.sha256, target);
const outcome = (p: Promise<unknown>) => p.then(() => "loaded", (e: unknown) => `failed ${String((e as Error)?.message ?? e)}`);

// 1. A failed fetch fails the calls waiting on it, once, after the first asset's canary, and keeps nothing.
failing = true;
const failed = await Promise.all([outcome(load("json")), outcome(load("luaurc"))]);
check(failed.every(o => o.startsWith("failed HL_LAZY_FETCH")) && count(lazy.url) === 1 && count(first.assetUrl) === 1,
  `two loads on a failed fetch: ${failed}, ${count(lazy.url)} lazy and ${count(first.assetUrl)} asset fetches`);

// 2. The next calls fetch once more between them; every target of the file comes from that one fetch.
failing = false;
const JSON_TEXT = "{\n  \"name\": \"luwu\", // a comment\n  \"list\": [1, true, null, \"two\"]\n}";
const LUAURC_TEXT = "{\n  \"languageMode\": \"strict\", // mode\n  \"lint\": { \"*\": true },\n  'aliases': {}\n}";
const cases = [
  ["json", "json", "source.json", JSON_TEXT],
  ["json.comments", "json", "source.json.comments", JSON_TEXT],
  ["luaurc", "luaurc", "source.luaurc", LUAURC_TEXT],
  ["luwu-playground", "luaurc", "source.luwu-playground", LUAURC_TEXT],
] as const;
const grammars = await Promise.all(cases.map(([target]) => load(target).catch(() => null)));
check(count(lazy.url) === 2 && count(first.assetUrl) === 1, `four targets after a failure: ${count(lazy.url)} lazy and ${count(first.assetUrl)} asset fetches`);

// 3. Each target's page grammar colours as its own asset's core does.
for (const [i, [target, asset, scope, text]] of cases.entries()) {
  const g = grammars[i];
  let state = g?.initial;
  const got = g ? text.split("\n").map(line => { const r = g.tokenizeLinePacked(line, state!); state = r.endState; return Array.from(r.pairs).join(","); }) : null;
  const want = await referenceLines(asset, scope, text);
  check(JSON.stringify(got) === JSON.stringify(want) && want.some(l => l !== ""), `the ${target} page grammar: ${JSON.stringify(got)} where its asset gives ${JSON.stringify(want)}`);
}

// 4. A target the file does not hold is refused, with no fetch.
const missing = await outcome(load("toml"));
check(missing.startsWith("failed ENG_NO_TARGET") && count(lazy.url) === 2, `a target outside the file: ${missing}, ${count(lazy.url)} fetches`);

if (failures.length > 0) { for (const f of failures) console.log(`FAIL ${f}`); console.log(`PAGE GRAMMAR UNITS FAILED (${failures.length})`); process.exit(1); }
console.log("PAGE GRAMMAR UNITS OK");
process.exit(0);
