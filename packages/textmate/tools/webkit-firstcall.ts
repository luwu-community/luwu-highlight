// First-call WebKit parity for packages/textmate.
// Usage: bun tools/webkit-firstcall.ts <scratchDir> [checks=1]
// Each check launches a fresh Playwright WebKit browser and page. The page's first pass over a corpus (provider
// creation, grammar load and every RegExp's first calls) uses one API: tokenizeLine (token hash) or
// tokenizeLinePacked (role-pair hash); a second pass uses the other. Both must equal hashes computed in Bun
// from the release vscode-textmate with (?WDS) Oniguruma (role pairs through the C1 classifier and C2 packing).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { splitLines } from "../../../tools/shared/corpus.ts";
import { TM as rel, oracleGrammar as loadOracleGrammar } from "../../../tools/shared/oracle.ts";
import { loadPlaywright } from "../../../tools/shared/playwright.ts";
import { PACKAGES } from "../../../tools/shared/paths.ts";
import { TARGET } from "../../../tools/shared/targets.ts";
import { classify } from "../src/roles.ts";

const [scratch, checksArg] = process.argv.slice(2);
if (!scratch) throw new Error("usage: bun webkit-firstcall.ts <scratchDir> [checks]");
const checks = Number(checksArg ?? 1);
const PKG = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const corpus = (name: string) => TARGET.corpus(name).map(f => splitLines(f.text));
// Plain JavaScript shared by Bun and the page: the bench token hash, and an FNV hash over packed pairs.
const HASH_SRC = `function(INITIAL, grammar, docs, api){let h=2166136261>>>0,n=0;const fnv=function(h,s){for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)>>>0;}return h;};for(const lines of docs){let st=INITIAL;for(const line of lines){if(api==="line"){const r=grammar.tokenizeLine(line,st,0);st=r.ruleStack;n+=r.tokens.length;for(const t of r.tokens)h=fnv(h,t.startIndex+":"+t.scopes.join(" ")+";");}else{const r=grammar.tokenizeLinePacked(line,st);st=r.endState;n+=r.pairs.length>>1;h=fnv(h,Array.prototype.join.call(r.pairs,","));}h=fnv(h,"\\n");}}return {hash:h.toString(16),n:n};}`;
const hashPass = new Function(`return (${HASH_SRC})`)();

const oracleGrammar: any = await loadOracleGrammar();
// Reference packed API over the release tokens (C1 classify, C2 packing).
const refPacked = {
	tokenizeLinePacked(line: string, st: any) {
		const r = oracleGrammar.tokenizeLine(line, st, 0);
		const out: number[] = []; let cr = 0, cs = 0, ce = 0;
		const emit = () => { if (cr !== 0 && ce > cs) out.push(cs, ((ce - cs) << 8 | cr) >>> 0); };
		for (const t of r.tokens) { const role = classify(t.scopes), end = Math.min(t.endIndex, line.length); if (end <= t.startIndex) continue; if (role === cr && t.startIndex === ce) { ce = end; continue; } emit(); cr = role; cs = t.startIndex; ce = end; }
		emit();
		return { pairs: out, endState: r.ruleStack };
	},
};
const corpora: Record<string, string[][]> = { conformance: corpus("conformance"), full: corpus("full"), long: corpus("long") };
const expected: Record<string, Record<string, any>> = {};
for (const [k, docs] of Object.entries(corpora)) expected[k] = { line: hashPass(rel.INITIAL, oracleGrammar, docs, "line"), packed: hashPass(rel.INITIAL, refPacked, docs, "packed") };

mkdirSync(scratch, { recursive: true });
const entry = `${scratch}/entry.ts`;
writeFileSync(entry, `import * as HL from ${JSON.stringify(`${PKG}src/index.ts`)};
import { createSealedJsProviderFactory, providerGrammars } from ${JSON.stringify(`${PACKAGES}/provider/src/index.ts`)};
import { toTextMateOnigLib } from ${JSON.stringify(`${PACKAGES}/provider/src/textMateAdapter.ts`)};
const hashPass = ${HASH_SRC};
(async () => {
  try {
    const q = new URLSearchParams(location.search); const name = q.get("corpus"); const api = q.get("api");
    const [a, d] = await Promise.all([fetch("/asset").then(r => r.arrayBuffer()), fetch("/corpus/" + name).then(r => r.json())]);
    const t0 = performance.now();
    const provider = await createSealedJsProviderFactory(${JSON.stringify(TARGET.pin())}).create({ artifactBytes: new Uint8Array(a) });
    const reg = new HL.Registry({ onigLib: Promise.resolve(toTextMateOnigLib(provider)), loadGrammar: HL.supplyGrammars(providerGrammars(provider)) });
    const grammar = await reg.loadGrammar(${JSON.stringify(TARGET.scope)});
    const first = hashPass(HL.INITIAL, grammar, d, api);
    const firstMs = performance.now() - t0;
    const second = hashPass(HL.INITIAL, grammar, d, api === "line" ? "packed" : "line");
    (window as any).__result = { first, second, firstMs, ua: navigator.userAgent };
  } catch (e) { (window as any).__result = { error: String(e && e.stack || e) }; }
})();
`);
const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "esm", outdir: scratch, naming: "page.js", minify: false });
if (!built.success) { for (const l of built.logs) console.error(l); process.exit(1); }
const pageJs = readFileSync(`${scratch}/page.js`);
const html = `<!doctype html><meta charset="utf-8"><title>textmate first call</title><script type="module" src="/page.js"></script>`;
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
	const u = new URL(req.url);
	if (u.pathname === "/") return new Response(html, { headers: { "content-type": "text/html" } });
	if (u.pathname === "/page.js") return new Response(pageJs, { headers: { "content-type": "text/javascript" } });
	if (u.pathname === "/asset") return new Response(readFileSync(TARGET.asset));
	if (u.pathname.startsWith("/corpus/")) return Response.json(corpora[u.pathname.slice(8)]);
	return new Response("no", { status: 404 });
} });
const driver = loadPlaywright();
const rows: any[] = [];
let failed = false;
try {
	for (let i = 0; i < checks; i++) for (const name of Object.keys(corpora)) for (const api of ["line", "packed"]) {
		const browser = await driver.launch("webkit");
		try {
			const context = await browser.newContext({ viewport: null });
			const page = await context.newPage();
			await page.goto(`http://127.0.0.1:${server.port}/?corpus=${name}&api=${api}`);
			await page.waitForFunction(() => (window as any).__result, null, { timeout: 600_000 });
			const r = await page.evaluate(() => (window as any).__result);
			const other = api === "line" ? "packed" : "line";
			const ok = !r.error && r.first.hash === expected[name]![api].hash && r.second.hash === expected[name]![other].hash;
			if (!ok) failed = true;
			rows.push({ check: i + 1, corpus: name, firstApi: api, version: browser.version(), expectedFirst: expected[name]![api].hash, first: r.first?.hash, expectedSecond: expected[name]![other].hash, second: r.second?.hash, firstPassWithInitMs: r.firstMs ? +r.firstMs.toFixed(0) : null, ok, error: r.error ?? null });
		} finally { await Promise.race([Promise.resolve().then(() => browser.close()).catch(() => {}), new Promise(r => setTimeout(r, 15000))]); }
	}
} finally { server.stop(true); }
console.log(JSON.stringify({ mode: "webkit-firstcall", package: "@luwu/highlight-textmate", target: TARGET.name, runtime: `bun ${Bun.version}`, playwrightRevisions: driver.revisions, bundleSha256: createHash("sha256").update(pageJs).digest("hex"), freshBrowserAndPagePerCheck: true, rows, ok: !failed }));
process.exit(failed ? 1 : 0);
