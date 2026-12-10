// Exactness check of the assembled site (one browser at a time): every visible
// line's computed colours against the Oniguruma oracle, for the minimal core, the
// full engine, a mid-document switch, long-line routing, the static and seeded
// prerender, an edit, and the persisted cache (hit, changed text, changed identity).
//   bun tools/check.ts [chromium moz-firefox webkit] [--isolation] [--root <site dir>] [--out <file>]
// The site must be built for the target LUWU_HL_TARGET names, whose oracle and documents this check uses.
import { mkdirSync, writeFileSync } from "node:fs";
import { ROLE_COLORS } from "../src/theme";
import { DEFAULT_CODE, loadOracle } from "./oracle";
import { DIST, SCRATCH } from "./paths";
import { TARGET } from "../../../tools/shared/targets.ts";
import { loadPlaywright, type BrowserName } from "../../../tools/shared/playwright.ts";
import { startSiteServer } from "./serve";

const isolationRun = process.argv.includes("--isolation");
const opt = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const root = opt("root"), outFile = opt("out");
const named = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !["--root", "--out"].includes(all[i - 1] ?? ""));
const browsers = (named.length ? named : ["chromium", "moz-firefox", "webkit"]) as BrowserName[];
const strings = TARGET.docs().small.text;
const defaultLines = DEFAULT_CODE.split("\n").length;
const longShapes = [
  `local t = f(${Array.from({ length: 2000 }, (_, i) => `a${i}`).join(", ")})`,
  `type T = ${"A | ".repeat(4000)}A`,
  `x = 1 -- ${"word ".repeat(3200)}`,
  `x = "${"a\\n".repeat(5000)}"`,
  `const .{${Array.from({ length: 1000 }, (_, i) => `k${i} as v${i}`).join(", ")}} = t`,
  `--- ${"[text](https://example.com/a) ".repeat(400)}`,
];
const longlines = `-- long-line routing check\nlocal before = { 1, "two", true }\n${longShapes.join("\n")}\nlocal after = before[1] + 2 -- done\n`;
const docs = new Map([["strings", strings], ["strings-edited", strings.replace("local", "local  ")], ["longlines", longlines]]);
const oracle = await loadOracle();
const server = await startSiteServer(docs, 0, root ? { root } : {});
const driver = loadPlaywright();

interface Segment { line: number; start: number; colors: string[] }
interface Compare { lines: number; chars: number; mismatches: string[] }

/** Colour of every rendered character in the lines visible in the scroller (or in #lw-static). */
async function readVisible(page: any, selector: "cm" | "static"): Promise<{ text: string; segments: Segment[] }> {
  return page.evaluate((mode: string) => {
    const segments: { line: number; start: number; colors: string[] }[] = [];
    const walk = (root: Node, visit: (node: Text) => void) => {
      const it = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = it.nextNode(); n !== null; n = it.nextNode()) visit(n as Text);
    };
    if (mode === "static") {
      const pre = document.getElementById("lw-static")!;
      let line = 0, col = 0;
      walk(pre, node => {
        const color = getComputedStyle(node.parentElement!).color;
        for (const ch of node.data) {
          if (ch === "\n") { line++; col = 0; continue; }
          segments.push({ line, start: col++, colors: [color] });
        }
      });
      return { text: pre.textContent ?? "", segments };
    }
    const view = (globalThis as any).__luwuLoader.view();
    const box = view.scrollDOM.getBoundingClientRect();
    for (const el of view.contentDOM.querySelectorAll(".cm-line")) {
      const r = el.getBoundingClientRect();
      if (r.bottom <= box.top || r.top >= box.bottom) continue;
      walk(el, node => {
        const pos = view.posAtDOM(node, 0);
        const line = view.state.doc.lineAt(pos);
        const color = getComputedStyle(node.parentElement!).color;
        segments.push({ line: line.number - 1, start: pos - line.from, colors: Array.from({ length: node.data.length }, () => color) });
      });
    }
    return { text: view.state.doc.toString(), segments };
  }, selector);
}

function compare(text: string, segments: readonly Segment[]): Compare {
  const expected = oracle.tokenize(text).spans;
  const lines = text.split(/\r?\n/);
  const roleAt = new Map<number, Uint8Array>();
  const rolesOf = (i: number) => {
    let roles = roleAt.get(i);
    if (roles === undefined) {
      roles = new Uint8Array(lines[i]!.length);
      const s = expected[i]!;
      for (let k = 0; k < s.length; k += 2) roles.fill(s[k + 1]! & 255, s[k]!, s[k]! + (s[k + 1]! >>> 8));
      roleAt.set(i, roles);
    }
    return roles;
  };
  const mismatches: string[] = [];
  const seen = new Set<number>();
  let chars = 0;
  for (const seg of segments) {
    seen.add(seg.line);
    const roles = rolesOf(seg.line);
    seg.colors.forEach((color, k) => {
      chars++;
      const want = ROLE_COLORS[roles[seg.start + k] ?? 0];
      if (color !== want && mismatches.length < 20) mismatches.push(`line ${seg.line + 1} col ${seg.start + k + 1}: ${color} != ${want} (role ${roles[seg.start + k]})`);
    });
  }
  return { lines: seen.size, chars, mismatches };
}

const results: any[] = [];
function record(browser: string, name: string, ok: boolean, detail: Record<string, unknown>): void {
  results.push({ browser, name, ok, ...detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${browser} ${name} ${JSON.stringify(detail).slice(0, 400)}`);
}

// Server-side: asset G is read by the worker's selector (and prefetched by the head script), and a page route
// does not reach worker requests in every browser.
// The pass-through route makes Playwright bypass the HTTP cache, where the immutable asset would otherwise come from.
const delayAsset = async (page: any, ms: number) => { server.delay("/asset-g-", ms); await page.route("**/asset-g-*", (route: any) => route.continue()); };
const loaderStats = async (page: any) => {
  await page.evaluate(() => { const l = (globalThis as any).__luwuLoader; l.stats.worker = null; l.requestWorkerStats(); });
  await waitFor(page, "worker stats", () => (globalThis as any).__luwuLoader.stats.worker !== null, 0, 10_000);
  return page.evaluate(() => JSON.parse(JSON.stringify((globalThis as any).__luwuLoader.stats)));
};
// Polls with page.evaluate: waitForFunction evaluates strings, which the page CSP (correctly) refuses.
async function waitFor(page: any, label: string, predicate: (arg: number) => boolean, arg = 0, timeout = 45_000): Promise<void> {
  const end = Date.now() + timeout;
  for (;;) {
    if (await page.evaluate(predicate, arg).catch(() => false)) return;
    if (Date.now() > end) {
      const dump = await page.evaluate(() => JSON.stringify({ state: (globalThis as any).__luwuLoader?.state, stats: (globalThis as any).__luwuLoader?.stats })).catch(() => "?");
      throw new Error(`${label}: timeout ${String(dump).slice(0, 700)}`);
    }
    await page.waitForTimeout(100);
  }
}
const settled = (page: any, version = 0) => waitFor(page, `settled v${version}`, (v: number) => {
  const l = (globalThis as any).__luwuLoader;
  return document.documentElement.dataset["lwState"] === "failed" || (!!l && l.state.settled && l.state.version >= v);
}, version);
const fullTier = (page: any) => waitFor(page, "full tier", () => (globalThis as any).__luwuLoader?.stats.fullTierAt > 0);

/** Every line's painted C2 spans against the oracle's (the whole document, not only what is rendered). */
async function documentCheck(page: any): Promise<{ lines: number; mismatched: number[] }> {
  const { text, spans } = await page.evaluate(() => { const l = (globalThis as any).__luwuLoader; return { text: l.view().state.doc.toString(), spans: l.lineSpans() }; });
  const expected = oracle.tokenize(text).spans;
  const mismatched: number[] = [];
  expected.forEach((e, i) => { const got = spans[i]; if (got === null || got.length !== e.length || got.some((v: number, k: number) => v !== e[k])) mismatched.push(i + 1); });
  return { lines: expected.length, mismatched: mismatched.slice(0, 20) };
}

async function visibleCheck(browser: string, name: string, page: any, extra: (s: any) => [boolean, Record<string, unknown>] = () => [true, {}]): Promise<void> {
  const { text, segments } = await readVisible(page, "cm");
  const c = compare(text, segments);
  const whole = await documentCheck(page);
  const stats = await loaderStats(page);
  const [ok, info] = extra(stats);
  record(browser, name, ok && c.mismatches.length === 0 && c.chars > 0 && whole.mismatched.length === 0 && stats.failed === "",
    { lines: c.lines, chars: c.chars, mismatches: c.mismatches, documentLines: whole.lines, documentMismatches: whole.mismatched, failed: stats.failed, failedDetail: stats.failedDetail, ...info });
}

async function scrollTo(page: any, fraction: number): Promise<void> {
  await page.evaluate((f: number) => { const v = (globalThis as any).__luwuLoader.view(); v.scrollDOM.scrollTop = f * (v.scrollDOM.scrollHeight - v.scrollDOM.clientHeight); }, fraction);
  await page.waitForTimeout(400);
}

try {
  for (const name of browsers) {
    const browser = await driver.launch(name);
    try {
      const fresh = async (options: Record<string, unknown> = {}) => (await browser.newContext({ viewport: { width: 1100, height: 760 }, ...options })).newPage();

      // Isolated build (the default): COOP/COEP on, the page must be cross-origin isolated and still exact
      if (isolationRun) {
        const page = await fresh();
        await page.goto(`${server.origin}/?doc=strings`);
        await settled(page);
        const iso = await page.evaluate(() => ({ isolated: crossOriginIsolated, sab: typeof SharedArrayBuffer === "function" }));
        await visibleCheck(name, "cross-origin isolation option: isolated and exact", page, () => [iso.isolated && iso.sab, iso]);
        await page.context().close();
        continue;
      }

      // Static prerender: what the HTML alone paints (page module blocked; Firefox over BiDi ignores javaScriptEnabled).
      {
        const page = await fresh();
        await page.route("**/_astro/index.astro*", (route: any) => route.abort());
        await page.goto(`${server.origin}/`);
        const { text, segments } = await readVisible(page, "static");
        const c = compare(text, segments);
        record(name, "prerender: static HTML (page module blocked) = oracle", text === DEFAULT_CODE && c.mismatches.length === 0 && c.chars > 0, { lines: c.lines, chars: c.chars, mismatches: c.mismatches });
        await page.context().close();
      }

      // Production defaults: seeded prerender, core paint, accelerator, then an edit on the full tier.
      {
        server.counts.clear();
        const page = await fresh();
        await page.goto(`${server.origin}/`);
        await settled(page);
        await fullTier(page);
        await visibleCheck(name, "default buffer, staged (production defaults)", page, s => [
          s.seed.kind === "prerender" && s.seed.lines === defaultLines && s.firstEngineBatchTier === "core" && s.worker.acceleratorCanary === "passed" && s.worker.coreCanary === "passed",
          { seed: s.seed, firstBatchTier: s.firstEngineBatchTier, tier: s.worker.tier, accelCanary: s.worker.acceleratorCanary, timings: s.worker.timings },
        ]);
        const requests = Object.fromEntries([...server.counts].filter(([p]) => p.startsWith("/_astro/lexical/")));
        const workerFetches = Object.entries(requests).find(([p]) => p.includes("/worker-"))?.[1] ?? 0;
        // S2 F4/F11: the worker reuses the preload only through the HTTP cache, and the WebKit port's Playwright contexts have none.
        record(name, "worker chunk fetched once (modulepreload + head script)", workerFetches === 1 || (name === "webkit" && workerFetches === 2),
          { requests, note: workerFetches === 2 ? "fetched twice: WebKit port context without HTTP cache (S2 F11); not a Safari result" : "" });
        await page.click(".cm-line >> nth=3");
        await page.keyboard.press("End");
        await page.keyboard.type(' -- edit "x" [[y]] 0x1F');
        await settled(page, 1);
        await page.waitForTimeout(300);
        await visibleCheck(name, "default buffer, after edit on the full tier (TM full interpreter loaded lazily)", page, s => [s.worker.fullCalls > 0 && s.worker.tmFull === "full", { fullCalls: s.worker.fullCalls, tmFull: s.worker.tmFull, fastForwarded: s.worker.fastForwarded }]);
        await page.context().close();
      }

      // Edit before the engine is ready: the edited line's prerender is dropped, the rest stays exact.
      {
        const page = await fresh();
        await delayAsset(page, 2500);
        await page.goto(`${server.origin}/`);
        await waitFor(page, "prerender seed", () => (globalThis as any).__luwuLoader?.stats.seed.kind === "prerender", 0, 20_000);
        await page.click(".cm-line >> nth=3");
        await page.keyboard.press("End");
        await page.keyboard.type(" -- early edit");
        const early = await readVisible(page, "cm");
        const s0 = await page.evaluate(() => JSON.parse(JSON.stringify((globalThis as any).__luwuLoader.stats)));
        const edited = early.segments.filter(g => g.line === 3);
        const c = compare(early.text, early.segments.filter(g => g.line !== 3));
        const editedDefault = edited.every(g => g.colors.every(col => col === ROLE_COLORS[0]));
        record(name, "prerender: dropped per line on first edit, other lines exact", s0.firstEngineBatchAt < 0 && s0.seed.droppedOnEdit === 1 && editedDefault && c.mismatches.length === 0 && c.chars > 0,
          { droppedOnEdit: s0.seed.droppedOnEdit, editedLineDefault: editedDefault, engineBatchYet: s0.firstEngineBatchAt >= 0, mismatches: c.mismatches });
        await settled(page, 1);
        await visibleCheck(name, "prerender: after the engine takes over the early edit", page);
        await page.context().close();
        server.delay(null);
      }

      // Minimal core only.
      {
        const page = await fresh();
        await page.goto(`${server.origin}/?tier=core`);
        await settled(page);
        await visibleCheck(name, "default buffer, minimal core only", page, s => [s.worker.fullCalls === 0 && s.worker.tier === "core", { coreCalls: s.worker.coreCalls }]);
        await page.goto(`${server.origin}/?doc=strings&tier=core`);
        await settled(page);
        for (const f of [0, 0.5, 1]) {
          await scrollTo(page, f); await settled(page);
          await visibleCheck(name, `small document @${f}, minimal core only`, page, s => [s.worker.fullCalls === 0, { coreCalls: s.worker.coreCalls }]);
        }
        await page.context().close();
      }

      // Full engine only.
      {
        const page = await fresh();
        await page.goto(`${server.origin}/?doc=strings&tier=full`);
        await settled(page);
        for (const f of [0, 0.5, 1]) {
          await scrollTo(page, f); await settled(page);
          await visibleCheck(name, `small document @${f}, full engine only`, page, s => [s.worker.coreCalls === 0 && s.worker.fullCalls > 0 && s.firstEngineBatchTier === "full", { fullCalls: s.worker.fullCalls }]);
        }
        await page.context().close();
      }

      // Hand-off at a fixed call count, mid-document (and so mid-line in general).
      for (const [doc, k] of [["strings", 500], [null, 37]] as const) {
        const page = await fresh();
        await page.goto(`${server.origin}/?switchAt=${k}${doc ? `&doc=${doc}` : ""}`);
        await settled(page);
        for (const f of doc ? [0, 0.5, 1] : [0]) {
          await scrollTo(page, f); await settled(page);
          await visibleCheck(name, `${doc ?? "default"} @${f}, core -> full switch at call ${k}`, page, s => [
            s.worker.coreCalls === k && s.worker.firstFullCall === k + 1 && s.worker.fullCalls > 0,
            { coreCalls: s.worker.coreCalls, firstFullCall: s.worker.firstFullCall, fullCalls: s.worker.fullCalls },
          ]);
        }
        await page.context().close();
      }

      // Long-line routing: lines >= 2,000 wait for the full tier.
      {
        const page = await fresh();
        await page.goto(`${server.origin}/?doc=longlines`);
        await settled(page);
        await visibleCheck(name, "long lines routed to the full engine", page, s => [
          s.worker.longLineWaits >= 1 && s.worker.longStrings >= longShapes.length && s.worker.acceleratorCanary === "passed",
          { longLineWaits: s.worker.longLineWaits, longStrings: s.worker.longStrings, coreCalls: s.worker.coreCalls, fullCalls: s.worker.fullCalls },
        ]);
        await page.context().close();
      }

      // TM's lazily loaded full interpreter in the browser: typing inside a long line reuses its iteration record
      // (S3 intra-line incremental, whose vendor classes come from the entry), and stays exact.
      {
        const page = await fresh();
        await page.goto(`${server.origin}/?doc=longlines`);
        await settled(page);
        const end = Date.now() + 20_000;
        while ((await loaderStats(page)).worker.tmFull !== "full" && Date.now() < end) await page.waitForTimeout(200);
        await page.evaluate(() => { const v = (globalThis as any).__luwuLoader.view(); const line = v.state.doc.line(3); v.focus(); v.dispatch({ selection: { anchor: line.from + 6000 } }); });
        await page.keyboard.type("xy z");
        await settled(page, 4);
        await page.waitForTimeout(300);
        await visibleCheck(name, "long line typing: intra-line incremental on the lazy TM interpreter", page, s => [
          s.worker.tmFull === "full" && s.worker.intraLine >= 2,
          { tmFull: s.worker.tmFull, intraLine: s.worker.intraLine, fastForwarded: s.worker.fastForwarded },
        ]);
        await page.context().close();
      }

      // Fault injection through routes only (no production hooks): a broken or missing accelerator
      // must leave the core serving everything, long lines included, still exact.
      for (const [fault, expected] of [["missing", "load-failed"], ["wrong matches", "mismatch"]] as const) {
        const page = await fresh();
        await page.route("**/_astro/lexical/accel-*", (route: any) => fault === "missing" ? route.abort()
          : route.fulfill({ status: 200, contentType: "text/javascript", body: "export async function createFullLib(){return{createOnigScanner:()=>({findNextMatchSync:()=>null,dispose(){}}),createOnigString:c=>({content:c,dispose(){}})}}" }));
        await page.goto(`${server.origin}/?doc=longlines`);
        await settled(page);
        await visibleCheck(name, `accelerator ${fault}: core keeps serving, long lines exact`, page, s => [
          s.worker.acceleratorCanary === expected && s.worker.tier === "core" && s.worker.fullCalls === 0 && s.worker.longLineWaits >= 1,
          { acceleratorCanary: s.worker.acceleratorCanary, tier: s.worker.tier, coreCalls: s.worker.coreCalls },
        ]);
        await page.context().close();
      }

      // Engine-init failure after the pin (RegExp construction refused): the lazy Oniguruma fallback serves, exactly.
      {
        const page = await fresh();
        let patched = false;
        await page.route("**/_astro/lexical/worker-*", async (route: any) => {
          const response = await route.fetch();
          patched = true;
          const breakRegExp = "{const R=RegExp;globalThis.RegExp=new Proxy(R,{construct(t,a){if(a[1]===\"dgv\")throw new SyntaxError(\"injected\");return new t(...a)}})};";
          await route.fulfill({ response, body: breakRegExp + (await response.text()) });
        });
        await page.goto(`${server.origin}/?doc=strings`);
        await settled(page);
        await visibleCheck(name, "engine-init failure: lazy Oniguruma fallback, exact", page, s => [
          patched && s.worker.provider === "oniguruma" && s.worker.coreCanary === "passed",
          { routed: patched, provider: s.worker.provider, coreCanary: s.worker.coreCanary },
        ]);
        await page.context().close();
      }

      // Persisted cache: exact hit, miss on changed text, miss on changed identity.
      {
        const page = await fresh();
        await page.goto(`${server.origin}/?doc=strings`);
        await settled(page);
        await waitFor(page, "cache write", () => (globalThis as any).__luwuLoader?.stats.cache.writes >= 1);
        await delayAsset(page, 2500);
        await page.reload();
        await waitFor(page, "cache hit", () => (globalThis as any).__luwuLoader?.stats.seed.kind === "cache", 0, 20_000);
        const before = await page.evaluate(() => (globalThis as any).__luwuLoader.stats.firstEngineBatchAt);
        const painted = await readVisible(page, "cm");
        const c = compare(painted.text, painted.segments);
        const s1 = await page.evaluate(() => JSON.parse(JSON.stringify((globalThis as any).__luwuLoader.stats)));
        record(name, "cache: exact hit painted before the engine = oracle", before < 0 && s1.cache.hits === 1 && c.mismatches.length === 0 && c.chars > 0, { cache: s1.cache, seed: s1.seed, lines: c.lines, chars: c.chars, mismatches: c.mismatches });
        await settled(page);
        await page.goto(`${server.origin}/?doc=strings-edited`);
        await page.waitForTimeout(1200);
        const s2 = await page.evaluate(() => JSON.parse(JSON.stringify((globalThis as any).__luwuLoader.stats)));
        record(name, "cache: miss on changed text", s2.cache.hits === 0 && s2.cache.misses === 1 && s2.seed.kind === "none", { cache: s2.cache });
        await settled(page);
        // Same key, stale identity: what a record from another build would look like on a key collision.
        await page.evaluate(async (text: string) => {
          const db: IDBDatabase = await new Promise(r => { const q = indexedDB.open("luwu-highlight-paint"); q.onsuccess = () => r(q.result); });
          await new Promise<void>(done => {
            const store = db.transaction("paint", "readwrite").objectStore("paint");
            const cur = store.openCursor();
            cur.onsuccess = () => { const c = cur.result; if (c === null) return done(); if (c.value.text === text) c.update({ ...c.value, identity: "stale-build-identity" }); c.continue(); };
          });
        }, strings);
        await page.goto(`${server.origin}/?doc=strings`);
        await page.waitForTimeout(1200);
        const s3 = await page.evaluate(() => JSON.parse(JSON.stringify((globalThis as any).__luwuLoader.stats)));
        record(name, "cache: miss on changed identity", s3.cache.hits === 0 && s3.cache.staleIdentity === 1 && s3.seed.kind === "none", { cache: s3.cache });
        await settled(page);
        // A11 disable switch: with cache=0 the populated cache is neither read nor written.
        await page.goto(`${server.origin}/?doc=strings-edited&cache=0`);
        await settled(page);
        await page.waitForTimeout(300);
        const s4 = await page.evaluate(() => JSON.parse(JSON.stringify((globalThis as any).__luwuLoader.stats)));
        const untouched = s4.cache.hits + s4.cache.misses + s4.cache.staleIdentity + s4.cache.staleText + s4.cache.writes === 0;
        record(name, "cache: disable switch (cache=0) neither reads nor writes", untouched && s4.seed.kind === "none", { cache: s4.cache });
        // Eviction: 12 old records plus one real write leave the newest CACHE_MAX_RECORDS.
        await page.evaluate(async () => {
          const db: IDBDatabase = await new Promise(r => { const q = indexedDB.open("luwu-highlight-paint"); q.onsuccess = () => r(q.result); });
          await new Promise<void>(done => {
            const tx = db.transaction("paint", "readwrite");
            for (let i = 0; i < 12; i++) tx.objectStore("paint").put({ identity: "old", lineCount: 1, prefix: [0, 0], pairs: [], text: `t${i}`, savedAt: i }, `fake${i}`);
            tx.oncomplete = () => done();
          });
          db.close();
        });
        await page.goto(`${server.origin}/?doc=longlines`);
        await settled(page);
        await waitFor(page, "cache write", () => (globalThis as any).__luwuLoader?.stats.cache.writes >= 1);
        await page.waitForTimeout(200);
        const kept: string[] = await page.evaluate(async () => {
          const db: IDBDatabase = await new Promise(r => { const q = indexedDB.open("luwu-highlight-paint"); q.onsuccess = () => r(q.result); });
          const keys: IDBValidKey[] = await new Promise(r => { const q = db.transaction("paint").objectStore("paint").getAllKeys(); q.onsuccess = () => r(q.result); });
          return keys.map(String);
        });
        record(name, "cache: eviction keeps the newest 8", kept.length === 8 && !kept.includes("fake0") && kept.some((k: string) => !k.startsWith("fake")), { kept: kept.length, oldestDropped: !kept.includes("fake0") });
        server.delay(null);
        await page.context().close();
      }
    } catch (error) {
      record(name, "harness", false, { error: String(error).slice(0, 500) });
    } finally {
      server.delay(null);
      await Promise.race([Promise.resolve().then(() => browser.close()).catch(() => {}), new Promise(r => setTimeout(r, 15000))]);
    }
  }
} finally {
  await server.close();
}
mkdirSync(`${SCRATCH}/results`, { recursive: true });
writeFileSync(outFile ?? `${SCRATCH}/results/${isolationRun ? "isolation" : "exactness"}.json`, JSON.stringify({ at: new Date().toISOString(), target: TARGET.name, browsers, root: root ?? DIST, results }, null, 1));
const failed = results.filter(r => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
