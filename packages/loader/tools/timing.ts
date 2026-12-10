// Unscored first-visit timing (optional), under the bench lock. Server-side delay
// model as in G1/S2: every response waits one RTT, no bandwidth cap, no TCP/TLS.
// Fresh context per navigation (a first visit), variants rotated per rep and
// reversed on odd reps. Clock: navigation start (performance.now() in the page).
//   fixture  Task 10 fixture build (today's worker graph): #s4-status ready (no tokens yet)
//   staged   this site, prerender and cache off: first engine colours (core tier)
//   full     this site, tier=full: first engine colours from the full engine
//   html     this site, defaults: first contentful paint (the prerendered colours)
//   bun tools/timing.ts [reps=4] [browser ...]
// Bounds (the first version hung holding the lock for 1.5 h): every awaited step
// has its own deadline, a watchdog timer releases the lock and exits the process
// at HOLD_LIMIT_MS whatever is pending, and rows are appended as they land.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { acquireLock } from "../../../tools/shared/lock.ts";
import { SCRATCH } from "./paths";
import { loadPlaywright, type BrowserName } from "../../../tools/shared/playwright.ts";
import { startSiteServer, type SiteServer } from "./serve";

const HOLD_LIMIT_MS = 8 * 60_000;
const args = process.argv.slice(2);
const reps = Number(args.find(a => /^\d+$/.test(a)) ?? 4);
const named = args.filter(a => !/^\d+$/.test(a)) as BrowserName[];
const browsers: BrowserName[] = named.length ? named : ["chromium", "moz-firefox", "webkit"];
// The comparison build (an older start-up graph) is optional; without LUWU_HL_TIMING_FIXTURE that variant is skipped.
const FIXTURE = process.env.LUWU_HL_TIMING_FIXTURE ?? null;
const variants = (FIXTURE ? ["fixture", "staged", "full", "html"] : ["staged", "full", "html"]) as readonly ("fixture" | "staged" | "full" | "html")[];
const rtts = [0, 150];
const OUT = `${SCRATCH}/results`;
mkdirSync(OUT, { recursive: true });
const ROWS = `${OUT}/timing-unscored.rows.jsonl`;
writeFileSync(ROWS, "");

function within<T = any>(label: string, ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`LOAD_STEP_TIMEOUT ${label} after ${ms} ms`)), ms); });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

const lock = await acquireLock("loader first-visit timing (unscored, bounded 8 min)", 25 * 60_000);
const started = Date.now();
console.log(`lock acquired ${new Date().toISOString()}`);
// Fires even while a Playwright call never settles; exiting also kills the launched browsers.
const watchdog = setTimeout(() => {
  console.log(`LOAD_HOLD_LIMIT: ${HOLD_LIMIT_MS / 60_000} min reached, releasing the lock and exiting`);
  lock.release();
  process.exit(3);
}, HOLD_LIMIT_MS);

const rows: { rtt: number; browser: string; rep: number; variant: string; ms: number }[] = [];
let aborted = "";
try {
  for (const rtt of rtts) {
    const ours: SiteServer = await startSiteServer(new Map(), 0, { rtt });
    const fixture: SiteServer | null = FIXTURE ? await startSiteServer(new Map(), 0, { rtt, root: FIXTURE }) : null;
    try {
      for (const name of browsers) {
        const browser = await within(`launch ${name}`, 90_000, loadPlaywright().launch(name));
        try {
          for (let rep = 0; rep < reps; rep++) {
            if (Date.now() - started > HOLD_LIMIT_MS - 60_000) throw new Error("LOAD_LOCK_BUDGET: stopping a minute before the hold limit");
            const order = [...variants.slice(rep % variants.length), ...variants.slice(0, rep % variants.length)];
            if (rep % 2 === 1) order.reverse();
            for (const variant of order) {
              const context: any = await within("newContext", 15_000, browser.newContext({ viewport: { width: 1100, height: 760 } }));
              try {
                const page: any = await within("newPage", 15_000, context.newPage());
                await within("initScript", 10_000, page.addInitScript(() => {
                  const w = globalThis as any;
                  new MutationObserver(() => {
                    if (w.__readyAt === undefined && document.getElementById("s4-status")?.dataset["state"] === "ready") w.__readyAt = performance.now();
                  }).observe(document, { subtree: true, attributes: true, childList: true });
                }));
                const url = variant === "fixture" ? `${fixture!.origin}/` : variant === "staged" ? `${ours.origin}/?prerender=0&cache=0`
                  : variant === "full" ? `${ours.origin}/?prerender=0&cache=0&tier=full` : `${ours.origin}/`;
                await within(`goto ${variant}`, 20_000, page.goto(url, { timeout: 15_000 }));
                const end = Date.now() + 15_000;
                let ms = NaN;
                while (Date.now() < end && Number.isNaN(ms)) {
                  ms = await within<number>("probe", 5_000, page.evaluate((v: string) => {
                    const w = globalThis as any;
                    if (v === "fixture") return w.__readyAt ?? NaN;
                    if (v === "html") return performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? NaN;
                    const t = w.__luwuLoader?.stats.firstEngineBatchAt;
                    return t !== undefined && t >= 0 ? t : NaN;
                  }, variant)).catch(() => NaN);
                  if (Number.isNaN(ms)) await new Promise(r => setTimeout(r, 20));
                }
                const row = { rtt, browser: name, rep, variant, ms: Math.round(ms * 10) / 10 };
                rows.push(row);
                appendFileSync(ROWS, `${JSON.stringify(row)}\n`);
              } finally {
                await within("context.close", 10_000, context.close()).catch(() => undefined);
              }
            }
          }
          console.log(`done rtt=${rtt} ${name} (${Math.round((Date.now() - started) / 1000)} s held)`);
        } finally {
          await within(`close ${name}`, 15_000, browser.close()).catch(() => undefined);
        }
      }
    } finally {
      await ours.close();
      await fixture?.close();
    }
  }
} catch (error) {
  aborted = String(error).slice(0, 300);
  console.log(`aborted: ${aborted}`);
} finally {
  clearTimeout(watchdog);
  lock.release();
  console.log(`lock released after ${Math.round((Date.now() - started) / 1000)} s`);
}

const median = (xs: number[]) => {
  const s = xs.filter(x => !Number.isNaN(x)).sort((a, b) => a - b);
  if (s.length === 0) return NaN;
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};
const summary: Record<string, unknown>[] = [];
for (const rtt of rtts) for (const name of browsers) {
  const cell = (v: string) => rows.filter(r => r.rtt === rtt && r.browser === name && r.variant === v);
  const paired = (a: string, b: string) => {
    const xs = cell(a), ys = cell(b);
    const ratios = xs.map(x => x.ms / (ys.find(y => y.rep === x.rep)?.ms ?? NaN));
    return { median: median(ratios).toFixed(2), faster: `${ratios.filter(r => r < 1).length}/${ratios.filter(r => !Number.isNaN(r)).length}` };
  };
  if (cell("fixture").length === 0) continue;
  summary.push({
    rtt, browser: name, n: cell("fixture").length,
    fixtureReadyMs: median(cell("fixture").map(r => r.ms)), stagedColoursMs: median(cell("staged").map(r => r.ms)),
    fullColoursMs: median(cell("full").map(r => r.ms)), htmlFcpMs: median(cell("html").map(r => r.ms)),
    stagedOverFixture: paired("staged", "fixture"), stagedOverFull: paired("staged", "full"),
  });
}
writeFileSync(`${OUT}/timing-unscored.json`, JSON.stringify({ at: new Date().toISOString(), heldSeconds: Math.round((Date.now() - started) / 1000), aborted, cpus: cpus().length, reps, browsers, summary }, null, 1));
console.table(summary.map(s => ({ ...s, stagedOverFixture: JSON.stringify(s["stagedOverFixture"]), stagedOverFull: JSON.stringify(s["stagedOverFull"]) })));
process.exit(aborted === "" ? 0 : 1);
