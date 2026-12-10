/*
  Acceptance lines for the playground web-app spec, "What it needs from luwu-highlight", items 1-6, 9-15 and 17, and its build plan's tools item.
  bun packages/loader/test/acceptance/run.ts [--only 1,3,tools] [--list] [--no-build] [--no-dom]
  --no-build holds every line that runs the build function or the build tool; --no-dom runs without happy-dom.
*/
import { installDom } from "./dom.ts";
import { realDriver } from "./driver.ts";
import { type Ctx, Failure, hasDom, isUnbound, type Line, makeTmp, NotRun, Pending, removeTree } from "./harness.ts";
import type { Driver, Need } from "./port.ts";
import { lines as build } from "./lines/build.ts";
import { lines as page } from "./lines/page.ts";
import { lines as targets } from "./lines/targets.ts";
import { lines as codemirrorView } from "./lines/codemirror-view.ts";
import { lines as roles } from "./lines/roles.ts";
import { lines as identity } from "./lines/identity.ts";
import { lines as embed } from "./lines/embed.ts";
import { lines as staticBlocks } from "./lines/static.ts";

export const ALL: Line[] = [...build, ...page, ...targets, ...codemirrorView, ...roles, ...identity, ...embed, ...staticBlocks];
const ORDER = ["1", "2", "3", "5", "6", "9", "10", "11", "12", "13", "14", "15", "17", "tools"];
const SPEC = "web-app spec, \"What it needs from luwu-highlight\"";
// Captured at load: item 6's line makes long wall timers fire at once while it runs.
const wallTimeout = globalThis.setTimeout;
const wallClear = globalThis.clearTimeout;
const BUILDS: Need[] = ["build", "buildTool", "buildToolWithDependencyRoot"];

export interface RunOptions {
  holdBuilds?: string;
}

export type Status = "PASS" | "FAIL" | "PENDING" | "NOT RUN";
export interface Outcome {
  line: Line;
  status: Status;
  detail: string;
}

export async function runLines(selected: Line[], driver: Driver, report: (o: Outcome) => void = () => {}, options: RunOptions = {}): Promise<Outcome[]> {
  const temps: string[] = [];
  const cache = new Map<string, Promise<unknown>>();
  const notes: string[] = [];
  const ctx: Ctx = {
    tmp(name) {
      const dir = makeTmp(name);
      temps.push(dir);
      return dir;
    },
    once<T>(key: string, make: () => Promise<T>): Promise<T> {
      if (!cache.has(key)) cache.set(key, make());
      return cache.get(key) as Promise<T>;
    },
    note: (text) => notes.push(text),
    dom: hasDom(),
  };
  const outcomes: Outcome[] = [];
  try {
    for (const line of selected) {
      const outcome = await runOne(line, driver, ctx, notes, options);
      outcomes.push(outcome);
      report(outcome);
    }
  } finally {
    for (const dir of temps) removeTree(dir);
  }
  return outcomes;
}

async function runOne(line: Line, driver: Driver, ctx: Ctx, notes: string[], options: RunOptions): Promise<Outcome> {
  if (line.notRun) return { line, status: "NOT RUN", detail: line.notRun };
  const gaps = (line.needs ?? []).map((n) => isUnbound(driver, n)).filter((g): g is string => g !== null);
  if (gaps.length > 0) return { line, status: "PENDING", detail: `gap: ${[...new Set(gaps)].join("; ")}${line.dom && !ctx.dom ? " (also needs a DOM)" : ""}` };
  if (options.holdBuilds && line.needs?.some((n) => BUILDS.includes(n))) return { line, status: "NOT RUN", detail: options.holdBuilds };
  if (line.dom && !ctx.dom) return { line, status: "NOT RUN", detail: "needs a DOM: run without --no-dom" };
  notes.length = 0;
  let timer: ReturnType<typeof wallTimeout> | undefined;
  try {
    await Promise.race([
      line.run(driver, ctx),
      new Promise((_, fail) => (timer = wallTimeout(() => fail(new Failure(`timed out after ${(line.timeoutMs ?? 60_000) / 1000} s`)), line.timeoutMs ?? 60_000))),
    ]);
    return { line, status: "PASS", detail: notes.join("; ") };
  } catch (error) {
    if (error instanceof Pending) return { line, status: "PENDING", detail: error.message };
    if (error instanceof NotRun) return { line, status: "NOT RUN", detail: error.message };
    const message = error instanceof Failure ? error.message : `threw ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`;
    return { line, status: "FAIL", detail: message };
  } finally {
    wallClear(timer);
  }
}

function print(o: Outcome): void {
  console.log(`${o.status.padEnd(8)} item ${o.line.item.padEnd(5)} "${o.line.words}"`);
  if (o.detail) console.log(`         ${o.detail}`);
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (!argv.includes("--no-dom")) installDom();
  const only = argv.includes("--only") ? new Set(argv[argv.indexOf("--only") + 1]!.split(",")) : null;
  const selected = ALL.filter((l) => !only || only.has(l.item)).sort((a, b) => ORDER.indexOf(a.item) - ORDER.indexOf(b.item));
  if (argv.includes("--list")) {
    for (const l of selected) console.log(`item ${l.item.padEnd(5)} "${l.words}"`);
    process.exit(0);
  }
  console.log(`Acceptance: ${SPEC}, items 1-6, 9-15, 17, and the tools item (build plan, "Changes owed to luwu-highlight"). DOM: ${hasDom() ? "yes" : "no"}`);
  process.on("unhandledRejection", (error) => console.log(`         (unhandled rejection: ${error})`));
  const holdBuilds = argv.includes("--no-build") ? "held by --no-build: it runs the build function or the build tool" : undefined;
  const outcomes = await runLines(selected, await realDriver(), print, { holdBuilds });
  const count = (s: Status) => outcomes.filter((o) => o.status === s).length;
  console.log(`\n${count("PASS")} pass, ${count("FAIL")} fail, ${count("PENDING")} pending, ${count("NOT RUN")} not run, of ${outcomes.length} lines`);
  process.exit(count("FAIL") > 0 ? 1 : 0);
}
