// Unit checks of the worker entry's lazy targets, run unbundled in Bun on a fake worker scope (globalThis), with the
// build's files served by a fake fetch and the start-up driven by the product supervisor. Its identity names its asset
// and the lazy file. Prefetches in flight share one fetch and one answer, which names their attempts and carries an
// HL_ code when it failed, the fetch or a later step; a failed fetch
// refuses the opens waiting on it, once each, and keeps nothing, so opens
// that come together after it share one new fetch; a lazy target colours exactly as its own asset's core does; other
// lazy targets and later opens fetch nothing; a prefetch answers at once when the file is served; a long line of a
// lazy target waits for that asset's full tier and gets exact colours from it. With
// --oniguruma the worker starts on the Oniguruma provider, which runs the lazy grammars on its one lib, with no tiers.
//   bun test/worker.ts [--oniguruma]
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { buildHighlighter } from "../build/index";
import { referenceLines as reference } from "./reference";

const failures: string[] = [];
const check = (cond: unknown, what: string) => { if (!cond) failures.push(what); };
const tick = (ms = 0) => new Promise<void>(r => setTimeout(r, ms));
const ORIGIN = "https://hl.test";
const ONIGURUMA = process.argv.includes("--oniguruma");
const scratch = `${(process.env["LUWU_HL_SCRATCH"] ?? `${tmpdir()}/luwu-highlight`).replaceAll("\\", "/")}/loader/worker-test${ONIGURUMA ? "-onig" : ""}`;
const outDir = `${scratch}/out`;
const build = await buildHighlighter({ outDir, publicPath: "/static/hl/", scratchDir: `${scratch}/build`, clean: true, lazyAssets: ["luaurc", "json"] });
const lazy = build.lazy!;

// 1. The fake scope: the build's files by URL, every fetch counted, a path made to fail on demand.
const fetched = new Map<string, number>();
const failing = new Set<string>();
const g = globalThis as Record<string, unknown>;
g["location"] = { origin: ORIGIN };
g["fetch"] = async (input: string) => {
  const url = new URL(String(input), ORIGIN);
  fetched.set(url.pathname, (fetched.get(url.pathname) ?? 0) + 1);
  const file = `${outDir}/${url.pathname.slice("/static/hl/".length)}`;
  const status = failing.has(url.pathname) ? 503 : existsSync(file) ? 200 : 404;
  const bytes = status === 200 ? new Uint8Array(readFileSync(file)) : new Uint8Array(0);
  const type = url.pathname.endsWith(".wasm") ? "application/wasm" : "application/json";
  return {
    type: "basic", status, ok: status === 200, url: url.href, redirected: false,
    headers: new Headers({ "content-type": type, "content-length": String(bytes.length) }),
    body: new Response(bytes).body, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
};
const fromWorker: { t?: string; type?: string; [k: string]: unknown }[] = [];
const listeners = new Set<(e: { data: unknown }) => void>();
g["postMessage"] = (m: unknown) => { fromWorker.push(m as never); for (const l of [...listeners]) l({ type: "message", data: m, preventDefault() {} } as never); };
const toWorker = (m: unknown) => (g["onmessage"] as (e: { data: unknown }) => void)({ data: m });

// 2. The worker's defines as its build gives them, its lazy chunks as their sources, then the entry.
Object.assign(g, {
  __LUWU_HL_LOADER_IDENTITY__: build.identity.key, __LUWU_HL_ACCEL_FILE__: "./accelerator.ts", __LUWU_HL_ONIG_FILE__: "./oniguruma.ts",
  __LUWU_HL_TMFULL_FILE__: "", __LUWU_HL_ASSET_PATH__: build.assetUrl, __LUWU_HL_WASM_PATH__: `/static/hl/${build.files.onig}`,
  __LUWU_HL_LAZY_PATH__: lazy.url, __LUWU_HL_LAZY_SHA256__: lazy.sha256, __LUWU_HL_LAZY_DEADLINE_MS__: 60_000,
});
await import("../src/worker/main");
const { createLexicalWorkerSupervisor } = await import("../src/product/worker/supervisor");
const pageAssets = JSON.parse(build.defines["__LUWU_HL_LOADER_ASSETS__"]!) as { s4: never }[];
const supervisor = createLexicalWorkerSupervisor({
  createWorker: () => ({
    addEventListener: (type: string, l: never) => { if (type === "message") listeners.add(l); },
    removeEventListener: (type: string, l: never) => { if (type === "message") listeners.delete(l); },
    postMessage: toWorker,
    terminate: () => {},
  }),
  scheduler: { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (h: unknown) => clearTimeout(h as number) },
  deadlineMilliseconds: 60_000,
  assets: pageAssets[0]!.s4,
  ...(ONIGURUMA ? { policy: "force-oniguruma" as const } : {}),
});
const started = await supervisor.start().then(r => r.provider, (e: { code?: string }) => `failed ${e?.code}`);
check(started === (ONIGURUMA ? "oniguruma" : "javascript"), `the worker started on ${started}`);
toWorker({ k: "init", shared: null, debug: {}, provisional: false });
for (let i = 0; i < 100 && !fromWorker.some(m => m.t === "ready"); i++) await tick(5);
const identity = String(fromWorker.find(m => m.t === "ready")?.["identity"]);
check(identity.includes(build.identity.key) && identity.includes(lazy.sha256), `the first worker's identity names its asset and the lazy file: ${identity}`);

// 3. A document's exact lines once settled, as its batches left them.
let nextDoc = 1;
async function colours(target: string, text: string, docId = nextDoc++): Promise<{ docId: number; lines: string[] | string }> {
  const mark = fromWorker.length;
  const lineCount = text.split("\n").length;
  toWorker({ k: "req", req: { t: "open", docId, version: 0, text, vpFrom: 0, vpTo: lineCount, wantStates: false, guess: false, target } });
  for (let i = 0; i < 400; i++) {
    const mine = fromWorker.slice(mark).filter(m => m["docId"] === docId);
    const error = mine.find(m => m.t === "error");
    if (error) return { docId, lines: `${error["code"]} ${error["message"]}` };
    if (mine.some(m => m.t === "settled")) {
      const lines: string[] = Array.from({ length: lineCount }, () => "");
      for (const b of mine.filter(m => m.t === "batch") as unknown as { firstLine: number; lineCount: number; pairs: Uint32Array; prefix: Uint32Array }[]) {
        for (let k = 0; k < b.lineCount; k++) lines[b.firstLine + k] = Array.from(b.pairs.subarray(b.prefix[k]!, b.prefix[k + 1]!)).join(",");
      }
      return { docId, lines };
    }
    await tick(5);
  }
  return { docId, lines: "no answer" };
}
const lazyFetches = () => fetched.get(lazy.url) ?? 0;
const lazyReplies = () => fromWorker.filter(m => m.t === "lazy");

// 4. Nothing lazy is fetched for the worker's own targets.
const luwu = await colours("luwu", "local a = 1 -- note\nreturn a");
check(Array.isArray(luwu.lines) && luwu.lines.some(l => l !== ""), `the luwu view got no colours: ${luwu.lines}`);
check(lazyFetches() === 0, `the lazy file was fetched for the worker's own target: ${lazyFetches()}`);

// 5. Prefetches in flight share one fetch and one answer, which names each of their attempts; a failed one keeps nothing.
const JSON_TEXT = "{\n  \"name\": \"luwu\", // a comment\n  \"list\": [1, true, null, \"two\"]\n}";
failing.add(lazy.url);
for (let i = 0; i < 3; i++) toWorker({ t: "prefetch", attempt: i + 1 });
for (let i = 0; i < 100 && lazyReplies().length < 1; i++) await tick(5);
await tick(20);
check(lazyFetches() === 1 && lazyReplies().length === 1 && lazyReplies()[0]?.["ok"] === false && lazyReplies()[0]?.["code"] === "HL_LAZY_FETCH"
  && JSON.stringify(lazyReplies()[0]?.["attempts"]) === "[1,2,3]", `three prefetches on a failed fetch: ${JSON.stringify(lazyReplies())} after ${lazyFetches()} fetches`);

// 5b. A failure other than the fetch's is answered with an HL_ code too, naming only the attempts that joined it.
failing.delete(lazy.url);
const subtle = globalThis.crypto.subtle as unknown as { digest?: unknown };
subtle.digest = () => Promise.reject(new Error("digest gone"));
toWorker({ t: "prefetch", attempt: 4 });
for (let i = 0; i < 100 && lazyReplies().length < 2; i++) await tick(5);
delete subtle.digest;
check(lazyFetches() === 2 && JSON.stringify(lazyReplies()[1]) === JSON.stringify({ t: "lazy", ok: false, code: "HL_LAZY_LOAD", attempts: [4] }),
  `a failure after the fetch: ${JSON.stringify(lazyReplies()[1])} after ${lazyFetches()} fetches`);
failing.add(lazy.url);

// 6. Opens on a failed fetch fetch again, once for all of them, and are each refused once with the fetch's code; a
// refused document's later requests are dropped without an error. Re-opened together once the file can be had, they
// share one fetch and colour exactly.
const refused = await Promise.all([0, 1, 2].map(() => colours("json", JSON_TEXT)));
check(lazyFetches() === 3 && refused.every(r => r.lines === "ENG_NO_TARGET HL_LAZY_FETCH 503") && JSON.stringify(lazyReplies()[2]?.["attempts"]) === "[]",
  `three opens on a failed fetch: ${JSON.stringify(refused.map(r => r.lines))}, ${JSON.stringify(lazyReplies()[2])}, ${lazyFetches()} fetches`);
const errorsAfter = fromWorker.filter(m => m.t === "error").length;
toWorker({ k: "req", req: { t: "edit", docId: refused[0]!.docId, version: 1, changes: [] } });
await tick(20);
check(fromWorker.filter(m => m.t === "error").length === errorsAfter, `a refused document's edit was answered: ${JSON.stringify(fromWorker.slice(-1))}`);
failing.delete(lazy.url);
const reopened = await Promise.all(refused.map(r => colours("json", JSON_TEXT, r.docId)));
const jsonWant = await reference("json", "source.json", JSON_TEXT);
check(lazyFetches() === 4 && reopened.every(r => JSON.stringify(r.lines) === JSON.stringify(jsonWant)),
  `three refused documents re-opened: ${JSON.stringify(reopened.map(r => r.lines))}, ${lazyFetches()} fetches`);
check(lazyReplies().at(-1)?.["ok"] === true, `the served file was not announced: ${JSON.stringify(lazyReplies().at(-1))}`);

// 7. Each lazy target colours as its own asset does, from the one fetch.
const LUAURC_TEXT = "{\n  \"languageMode\": \"strict\", // mode\n  \"lint\": { \"*\": true },\n  'aliases': {}\n}";
for (const [target, asset, scope, text] of [
  ["json", "json", "source.json", JSON_TEXT],
  ["json.comments", "json", "source.json.comments", JSON_TEXT],
  ["luaurc", "luaurc", "source.luaurc", LUAURC_TEXT],
  ["luwu-playground", "luaurc", "source.luwu-playground", LUAURC_TEXT],
] as const) {
  const got = await colours(target, text);
  const want = await reference(asset, scope, text);
  check(JSON.stringify(got.lines) === JSON.stringify(want) && want.some(l => l !== ""), `the ${target} view: ${JSON.stringify(got.lines)} where its asset gives ${JSON.stringify(want)}`);
}
check(JSON.stringify((await colours("json.comments", LUAURC_TEXT)).lines) !== JSON.stringify(await reference("luaurc", "source.luaurc", LUAURC_TEXT)),
  "the luaurc and JSON grammars colour the test text alike, so the lines above cannot tell the targets apart");
check(lazyFetches() === 4, `later lazy opens fetched again: ${lazyFetches()}`);

// 8. A prefetch once the file is served answers at once, with no fetch.
const before = lazyReplies().length;
toWorker({ t: "prefetch" });
check(lazyReplies().length === before + 1 && lazyReplies().at(-1)?.["ok"] === true && lazyFetches() === 4, `a prefetch of a served file: ${JSON.stringify(lazyReplies().slice(before))}, ${lazyFetches()} fetches`);

// 9. A long line of a lazy target is exact: on the JavaScript provider it waits for that asset's full tier, which
// follows the main one's; the Oniguruma provider has no tiers.
const long = `{"k": [${Array.from({ length: 700 }, (_, i) => `"s${i}"`).join(", ")}]}`;
check(long.length >= 2000, `the long line has ${long.length} units`);
const longGot = await colours("json", long);
check(JSON.stringify(longGot.lines) === JSON.stringify(await reference("json", "source.json", long)), `the long JSON line: ${String(longGot.lines).slice(0, 80)}`);
toWorker({ t: "stats" });
await tick(5);
const stats = fromWorker.filter(m => m.t === "stats").at(-1)?.["stats"] as { tier?: string; acceleratorCanary?: string; fullTiers?: string[] } | undefined;
const tiers = ONIGURUMA ? { tier: "core", canary: "not-run", each: ["idle", "idle", "idle"] } : { tier: "full", canary: "passed", each: ["ready", "ready", "ready"] };
check(stats?.tier === tiers.tier && stats.acceleratorCanary === tiers.canary, `the main tier: ${JSON.stringify(stats && { tier: stats.tier, canary: stats.acceleratorCanary })}`);
check(JSON.stringify(stats?.fullTiers) === JSON.stringify(tiers.each), `each served asset's full tier: ${JSON.stringify(stats?.fullTiers)}`);

if (failures.length > 0) { for (const f of failures) console.log(`FAIL ${f}`); console.log(`WORKER UNITS FAILED (${failures.length})`); process.exit(1); }
console.log("WORKER UNITS OK");
process.exit(0);
