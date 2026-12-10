// Writes the configuration corpus's long minified line (tools/corpus/luaurc/synthetic/long/minified.json): one valid JSON
// document of about UNITS units on one line, at most DEEPEST brackets open at once, from a fixed seed. The JSON targets'
// depth bound leaves out the deep long lines of JSONTestSuite and the reader cases, so this is the long line every
// configuration target types into in the engine's long-line check, and a large minified file as a page meets one.
// Strings hold brackets only in pairs, so a bracket count over the line, strings included, reads at most one more
// than its depth.
//   bun tools/luaurcLong.ts        then bun tools/recordCorpus.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { REPO } from "./shared/paths.ts";
import { mulberry32 } from "./shared/random.ts";

const OUT = `${REPO}/tools/corpus/luaurc/synthetic/long`;
const SEED = 0x10e6;
const UNITS = 250_000;
const DEEPEST = 8;
const KEYS = ["name", "version", "languageMode", "lint", "globals", "aliases", "enabled", "path", "tags", "score", "ratio", "note", "é", "日本", "$schema", "a b", "😀"];
/** String pieces, already escaped as JSON writes them. */
const PIECES = ["word", "src/lib", " ", "a b", "x=1", '\\"', "\\\\", "\\n", "\\t", "\\u00e9", "\\/", "é", "日本語", "😀", "[a]", "{b}", ": ", ", ", "//", "/*", "true", "null"];
const NUMBERS = ["0", "-1", "42", "3.25", "-0.5", "1e-7", "6.02E23", "1000000", "-2.5e+3"];

const random = mulberry32(SEED);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!;
const count = (least: number, most: number) => least + Math.floor(random() * (most - least + 1));

const string = () => `"${Array.from({ length: count(0, 5) }, () => pick(PIECES)).join("")}"`;
const key = () => (random() < 0.7 ? `"${pick(KEYS)}"` : `"k${count(0, 999)}"`);

/** A value inside `depth` open brackets; a container opens one more, so none opens past DEEPEST. */
function value(depth: number): string {
  const r = random();
  if (depth < DEEPEST && r < 0.18) return `{${Array.from({ length: count(1, 6) }, () => `${key()}:${value(depth + 1)}`).join(",")}}`;
  if (depth < DEEPEST && r < 0.3) return `[${Array.from({ length: count(0, 6) }, () => value(depth + 1)).join(",")}]`;
  if (r < 0.55) return string();
  if (r < 0.8) return pick(NUMBERS);
  if (r < 0.9) return pick(["true", "false"]);
  return "null";
}

// One array of records, each an object one level in, until the line reaches UNITS.
const records: string[] = [];
let units = 2;
while (units < UNITS) {
  const record = `{${Array.from({ length: count(2, 8) }, () => `${key()}:${value(2)}`).join(",")}}`;
  records.push(record);
  units += record.length + 1;
}
const line = `[${records.join(",")}]`;

JSON.parse(line);
if (/[\r\n]/.test(line)) throw new Error("luaurcLong: the line holds a line break");
let open = 0, most = 0;
for (const c of line) {
  if (c === "[" || c === "{") most = Math.max(most, ++open);
  else if (c === "]" || c === "}") open--;
}
if (most > DEEPEST + 1 || open !== 0) throw new Error(`luaurcLong: brackets reach ${most} and end ${open} open`);

mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/minified.json`, line);
console.log(`luaurcLong: ${line.length} units, ${records.length} records, brackets at most ${most} deep, in ${OUT}/minified.json`);
