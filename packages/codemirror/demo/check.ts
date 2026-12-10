// End-to-end correct-paint check (one command). In each browser and feature
// configuration it scripts typing, a multiline flip, a burst race across a line
// insert, a paste, scrolling and deep jumps. After each it waits for quiet and
// compares every visible line's painted roles (read from the DOM) and the whole
// page store with the Oniguruma oracle. Keystrokes also record the painted roles
// at the first frame after keydown. Unscored: no timing claims.
//   bun demo/check.ts [--browsers chromium,moz-firefox,webkit] [--configs a,b] [--no-build]
//   bun demo/check.ts --site <origin> --site-name <label> --expect sync|split|async [--query <qs>] [--provisional any|none] [--browsers ...]
// Site mode runs the same scenarios against an already served build of the assembled site (the loader's page
// installs the same window.__ed hooks), one configuration per build. --provisional none fails a run that painted
// any guessed batch (with --query guess=0, the run-time switch). Roles listed in a plain query parameter must paint no mark.
import { mkdirSync, writeFileSync } from "node:fs";
import { buildDemo } from "./build.ts";
import { serveDemo } from "./serve.ts";
import { loadPlaywright, type BrowserName } from "../../../tools/shared/playwright.ts";
import { oracleLines, runsOfPairs } from "../test/oracle.ts";
import { SCRATCH } from "../../../tools/shared/paths.ts";
import { TARGET } from "../../../tools/shared/targets.ts";
import { acquireLock, type Lock } from "../../../tools/shared/lock.ts";
import { TUNING } from "../src/features.ts";

const SYNC_MISS_LIMIT = TUNING.syncMissLimit;

const DOCS = TARGET.docs();
const OUT = process.env.LUWU_HL_EDITOR_RESULTS ?? `${SCRATCH}/codemirror/results`;

/** What the sync gate must have done: parked and stayed (every probe misses too), parked and come back, or nothing (switched off). */
type Park = "stay" | "return" | "off";
interface Config { name: string; coi: boolean; params: Record<string, string>; expect: "sync" | "split" | "async"; forcedMiss?: boolean; park?: Park; provisional?: "any" | "none"; plain?: number[] }
const CONFIGS: Config[] = [
  { name: "default-isolated", coi: true, params: {}, expect: "sync" },
  { name: "default-plain", coi: false, params: {}, expect: "split" },
  { name: "syncCall-off", coi: true, params: { syncCall: "0" }, expect: "split" },
  { name: "pageEngine-off", coi: false, params: { pageEngine: "0" }, expect: "async" },
  { name: "both-off-isolated", coi: true, params: { pageEngine: "0", syncCall: "0" }, expect: "async" },
  { name: "provisionalPaint-on", coi: true, params: { provisionalPaint: "1" }, expect: "sync" },
  { name: "provisionalPaint-on-plain", coi: false, params: { provisionalPaint: "1" }, expect: "split" },
  { name: "mapStale-off", coi: false, params: { mapStale: "0" }, expect: "split" },
  { name: "frameCoalesce-off", coi: false, params: { frameCoalesce: "0" }, expect: "split" },
  { name: "forced-miss", coi: true, params: { syncDelay: "40" }, expect: "sync", forcedMiss: true, park: "stay" },
  { name: "forced-miss-no-park", coi: true, params: { syncDelay: "40", syncPark: "0" }, expect: "sync", forcedMiss: true, park: "off" },
  { name: "missed-deadline-return", coi: true, params: { syncDeadline: "0" }, expect: "sync", forcedMiss: true, park: "return" },
  { name: "guess-off", coi: true, params: { guess: "0" }, expect: "sync", provisional: "none" },
  { name: "plain-roles", coi: true, params: { plain: "9,10" }, expect: "sync", plain: [9, 10] },
];

const args = new Map<string, string>();
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) if (argv[i]!.startsWith("--")) args.set(argv[i]!.slice(2), argv[i + 1]?.startsWith("--") ? "1" : (argv[i + 1] ?? "1"));
const browsers = (args.get("browsers") ?? "chromium,moz-firefox,webkit").split(",") as BrowserName[];
const site = args.get("site") ?? null;
const siteQuery = Object.fromEntries(new URLSearchParams(args.get("query") ?? ""));
const configs: Config[] = site !== null
  ? [{ name: args.get("site-name") ?? "site", coi: false, params: siteQuery, expect: (args.get("expect") ?? "split") as Config["expect"], provisional: (args.get("provisional") ?? "any") as "any" | "none", plain: siteQuery.plain?.split(",").map(Number) }]
  : args.has("configs") ? CONFIGS.filter(c => args.get("configs")!.split(",").includes(c.name)) : CONFIGS;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const texts = Object.fromEntries(Object.entries(DOCS).map(([k, doc]) => [k, doc.text.replace(/\r\n/g, "\n")])) as Record<keyof typeof DOCS, string>;
const pasteText = texts.M.split("\n").slice(0, 500).join("\n") + "\n";

// First-frame results depend on machine load, so each browser's run holds the optional shared lock.
let held: Lock | null = null;
async function takeLock(): Promise<void> { held = await acquireLock("editor scenario check (unscored)", 15 * 60_000); }
async function dropLock(): Promise<void> { held?.release(); held = null; }

// ---------- comparison ----------
interface Snapshot { version: number; text: string; lines: { n: number; runs: number[] }[]; firstFrame?: boolean }
const oracleCache = new Map<string, Uint32Array[]>();
function oracleFor(text: string): Uint32Array[] {
  let o = oracleCache.get(text);
  if (!o) { o = oracleLines(text); if (oracleCache.size > 64) oracleCache.clear(); oracleCache.set(text, o); }
  return o;
}
const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);
/** Oracle runs as painted: a role listed in plainRoles gets no mark. */
function paintedRuns(pairs: ArrayLike<number>, plain: readonly number[]): number[] {
  const runs = runsOfPairs(pairs);
  if (!plain.length) return runs;
  const out: number[] = [];
  for (let k = 0; k < runs.length; k += 3) if (!plain.includes(runs[k + 2]!)) out.push(runs[k]!, runs[k + 1]!, runs[k + 2]!);
  return out;
}
function compareVisible(s: Snapshot, plain: readonly number[]): { lines: number; bad: number[] } {
  const o = oracleFor(s.text);
  const bad: number[] = [];
  for (const l of s.lines) if (!same(l.runs, paintedRuns(o[l.n - 1] ?? [], plain))) bad.push(l.n);
  return { lines: s.lines.length, bad };
}
function compareStore(st: { text: string; pairs: number[][] }): { lines: number; bad: number } {
  const o = oracleFor(st.text);
  let bad = 0;
  for (let i = 0; i < o.length; i++) if (!same(st.pairs[i] ?? [], Array.from(o[i]!))) bad++;
  if (st.pairs.length !== o.length) bad++;
  return { lines: o.length, bad };
}

// ---------- scenario ----------
async function scenario(page: any, rec: { checks: any[]; keys: any[] }, plain: readonly number[]) {
  const ev = (fn: string, ...a: unknown[]) => page.evaluate(([f, xs]: [string, unknown[]]) => (globalThis as any).__ed[f](...xs), [fn, a]);
  const check = async (name: string) => {
    const idle = await ev("waitIdle", 15000);
    const snap: Snapshot = await ev("snapshot");
    const store = await ev("store");
    const v = compareVisible(snap, plain), s = compareStore(store);
    rec.checks.push({ name, idle, visibleLines: v.lines, visibleBad: v.bad.length, badLines: v.bad.slice(0, 8), storeLines: s.lines, storeBad: s.bad });
  };
  const key = async (label: string, k: string, delay = 100) => {
    await ev("armKey", label);
    await page.keyboard.press(k);
    const snap: Snapshot | null = await ev("keyResult", 3000);
    if (snap) { const v = compareVisible(snap, plain); rec.keys.push({ label, firstFrame: snap.firstFrame === true, correct: v.bad.length === 0, bad: v.bad.length, lines: v.lines }); }
    else rec.keys.push({ label, firstFrame: false, correct: false, missing: true });
    if (delay) await sleep(delay);
  };

  await ev("open", texts.M);
  await check("open M");
  await ev("place", 295, 0, 280);
  await page.keyboard.press("Enter");
  await ev("waitIdle", 10000);
  await ev("place", 295, 0, 280);
  for (const ch of "local total = count + 1") await key(`K1 ${ch}`, ch === " " ? "Space" : ch);
  await check("typing M");

  await page.evaluate((t: string) => { const ed = (globalThis as any).__ed; ed.open(t); ed.jump(3500); }, texts.L);
  await check("deep jump L before settle");
  await ev("jump", 1);
  await ev("waitIdle", 10000);
  await ev("place", 11, 0, 1);
  for (const ch of ["-", "-", "[", "["]) await key(`K2 ${ch}`, ch);
  for (let k = 0; k < 4; k++) await key("K2 Backspace", "Backspace");
  await check("flip and unflip L");

  // Burst across a line insert, nothing settles in between (C5 remapping).
  await ev("place", 11, 0, 1);
  for (const ch of ["-", "-", "[", "["]) await page.keyboard.press(ch);
  await ev("place", 6, 0, 1);
  await page.keyboard.press("Enter");
  await ev("place", 12, 4, 1);
  for (let k = 0; k < 4; k++) await page.keyboard.press("Backspace");
  await check("burst flip + Enter above + unflip L");

  await ev("jump", 90);
  await ev("waitIdle", 10000);
  await ev("paste", 100, pasteText);
  await check("paste 500 lines L");

  await ev("jump", 1);
  await ev("waitIdle", 10000);
  for (let s = 0; s < 10; s++) { await ev("scroll", 720); await sleep(40); }
  await check("scroll 10 screens L");

  await page.evaluate((t: string) => { const ed = (globalThis as any).__ed; ed.open(t); ed.jump(6000); }, texts.XL);
  await check("deep jump XL before settle");
  // Typing right after a deep jump (the page engine may not have states there yet).
  await ev("place", 6005, 0, 5995);
  for (const ch of "x = [[") await key(`K3 ${ch}`, ch === " " ? "Space" : ch);
  await check("typing after deep jump XL");
}

// ---------- driver ----------
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { void dropLock().finally(() => process.exit(130)); });
mkdirSync(OUT, { recursive: true });
if (site === null && !args.has("no-build")) await buildDemo();
const server = site === null ? serveDemo(0) : null;
const driver = loadPlaywright();
const results: any[] = [];
let failed = false;

async function runConfig(browser: any, b: BrowserName, cfg: Config): Promise<any> {
  const errors: string[] = [];
  const rec: any = { browser: b, version: browser.version(), config: cfg.name, checks: [], keys: [], errors };
  const t0 = performance.now();
  let context: any = null;
  try {
    let page: any;
    try { context = await browser.newContext({ viewport: { width: 1280, height: 800 } }); page = await context.newPage(); }
    catch { context = await browser.newContext({ viewport: null }); page = await context.newPage(); }
    page.on("pageerror", (e: any) => errors.push(String(e?.message ?? e)));
    page.on("console", (m: any) => { if (m.type() === "error") errors.push(m.text()); });
    const qs = new URLSearchParams(cfg.params).toString();
    await page.goto(site !== null ? `${site}/${qs ? `?${qs}` : ""}` : `http://127.0.0.1:${server!.port}/${cfg.coi ? "coi" : "plain"}/?${qs}`, { waitUntil: "load" });
    await page.waitForFunction(() => (globalThis as any).__ed !== undefined);
    rec.ready = await page.evaluate(() => (globalThis as any).__ed.ready());
    await scenario(page, rec, cfg.plain ?? []);
    rec.stats = await page.evaluate(() => (globalThis as any).__ed.stats());
  } catch (e: any) { errors.push(`driver: ${String(e?.message ?? e).split(/\r?\n/)[0]}`); }
  try { await context?.close(); } catch { /* browser gone */ }
  rec.wallMs = Math.round(performance.now() - t0);
  return rec;
}

function judge(rec: any, cfg: Config): void {
  const bad = rec.checks.filter((c: any) => c.visibleBad || c.storeBad || !c.idle).length;
  const topologyOk = rec.ready?.topology === cfg.expect;
  // Every missed sync call's reply must still arrive (as a message) and be applied.
  const missOk = !cfg.forcedMiss || (rec.stats?.sync && rec.stats.sync.misses > 0 && rec.stats.fallback.late === rec.stats.sync.misses && rec.stats.pendingLate === 0);
  // Every edit misses: parked after the limit, so later edits never spin; probes miss too, or answer and bring the wait back.
  const gate = rec.stats?.gate, misses = rec.stats?.sync?.misses ?? 0;
  const parkOk = cfg.park === undefined ? true
    : cfg.park === "off" ? gate === null && misses > SYNC_MISS_LIMIT
    : cfg.park === "stay" ? !!gate && gate.parked && gate.parks === 1 && gate.returns === 0 && gate.probes >= 1 && misses === SYNC_MISS_LIMIT
    : !!gate && gate.returns >= 1 && gate.parks >= gate.returns && misses > SYNC_MISS_LIMIT;
  // With guessing off, no guessed batch may be painted at all.
  const guessOk = cfg.provisional !== "none" || rec.stats?.stats?.provisionalBatches === 0;
  rec.pass = bad === 0 && topologyOk && !!missOk && parkOk && guessOk && rec.checks.length === 9 && !rec.errors.length;
  if (!rec.pass) failed = true;
  const keys = rec.keys as any[];
  const ff = keys.filter(k => k.firstFrame && k.correct).length;
  console.log(`${rec.browser.padEnd(11)} ${cfg.name.padEnd(26)} ${rec.pass ? "PASS" : "FAIL"} topology=${rec.ready?.topology}${topologyOk ? "" : `(want ${cfg.expect})`} checks=${rec.checks.length - bad}/${rec.checks.length} firstFrameCorrect=${ff}/${keys.length}` +
    ` provisionalBatches=${rec.stats?.stats?.provisionalBatches ?? "?"}${guessOk ? "" : "(want 0)"}` +
    (rec.stats?.sync ? ` sync calls=${rec.stats.sync.calls} hits=${rec.stats.sync.hits} misses=${rec.stats.sync.misses} late=${rec.stats.fallback.late}` : "") +
    (rec.stats?.gate ? ` gate parks=${rec.stats.gate.parks} probes=${rec.stats.gate.probes} returns=${rec.stats.gate.returns}${parkOk ? "" : `(want ${cfg.park})`}` : cfg.park && !parkOk ? ` gate(want ${cfg.park})` : "") +
    (rec.retried ? " (retried after a browser crash)" : "") +
    (rec.errors.length ? ` errors=${rec.errors.slice(0, 2).join(" | ")}` : ""));
  for (const c of rec.checks) if (c.visibleBad || c.storeBad || !c.idle) console.log(`    ${c.name}: idle=${c.idle} visibleBad=${c.visibleBad}/${c.visibleLines} storeBad=${c.storeBad}/${c.storeLines} lines=${c.badLines.join(",")}`);
}

/** Browser close can hang on a browser that already died (seen with system Firefox); never let it hold the lock. */
const closeQuietly = (browser: any) => Promise.race([Promise.resolve().then(() => browser.close()).catch(() => {}), sleep(15000)]);
const resultFile = `${OUT}/check-${TARGET.name}-${site !== null ? `site-${configs[0]!.name}` : "demo"}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
const save = () => writeFileSync(resultFile, JSON.stringify({ when: new Date().toISOString(), target: TARGET.name, browsers, configs: configs.map(c => c.name), results }, null, 1));
const browserGone = (rec: any) => rec.errors.some((e: string) => /closed|crash|disconnected/i.test(e));
try {
  for (const b of browsers) {
    await takeLock();
    let browser = await driver.launch(b);
    try {
      for (const cfg of configs) {
        let rec = await runConfig(browser, b, cfg);
        if (browserGone(rec)) {
          // A dead browser is not a highlighter result: relaunch and run the configuration once more.
          await closeQuietly(browser);
          browser = await driver.launch(b);
          const first = rec;
          rec = await runConfig(browser, b, cfg);
          rec.retried = true;
          rec.firstAttemptErrors = first.errors;
        }
        judge(rec, cfg);
        results.push(rec);
        save();
      }
    } finally {
      await closeQuietly(browser);
      await dropLock();
    }
  }
} finally {
  server?.stop(true);
  await dropLock();
  save();
  console.log(`${failed ? "CHECK FAIL" : "CHECK PASS"}  ${resultFile}`);
}
process.exit(failed ? 1 : 0);
