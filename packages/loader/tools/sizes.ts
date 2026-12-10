// Download table, RD2's method (Claim 5): Node zlib gzip level 9 and Brotli
// quality 11, each asset compressed on its own, scope P = what the highlighter
// path needs. Run with Node (Bun's zlib gives different gzip bytes):
//   node tools/sizes.ts
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { DIST, GENERATED, SCRATCH } from "./paths.ts";

const lexical = readdirSync(`${DIST}/_astro/lexical`);
const pageChunks = readdirSync(`${DIST}/_astro`).filter(f => f.endsWith(".js"));
const pageGrammarChunk = pageChunks.find(f => f.startsWith("pageGrammar"))!;
const pageChunk = pageChunks.find(f => f !== pageGrammarChunk)!;
const find = (prefix: string) => `_astro/lexical/${lexical.find(f => f.startsWith(`${prefix}-`))!}`;
const manifest = JSON.parse(readFileSync(`${GENERATED}/manifest.json`, "utf8"));

interface Row { asset: string; file: string; raw: number; gzip: number; brotli: number }
function row(asset: string, file: string, bytes: Buffer): Row {
  return {
    asset, file, raw: bytes.byteLength,
    gzip: gzipSync(bytes, { level: 9 }).byteLength,
    brotli: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.byteLength } }).byteLength,
  };
}
const file = (asset: string, path: string) => row(asset, path, readFileSync(`${DIST}/${path}`));

const worker = file("worker chunk: TM core interpreter, minimal exact core, staged facade, ENG engine, ED worker host, product selector + canary", find("worker"));
const asset = file("asset G: grammar + grammar-indexed plan (pinned)", find("asset-g"));
const head = row("inline head script (worker start, asset fetch, cache open)", "index.html <script>", Buffer.from(manifest.headScript));
const accel = file("accelerator chunk: PROV's full provider (data: the shared asset G)", find("accel"));
const tmFull = file("tm-full chunk: TM's full interpreter (intra-line incremental, fast-forward), after first paint", find("tm-full"));
const supervisor = row("page supervisor alone (product, verbatim; ships inside the page bundle)", "<scratch>/loader/site/src/generated/supervisor.min.js", readFileSync(`${GENERATED}/supervisor.min.js`));
const pageGrammar = file("page grammar chunk: TM core + PROV provider for the page engine, after first paint (not scope P)", `_astro/${pageGrammarChunk}`);
const onigJs = file("Oniguruma fallback chunk (lazy, failure path only)", find("onig-fallback"));
const onigWasm = file("onig.wasm (lazy, failure path only)", find("onig"));
const page = file("page bundle: CodeMirror + ED extension + supervisor + page glue (not scope P)", `_astro/${pageChunk}`);
const html = file("index.html (prerender, seed, head script, CSS)", "index.html");

const sum = (name: string, rows: Row[]): Row => ({ asset: name, file: "", raw: rows.reduce((n, r) => n + r.raw, 0), gzip: rows.reduce((n, r) => n + r.gzip, 0), brotli: rows.reduce((n, r) => n + r.brotli, 0) });
const scopeP = sum("scope P (critical path: worker chunk + asset G + head script)", [worker, asset, head]);
const withSupervisor = sum("scope P + page supervisor", [worker, asset, head, supervisor]);
const withAccel = sum("scope P + tm-full + accelerator (first-visit total of the worker graph)", [worker, asset, head, tmFull, accel]);

const references = [
  { name: "today, landed path (RD2 Claim 5)", gzip: 110_555, brotli: 81_931 },
  { name: "Luau Playground as shipped (RD2: G1 one-chunk reconstruction)", gzip: 24_718, brotli: 22_048 },
  { name: "Luau Playground, rolldown/oxc like its build (BA)", gzip: 23_073, brotli: 20_525 },
  { name: "Luau Playground, same minifier as ours: mangle + terser (RE2)", gzip: 22_544, brotli: 20_113 },
  { name: "BA smallest path (no provider facade or tokenize step; RE2)", gzip: 24_854, brotli: 22_019 },
];
const compare = (r: Row) => references.map(ref => ({ against: ref.name, gzip: `${r.gzip - ref.gzip >= 0 ? "+" : ""}${r.gzip - ref.gzip} (${((r.gzip / ref.gzip) * 100).toFixed(1)}%)`, brotli: `${r.brotli - ref.brotli >= 0 ? "+" : ""}${r.brotli - ref.brotli} (${((r.brotli / ref.brotli) * 100).toFixed(1)}%)` }));

const out = { method: "Node zlib gzip-9, Brotli-11, per asset", node: process.version, rows: [worker, asset, head, scopeP, supervisor, withSupervisor, tmFull, accel, withAccel, onigJs, onigWasm, pageGrammar, page, html], references, scopeP: compare(scopeP), scopePWithSupervisor: compare(withSupervisor), scopePWithAccelerator: compare(withAccel) };
mkdirSync(`${SCRATCH}/results`, { recursive: true });
writeFileSync(`${SCRATCH}/results/sizes.json`, JSON.stringify(out, null, 1));
console.table(out.rows.map(r => ({ asset: r.asset.slice(0, 70), raw: r.raw, gzip: r.gzip, brotli: r.brotli })));
console.table(out.scopeP);
console.table(out.scopePWithSupervisor);
console.table(out.scopePWithAccelerator);
