// The editor package's check, one command: the two-realm simulator with guessed batches, the shared-reply
// protocol with a real Worker, then the demo scenarios in Chromium, Firefox and the WebKit port.
//   bun test/check.ts [--no-browser]
import { spawnSync } from "node:child_process";

const here = import.meta.dir.replaceAll("\\", "/");
const bun = process.execPath;
const steps: [string, string[]][] = [
  ["simulator (two realms, guessed batches)", [bun, "--define", "__LUWU_HL_ENGINE_PROVISIONAL__=true", `${here}/sim.ts`, "2", "tm"]],
  ["sync protocol", [bun, `${here}/sync.ts`]],
  ["units: several engines on one worker", [bun, `${here}/hosts.ts`]],
];
if (!process.argv.includes("--no-browser")) steps.push(["demo scenarios, 3 browsers", [bun, `${here}/../demo/check.ts`]]);
let ok = true;
for (const [name, [cmd, ...args]] of steps) {
  const t0 = performance.now();
  const r = spawnSync(cmd!, args, { cwd: `${here}/..`, stdio: "inherit" });
  console.log(`${r.status === 0 ? "PASS" : "FAIL"} ${name} (${Math.round((performance.now() - t0) / 1000)} s)`);
  if (r.status !== 0) ok = false;
}
console.log(ok ? "EDITOR CHECK PASS" : "EDITOR CHECK FAIL");
process.exit(ok ? 0 : 1);
