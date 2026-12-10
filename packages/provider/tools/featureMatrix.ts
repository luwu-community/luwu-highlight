// Exactness of the non-default feature configurations, through Bun's --define.
//   bun tools/featureMatrix.ts
import { spawnSync } from "node:child_process";

const CONFIGS: Record<string, Record<string, boolean>> = {
  "all-off": { EIGHT_BIT_COPY: false, REAPPEND_NEWLINE: false, SKIP_CAPTURE_RERUN: false, DISPATCH: false, LITERAL_STARTS_WITH: false, UNFROZEN_CAPTURES: false, LAZY_COMPLEX_TABLE: false, LIGHT_CHECKS: false },
  "full-checks": { LIGHT_CHECKS: false },
  "text-decoder-copy": { TEXT_DECODER_COPY: true },
  "json-copy-with-newline": { REAPPEND_NEWLINE: false },
  "p1-only": { DISPATCH: false, LITERAL_STARTS_WITH: false },
  "dispatch-no-p1-no-p6": { SKIP_CAPTURE_RERUN: false, LITERAL_STARTS_WITH: false },
  "eager-table-frozen": { LAZY_COMPLEX_TABLE: false, UNFROZEN_CAPTURES: false },
};
const ONLY = "--only=asset,corpus,replay,mutation,t5,lazy-table";
const rows: unknown[] = [];
let ok = true;
for (const [name, config] of Object.entries(CONFIGS)) {
  const defines = Object.entries(config).flatMap(([key, value]) => ["--define", `__LUWU_HL_PROVIDER_${key}__=${value}`]);
  const child = spawnSync(process.execPath, [...defines, `${import.meta.dir}/exactness.ts`, "--no-webkit", "--no-node", "--t5max=4000", ONLY], { encoding: "utf8", maxBuffer: 64 << 20 });
  let summary: any = null;
  try { summary = JSON.parse(child.stdout.trim().split("\n").pop() ?? ""); } catch { /* stays null */ }
  const pass = child.status === 0 && summary?.ok === true;
  if (!pass) ok = false;
  rows.push({ config: name, features: summary?.features ?? null, ok: pass, failures: summary?.failures ?? child.stderr.slice(-300) });
  console.error(`${name}: ${pass ? "ok" : "FAIL"}`);
}
console.log(JSON.stringify({ mode: "feature-matrix", rows, ok }));
process.exit(ok ? 0 : 1);
