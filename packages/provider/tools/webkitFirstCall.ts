// First-call WebKit parity (oniguruma-to-es#45 exposure).
//   bun tools/webkitFirstCall.ts [corpora=conformance,long]
// One fresh Playwright WebKit browser and page per corpus set of the target, one at a time. The page fetches
// asset G, creates the provider, takes the grammars from it, and tokenizes the set twice with release
// vscode-textmate; both passes, every RegExp's first calls included, must give the (?WDS) Oniguruma token hash
// computed here in Bun.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

import { corpus, loadOracle, oracleTokenHash } from "./exactnessParts.ts";
import { loadPlaywright } from "../../../tools/shared/playwright.ts";
import { PACKAGES, SCRATCH as SCRATCH_ROOT, VTM_RELEASE } from "../../../tools/shared/paths.ts";
import { TARGET } from "../../../tools/shared/targets.ts";

const names = (process.argv[2] ?? "conformance,long").split(",");
const ROOT = import.meta.dir.replaceAll("\\", "/");
const SCRATCH = `${SCRATCH_ROOT}/provider/webkit`;
mkdirSync(SCRATCH, { recursive: true });

await loadOracle();
const corpora: Record<string, string[][]> = {};
const expected: Record<string, string> = {};
for (const name of names) {
  corpora[name] = corpus(name);
  expected[name] = oracleTokenHash(name);
}

const HASH_SRC = `function(tm, grammar, docs){let h=2166136261>>>0,tokens=0;const fnv=function(h,s){for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)>>>0;}return h;};for(const lines of docs){let st=tm.INITIAL;for(const line of lines){const r=grammar.tokenizeLine(line,st,0);st=r.ruleStack;tokens+=r.tokens.length;for(const t of r.tokens)h=fnv(h,t.startIndex+":"+t.scopes.join(" ")+";");h=fnv(h,"\\n");}}return {hash:h.toString(16),tokens};}`;
const entry = `${SCRATCH}/entry.ts`;
writeFileSync(entry, `import * as tm from ${JSON.stringify(VTM_RELEASE)};
import { createSealedJsProviderFactory, providerGrammars, FEATURES } from ${JSON.stringify(`${ROOT}/../src/index.ts`)};
import { toTextMateOnigLib } from ${JSON.stringify(`${ROOT}/../src/textMateAdapter.ts`)};
import { supplyGrammars } from ${JSON.stringify(`${PACKAGES}/textmate/src/supply.ts`)};
const hashPass = ${HASH_SRC};
(async () => {
  try {
    const name = new URLSearchParams(location.search).get("corpus");
    const [asset, docs] = await Promise.all([fetch("/asset").then((r) => r.arrayBuffer()), fetch("/corpus/" + name).then((r) => r.json())]);
    const t0 = performance.now();
    const provider = await createSealedJsProviderFactory(${JSON.stringify(TARGET.pin())}).create({ artifactBytes: new Uint8Array(asset) });
    const registry = new tm.Registry({ onigLib: Promise.resolve(toTextMateOnigLib(provider)), loadGrammar: supplyGrammars(providerGrammars(provider)) });
    const grammar = await registry.loadGrammar(${JSON.stringify(TARGET.scope)});
    const first = hashPass(tm, grammar, docs);
    const firstMs = performance.now() - t0;
    const second = hashPass(tm, grammar, docs);
    (window as any).__result = { first, second, firstMs, features: FEATURES, ua: navigator.userAgent };
  } catch (e) { (window as any).__result = { error: String((e && e.stack) || e) }; }
})();
`);
const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "esm", outdir: SCRATCH, naming: "page.js", minify: false });
if (!built.success) { for (const log of built.logs) console.error(log); process.exit(1); }
const pageJs = readFileSync(`${SCRATCH}/page.js`);
const html = `<!doctype html><meta charset="utf-8"><title>provider first call</title><script type="module" src="/page.js"></script>`;
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
  const url = new URL(req.url);
  if (url.pathname === "/") return new Response(html, { headers: { "content-type": "text/html" } });
  if (url.pathname === "/page.js") return new Response(pageJs, { headers: { "content-type": "text/javascript" } });
  if (url.pathname === "/asset") return new Response(readFileSync(TARGET.asset));
  if (url.pathname.startsWith("/corpus/")) return Response.json(corpora[url.pathname.slice(8)]);
  return new Response("no", { status: 404 });
} });
const driver = loadPlaywright();
const rows: unknown[] = [];
let failed = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
try {
  for (const name of names) {
    const browser = await driver.launch("webkit");
    try {
      const context = await browser.newContext({ viewport: null });
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${server.port}/?corpus=${name}`);
      await page.waitForFunction(() => (window as any).__result, null, { timeout: 600_000 });
      const r = await page.evaluate(() => (window as any).__result);
      const ok = !r.error && r.first.hash === expected[name] && r.second.hash === expected[name];
      if (!ok) failed = true;
      rows.push({ corpus: name, version: browser.version(), expected: expected[name], first: r.first?.hash, second: r.second?.hash, tokens: r.first?.tokens, firstPassWithInitMs: r.firstMs ? Math.round(r.firstMs) : null, features: r.features, ok, error: r.error ?? null });
    } finally { await Promise.race([Promise.resolve().then(() => browser.close()).catch(() => {}), sleep(15000)]); }
  }
} finally { server.stop(true); }
console.log(JSON.stringify({ mode: "webkit-firstcall", target: TARGET.name, freshBrowserAndPagePerCorpus: true, bundleSha256: createHash("sha256").update(pageJs).digest("hex"), revisions: driver.revisions, rows, ok: !failed }));
process.exit(failed ? 1 : 0);
