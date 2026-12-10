// UNSCORED superlinearity sweep of the target LUWU_HL_TARGET names: one leftmost search of every key's native
// JavaScript pattern on adversarial lines, to find the sources that need a bounded family. A key is flagged when
// four times the line length costs more than seven times the time. It is a timing probe, so it reads growth, not
// milliseconds, and it is not a gate: run it after a grammar change and compare "flagged, native" with zero.
//   bun tools/sweep.ts [--max=16384]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { decodeAsset, type AssetG } from "../src/artifact.ts";
import { SCRATCH } from "../../../tools/shared/paths.ts";
import { TARGET } from "../../../tools/shared/targets.ts";

const GENERIC = [" ", "\t", "a", "1", "_", ".", "(", ")", "[", "]", "{", "}", ",", ":", ";", "=", "-", "*", "`", "#", "<", ">", "|", "&", "@", "\"", "'", "!", "?", "/", "\\", "~", "+", "\n"];

function atomsFor(key: string): string[] {
  const words = new Set<string>();
  for (const m of key.matchAll(/[a-z]{2,}/g)) words.add(m[0]);
  const out = new Set<string>(GENERIC);
  for (const w of words) { out.add(w); out.add(`${w} `); }
  return [...out];
}
const repeatTo = (unit: string, n: number): string => (unit.length === 0 ? "" : unit.repeat(Math.ceil(n / unit.length)).slice(0, n));

interface Shape { name: string; make: (n: number) => string }
function shapes(key: string): Shape[] {
  const atoms = atomsFor(key);
  const core = [" ", "a", "\n", ...atoms.filter((a) => key.includes(a.trim()) && a.trim().length > 0)];
  const out: Shape[] = [];
  for (const a of atoms) out.push({ name: `(${JSON.stringify(a)})^n`, make: (n) => repeatTo(a, n) });
  for (const a of core) for (const b of atoms) {
    if (a === b) continue;
    out.push({ name: `(${JSON.stringify(a + b)})^n`, make: (n) => repeatTo(a + b, n) });
    out.push({ name: `${JSON.stringify(a)}^n+${JSON.stringify(b)}`, make: (n) => repeatTo(a, n - b.length) + b });
    out.push({ name: `${JSON.stringify(b)}+${JSON.stringify(a)}^n`, make: (n) => b + repeatTo(a, n - b.length) });
  }
  return out;
}
function time(expression: RegExp, line: string): number {
  expression.lastIndex = 0;
  const t0 = performance.now();
  expression.exec(line);
  return performance.now() - t0;
}

const MAX = Number(process.argv.find((a) => a.startsWith("--max="))?.slice(6) ?? 16384);
const asset = JSON.parse(readFileSync(TARGET.asset, "utf8")) as AssetG;
const rows: { key: string; bounded: boolean; flagged: boolean; worst: { name: string; t1: number; t4: number; ratio: number; tMax: number | null } | null }[] = [];
for (const plan of decodeAsset(asset, TARGET.pin()).plans) {
  const expression = new RegExp(plan.pattern, plan.flags);
  const ranked: (Shape & { t: number })[] = [];
  for (const shape of shapes(plan.scannerSource)) {
    const line = `${shape.make(512)}\n`;
    ranked.push({ ...shape, t: Math.min(time(expression, line), time(expression, line)) });
  }
  ranked.sort((x, y) => y.t - x.t);
  let worst: (typeof rows)[number]["worst"] = null;
  for (const shape of ranked.slice(0, 6)) {
    const at = (n: number) => { const line = `${shape.make(n)}\n`; return Math.min(time(expression, line), time(expression, line), time(expression, line)); };
    const t1 = at(2048), t4 = at(8192);
    const ratio = t4 / Math.max(t1, 1e-3);
    if (worst === null || ratio > worst.ratio) worst = { name: shape.name, t1, t4, ratio, tMax: null };
  }
  const flagged = worst !== null && worst.ratio > 7 && worst.t4 > 1;
  if (flagged) worst!.tMax = time(expression, `${ranked.find((s) => s.name === worst!.name)!.make(MAX)}\n`);
  rows.push({ key: plan.scannerSource, bounded: plan.variantSpec !== null, flagged, worst });
  if (flagged) console.error(`${plan.variantSpec !== null ? "bounded" : "NATIVE "} ${worst!.ratio.toFixed(1)}x ${worst!.t1.toFixed(2)} -> ${worst!.t4.toFixed(2)} ms, ${worst!.tMax!.toFixed(0)} ms at ${MAX}  ${worst!.name}  ${plan.scannerSource.slice(0, 100)}`);
}
mkdirSync(`${SCRATCH}/provider/out`, { recursive: true });
writeFileSync(`${SCRATCH}/provider/out/sweep-${TARGET.name}.json`, `${JSON.stringify(rows, null, 1)}\n`);
const flagged = rows.filter((r) => r.flagged);
console.log(JSON.stringify({
  mode: "sweep (UNSCORED)", target: TARGET.name, keys: rows.length, flagged: flagged.length,
  flaggedBounded: flagged.filter((r) => r.bounded).length,
  flaggedNative: flagged.filter((r) => !r.bounded).map((r) => r.key),
  boundedNotFlagged: rows.filter((r) => r.bounded && !r.flagged).map((r) => r.key),
}));
