// End-to-end exactness of the assembled site, one command:
//   bun tools/e2e.ts [--variants default,split,exact] [--browsers chromium,moz-firefox,webkit] [--skip-build] [--only load|editor]
// Builds each variant into its own directory, then runs, one browser at a time:
//  - the loader's checks (tools/check.ts) against that build;
//  - the editor scenarios (packages/codemirror/demo/check.ts in site mode) against the same build, served with its
//    _headers. The default build runs them twice: as shipped, and with ?guess=0, which must paint no guessed batch.
// Variants: default (isolated, guessing on), split (isolated, editor sync call compiled off), exact (guessing compiled
// off). Ends by rebuilding the defaults into <scratch>/loader/dist. Results: <scratch>/e2e/.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { LOADER, SCRATCH } from "./paths";
import { SCRATCH as SCRATCH_ROOT } from "../../../tools/shared/paths.ts";
import { startSiteServer } from "./serve";

const argv = process.argv.slice(2);
const opt = (name: string, def: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1]! : def; };
const OUT = `${SCRATCH_ROOT}/e2e`;
interface Variant { flags: string[]; expect: "sync" | "split"; runs: { name: string; query: string; provisional: "any" | "none" }[] }
const VARIANTS: Record<string, Variant> = {
  default: { flags: [], expect: "sync", runs: [{ name: "default", query: "", provisional: "any" }, { name: "default-guess0", query: "guess=0", provisional: "none" }] },
  split: { flags: ["--define", "editor.syncCall=false"], expect: "split", runs: [{ name: "split", query: "", provisional: "any" }] },
  exact: { flags: ["--no-provisional"], expect: "sync", runs: [{ name: "exact", query: "", provisional: "none" }] },
};
const variants = opt("variants", "default,split,exact").split(",");
const browsers = opt("browsers", "chromium,moz-firefox,webkit").split(",");
const only = opt("only", "");
const bun = process.execPath;
const env = { ...process.env, LUWU_HL_EDITOR_RESULTS: `${OUT}/editor` };
mkdirSync(`${OUT}/editor`, { recursive: true });
mkdirSync(SCRATCH, { recursive: true });
const dirOf = (v: string) => `${OUT}/sites/${v}`;

const summary: { step: string; status: number | null; seconds: number; tail: string }[] = [];
/** Async, so this process keeps serving the site while a check drives a browser against it. */
async function run(step: string, args: string[], cwd = LOADER, timeoutMin = 25): Promise<number | null> {
  const t0 = Date.now();
  const r = await new Promise<{ status: number | null; out: string }>(resolve => {
    const child = spawn(bun, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", d => { out += d; });
    child.stderr.on("data", d => { out += d; });
    const timer = setTimeout(() => child.kill(), timeoutMin * 60_000);
    child.on("close", status => { clearTimeout(timer); resolve({ status, out }); });
  });
  const log = r.out;
  writeFileSync(`${OUT}/${step.replace(/[^a-z0-9]+/gi, "-")}.log`, log);
  const tail = log.trim().split("\n").filter(l => /PASS|FAIL|passed|CHECK/.test(l)).slice(-40).join("\n");
  summary.push({ step, status: r.status, seconds: Math.round((Date.now() - t0) / 1000), tail });
  console.log(`${r.status === 0 ? "ok  " : "FAIL"} ${step} (${Math.round((Date.now() - t0) / 1000)} s)\n${tail}\n`);
  writeFileSync(`${OUT}/summary.json`, JSON.stringify({ at: new Date().toISOString(), summary }, null, 1));
  return r.status;
}

try {
  if (!argv.includes("--skip-build")) {
    for (const v of variants) if (await run(`build ${v}`, ["tools/build.ts", ...VARIANTS[v]!.flags, "--out", dirOf(v)], LOADER, 10) !== 0) throw new Error(`build ${v} failed`);
  }
  for (const v of variants) {
    for (const b of browsers) {
      if (only !== "editor") await run(`loader ${v} ${b}`, ["tools/check.ts", b, "--root", dirOf(v), "--out", `${OUT}/loader-${v}-${b}.json`]);
      if (only !== "loader") {
        const server = await startSiteServer(new Map(), 0, { root: dirOf(v) });
        try {
          for (const r of VARIANTS[v]!.runs) {
            await run(`editor ${r.name} ${b}`, [`${LOADER}/../codemirror/demo/check.ts`, "--site", server.origin, "--site-name", r.name, "--expect", VARIANTS[v]!.expect,
              "--provisional", r.provisional, ...(r.query ? ["--query", r.query] : []), "--browsers", b], `${LOADER}/../codemirror`);
          }
        } finally { await server.close(); }
      }
    }
  }
} finally {
  if (!argv.includes("--skip-build")) await run("rebuild the defaults into <scratch>/loader/dist", ["tools/build.ts"], LOADER, 10);
}
const failed = summary.filter(s => s.status !== 0);
console.log(failed.length === 0 ? "E2E PASS" : `E2E FAIL: ${failed.map(f => f.step).join(", ")}`);
process.exit(failed.length === 0 ? 0 : 1);
