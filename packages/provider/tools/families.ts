// The gates of the bounded families, on every bounded source of every target's grammar set:
//   recogniser   sources a family must refuse, and near misses it must still accept;
//   fuzz         each variant's executor against pinned (?WDS) Oniguruma (tools/familyFuzz.ts), starts inside
//                surrogate pairs included;
//   controls     broken copies of the families, each fuzzed on its own family: every one must be caught;
//   work bound   every observed call within the family's declared multiplier * n + constant on adversarial lines
//                up to n = 65,536, the observed executor agreeing with the production one, and a deliberately
//                quadratic copy that must break the bound.
//   bun tools/families.ts [--quick] [--only=<family substring>] [--no-controls] [--max=65536]
// Prints one JSON summary (also written to <scratch>/provider/out/families.json); exit 1 on any failure.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { scannerKeys } from "../src/assetKeys.ts";
import { recognizeVariant } from "../src/bounded/familySources.ts";
import type { VariantSpec } from "../src/bounded/variants.ts";
import { fuzzVariant, type Factory, type FuzzResult } from "./familyFuzz.ts";
import { onigLib } from "../../../tools/shared/oracle.ts";
import { SCRATCH } from "../../../tools/shared/paths.ts";
import { TARGET_NAMES, target } from "../../../tools/shared/targets.ts";

const SRC = resolve(import.meta.dirname, "../src").replaceAll("\\", "/");
const OUT = `${SCRATCH}/provider`;
const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith("--only="))?.slice(7);
const quick = args.includes("--quick");
const MAX = Number(args.find((a) => a.startsWith("--max="))?.slice(6) ?? 65536);
const t0 = performance.now();
const failures: string[] = [];

// ---------- the variants: every source of every target that a family claims ----------
interface Variant { readonly source: string; readonly in: string; readonly spec: VariantSpec }
const keysOf = new Map(TARGET_NAMES.map((name) => [name, new Set(scannerKeys(target(name).grammarTexts().map((text) => JSON.parse(text))))]));
const variants: Variant[] = [];
for (const source of new Set([...keysOf.values()].flatMap((keys) => [...keys]))) {
  const spec = recognizeVariant(source);
  if (spec === null || (only !== undefined && !spec.family.includes(only))) continue;
  variants.push({ source, in: [...keysOf].filter(([, keys]) => keys.has(source)).map(([name]) => name).join("+"), spec });
}

// ---------- recogniser ----------
const refuse = [
  String.raw`(?=\s*[=\\-;])`, // escaped backslash, then a range
  String.raw`(?=\s*[a-z])`, // range
  String.raw`(?=\s*[^=;])`, // negation
  String.raw`(?=\s*[=&&;])`, // Oniguruma class intersection
  String.raw`(?=\s*[ ;])`, // whitespace in a run-end set
  String.raw`(?=\s*\w)`, // shorthand class
  String.raw`(?=[,}])`, // already linear: stays native
  String.raw`(?=\s*[=;])x`, // trailing text
  String.raw`(\.)?\s*(\.)`, // prefix equals brace
  String.raw`(\[)([^\)\n]*)(\])(\()([^)\n]*)(\))`, // class closer differs from the literal closer
  String.raw`^\s*\b(Implements)\b(?=\s+[a-zA-Z_])`, // keyword outside [a-z]
  String.raw`^\s*(declare)\s+(function)`, // no trailing boundary
  String.raw`^\s*(declare)\s+(?!(?:function)\b)([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?::|;|$))`, // other followers
  String.raw`^\s*(declare)\s+(?!(?:function|Extern)\b)([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?::|;|--|$))`, // word outside [a-z]
  String.raw`^\s*\b(implements)\b(?=\s+[a-zA-Z_]|\s*\[)`, // another unit than (
  String.raw`^\s*(---)(?=\s*` + "```" + String.raw`)`, // positive lookahead
  String.raw`^\s*(---)\s*(` + "```" + String.raw`(?:luwu))\s*$`, // group not optional
  String.raw`^\s*(---)\s*(` + "```" + String.raw`luwu)\s*`, // no line end
  String.raw`(?<![.:])\bmatch\b(?=\s+(?:local\b|[^\s=]))`, // no line-start arm: already linear, stays native
  String.raw`^\s*\bcase\b(?=\s*(?:is\b))`, // the run may be empty
  String.raw`^\s*\bcase\b(?=\s+(?:[^=]))`, // negated class without \s
  String.raw`^\s*\bcase\b(?=\s+(?:[^\s-=]))`, // - before the last unit
  String.raw`^\s*\bcase\b(?=\s+(?:Is\b))`, // follower outside [a-z]
  String.raw`^\s*\bcase\b(?=\s+(?:[a-zA-Z_][a-zA-Z0-9_]*\s*(?:is)\b))`, // the run after the name may be empty
  String.raw`^\s*\bcase\b(?=\s+(?:[a-zA-Z_][a-zA-Z0-9_]*\s+(?:is)))`, // no boundary after the word
  String.raw`^\s*\bcase\b(?=\s+(?:[a-z][a-z0-9]*\s+(?:is)\b))`, // another name class
  String.raw`(?<=[{,;])\s*\b([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?:[,;}]|--|$))`, // no line-start lead: already linear, stays native
  String.raw`(?:^|(?<=[{a]))\s*\b([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?:[,;}]|--|$))`, // a word unit among the leads
  String.raw`(?:^|(?<=[{,;]))\s*\b([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?:[,;}]|--))`, // no line end
];
const accept = [
  String.raw`(?=\s*[=;-])`, // trailing - is literal
  String.raw`(?=\s*[\-=;])`, // escaped -
  String.raw`(?=\s*while\b|\s*[=;])|^(?!\s*[|&])`,
  String.raw`^\s*(expect)\s+(function)\b`, // another keyword
  String.raw`^\s*(declare)\s+(?!(?:function)\b)([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?::|;|--|$))`, // a shorter word list
  String.raw`^\s*\b(needs)\b(?=\s+[a-zA-Z_]|\s*\()`, // the ( arm
  String.raw`^\s*(---)\s*(` + "```" + String.raw`luwu)\s*$`, // an info word that is not optional
  String.raw`^\s*\bcase\b(?=\s+(?:is\b))`, // a line-start arm alone
  String.raw`^\s*\bcase\b(?=\s+(?:[a-zA-Z_][a-zA-Z0-9_]*\s+(?:when)\b))`, // a name and then a word, alone
  String.raw`(?:^|(?<=[(]))\s*\b([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?:[)]|--|$))`, // other leads and ends
];
const recogniser = {
  acceptedButShouldRefuse: refuse.filter((s) => recognizeVariant(s) !== null),
  refusedButShouldAccept: accept.filter((s) => recognizeVariant(s) === null),
};
if (recogniser.acceptedButShouldRefuse.length + recogniser.refusedButShouldAccept.length > 0) failures.push("recogniser");

// ---------- fuzz ----------
async function factoryFrom(srcDir: string): Promise<Factory> {
  const bounded = await import(`${srcDir}/bounded/index.ts`);
  const subject = await import(`${srcDir}/subject.ts`);
  return {
    createExecutor: (source, spec, slot) => bounded.createBoundedExecutor({ scannerSource: source, variant: slot, variantSpec: spec }),
    createSubject: (input) => subject.createMatchSubject(input),
  };
}
const lib = await onigLib();
const production = await factoryFrom(SRC);
const fuzz: (FuzzResult & { in: string; seconds: number })[] = [];
for (const [slot, v] of variants.entries()) {
  const t = performance.now();
  const r = fuzzVariant(lib, v.source, v.spec, slot, production, quick ? { random: 1000, longStarts: 4 } : {});
  fuzz.push({ ...r, in: v.in, seconds: Math.round((performance.now() - t) / 1000) });
  console.error(`${r.mismatches === 0 ? "ok  " : "FAIL"} ${r.family.padEnd(32)} ${v.in.padEnd(10)} inputs ${r.inputs} calls ${r.calls} mid-pair ${r.midPairStarts} mismatches ${r.mismatches} ${v.source.slice(0, 50)}${r.first ? `\n     first: ${r.first}` : ""}`);
  if (r.mismatches > 0) failures.push(`fuzz ${v.source.slice(0, 40)}`);
}

// ---------- controls: one broken copy at a time, in a scratch copy of src/ ----------
const mutate = (name: string, file: string, from: string, to: string): string => {
  const dir = `${OUT}/mutants/${name}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(SRC, `${dir}/src`, { recursive: true });
  const path = `${dir}/src/${file}`;
  const text = readFileSync(path, "utf8");
  if (text.split(from).length !== 2) throw new Error(`control ${name}: anchor not found exactly once in ${file}`);
  writeFileSync(path, text.replace(from, to));
  return `${dir}/src`;
};
const MUTANTS: { name: string; family: string; file: string; from: string; to: string }[] = [
  { name: "executor: start inside a surrogate pair not moved to the pair start", family: "luwu-run-lookahead-v1", file: "bounded/index.ts",
    from: "algorithm.match(subject, nativeStartFor(input, startPosition))", to: "algorithm.match(subject, startPosition)" },
  { name: "run: line-start arm ignores its forbidden set", family: "luwu-run-lookahead-v1", file: "bounded/runLookahead.ts",
    from: "if (end < 0 || !inSet(forbidden, end)) {", to: "if (end < 0 || true) {" },
  { name: "run: keyword without trailing boundary", family: "luwu-run-lookahead-v1", file: "bounded/runLookahead.ts",
    from: "literalAt(input, q, keyword, work) &&\n      hasTrailingBoundary(input, q + keyword.length, work)", to: "literalAt(input, q, keyword, work)" },
  { name: "run: whitespace run stops at LF", family: "luwu-run-lookahead-v1", file: "bounded/runLookahead.ts",
    from: "if (!isAsciiSpace(next)) break;", to: "if (!isAsciiSpace(next) || next === 0x0a) break;" },
  { name: "units: ^ also after a final LF", family: "luwu-run-lookahead-v1", file: "bounded/units.ts",
    from: "(position < input.length && input.charCodeAt(position - 1) === 0x0a)", to: "(position <= input.length && input.charCodeAt(position - 1) === 0x0a)" },
  { name: "complex: extern-type arm dropped", family: "luwu-complex-type-scope-end-v2", file: "bounded/complexTypeBoundaryIndex.ts",
    from: "  if (!shape.externType) return false;\n", to: "  return false;\n" },
  { name: "complex: last keyword of each first unit skipped", family: "luwu-complex-type-scope-end-v2", file: "bounded/complexTypeBoundaryIndex.ts",
    from: "for (let index = 0; index < keywords.length; index += 1) {\n    if (keywordRestAt", to: "for (let index = 0; index < keywords.length - 1; index += 1) {\n    if (keywordRestAt" },
  { name: "complex: export alone taken without its trailing boundary", family: "luwu-complex-type-scope-end-v2", file: "bounded/complexTypeBoundaryIndex.ts",
    from: "if (shape.exportAlone) return hasTrailingBoundary(input, position + 6, work);", to: "if (shape.exportAlone) return true;" },
  { name: "brace: unmatched group reported as 0xffffffff always", family: "luwu-optional-prefix-brace-v1", file: "bounded/optionalPrefixBrace.ts",
    from: "prefixed ? -1 : unmatchedCaptureOffset(subject)", to: "prefixed ? -1 : 0xffff_ffff" },
  { name: "brace: run after the prefix not skipped past its end", family: "luwu-optional-prefix-brace-v1", file: "bounded/optionalPrefixBrace.ts",
    from: "        position = q;\n        addStateTransitions(work);\n      }\n      return finish", to: "        position = q + 1;\n        addStateTransitions(work);\n      }\n      return finish" },
  { name: "link: classes accept a line feed", family: "luwu-delimited-link-v1", file: "bounded/delimitedLink.ts",
    from: "if (unit === close || unit === 0x0a) break;", to: "if (unit === close) break;" },
  { name: "line-start keyword: a digit accepted after the keyword's whitespace", family: "luwu-line-start-keyword-v1", file: "bounded/lineStartKeyword.ts",
    from: "(next > end && isAsciiIdentifierStart(unit))", to: "(next > end && (isAsciiIdentifierStart(unit) || unit === 0x31))" },
  { name: "line-start keyword: a ( taken only after whitespace", family: "luwu-line-start-keyword-v1", file: "bounded/lineStartKeyword.ts",
    from: "(paren && unit === 0x28)", to: "(paren && unit === 0x28 && next > end)" },
  { name: "identifier: one unit after a failed identifier skipped", family: "luwu-identifier-before-colon-v1", file: "bounded/identifierBeforeColon.ts",
    from: "position = identifierEnd;", to: "position = identifierEnd + 2;" },
  { name: "line-start declaration: word without trailing boundary", family: "luwu-line-start-declaration-v1", file: "bounded/lineStartDeclaration.ts",
    from: "return literalAt(input, from, word, work) && hasTrailingBoundary(input, end, work) ? end : -1;", to: "return literalAt(input, from, word, work) ? end : -1;" },
  { name: "line-start declaration: a line feed after the name is not a line end", family: "luwu-line-start-declaration-v1", file: "bounded/units.ts",
    from: "if (unit === 0x0a) return end;", to: "if (unit === 0x0a) return -1;" },
  { name: "line-start declaration: a single - accepted after the name", family: "luwu-line-start-declaration-v1", file: "bounded/units.ts",
    from: "if (input.charCodeAt(cursor + 1) === 0x2d) return end;", to: "return end;" },
  { name: "line-start declaration: after a miss the search resumes past the keyword's length", family: "luwu-line-start-declaration-v1", file: "bounded/lineStartDeclaration.ts",
    from: "position = afterNextLf(input, q, work);", to: "position = afterNextLf(input, afterKeyword, work);" },
  { name: "fence: the info word's shorter form not tried", family: "luwu-line-start-fence-v1", file: "bounded/lineStartFence.ts",
    from: "if (tail.lastOptional) infos.push(tail.info.slice(0, -1));", to: "" },
  { name: "fence: a line end inside the run after the info not taken", family: "luwu-line-start-fence-v1", file: "bounded/lineStartFence.ts",
    from: "return cursor === input.length ? cursor : lastLf;", to: "return cursor === input.length ? cursor : -1;" },
  { name: "fence: the fence looked for right after the head, not past its run", family: "luwu-line-start-fence-v1", file: "bounded/lineStartFence.ts",
    from: "const at = runEnd(input, afterHead, work);", to: "const at = afterHead;" },
  { name: "fence: after a miss the search resumes past the head's length", family: "luwu-line-start-fence-v1", file: "bounded/lineStartFence.ts",
    from: "position = afterNextLf(input, q, work);", to: "position = afterNextLf(input, afterHead, work);" },
  { name: "follower: the lead's units not refused before the keyword", family: "luwu-keyword-follower-v1", file: "bounded/keywordFollower.ts",
    from: "if (isAsciiWord(before) || inSet(arm.notAfter!, before)) continue;", to: "if (isAsciiWord(before)) continue;" },
  { name: "follower: an empty run accepted after the keyword", family: "luwu-keyword-follower-v1", file: "bounded/keywordFollower.ts",
    from: "return r > end && r < input.length", to: "return r >= end && r < input.length" },
  { name: "follower: a - taken without its digit", family: "luwu-keyword-follower-v1", file: "bounded/keywordFollower.ts",
    from: "if (isDigit(input.charCodeAt(r + 1))) return true;", to: "return true;" },
  { name: "follower: a line-start arm read at the line start, not where its run ends", family: "luwu-keyword-follower-v1", file: "bounded/keywordFollower.ts",
    from: "lineEnd = armAt(arm, input, q, work);", to: "lineEnd = armAt(arm, input, position, work);" },
  { name: "follower: a name's word taken without its trailing boundary", family: "luwu-keyword-follower-v1", file: "bounded/keywordFollower.ts",
    from: "if (literalAt(input, t, word, work) && hasTrailingBoundary(input, t + word.length, work)) return true;", to: "if (literalAt(input, t, word, work)) return true;" },
  { name: "follower: a name read as its first unit alone", family: "luwu-keyword-follower-v1", file: "bounded/keywordFollower.ts",
    from: "if (!isAsciiWord(input.charCodeAt(end))) break;\n    end += 1;", to: "break;" },
  { name: "item name: a unit from the lead set not taken as a lead", family: "luwu-item-name-v1", file: "bounded/itemName.ts",
    from: "lead = inSet(leads, input.charCodeAt(position - 1));", to: "lead = false;" },
  { name: "item name: the name read at the lead, not where its run ends", family: "luwu-item-name-v1", file: "bounded/itemName.ts",
    from: "nameEnd = nameAloneEnd(input, runTo, endSet, work);", to: "nameEnd = nameAloneEnd(input, position, endSet, work);" },
  { name: "item name: the end units not read after the name", family: "luwu-item-name-v1", file: "bounded/units.ts",
    from: "if (inSet(ends, unit)) return end;", to: "" },
];
const controls: { control: string; caught: boolean; caughtBy: string | null }[] = [];
if (!args.includes("--no-controls")) {
  for (const [index, m] of MUTANTS.entries()) {
    if (only !== undefined && !m.family.includes(only)) continue;
    const broken = await factoryFrom(mutate(`m${index}`, m.file, m.from, m.to));
    let caughtBy: string | null = null;
    for (const [slot, v] of variants.entries()) {
      if (v.spec.family !== m.family) continue;
      const r = fuzzVariant(lib, v.source, v.spec, slot, broken, { random: 1500, longStarts: 4 });
      if (r.mismatches > 0) { caughtBy = `${v.source.slice(0, 50)}: ${r.first}`; break; }
    }
    controls.push({ control: m.name, caught: caughtBy !== null, caughtBy });
    console.error(`${caughtBy !== null ? "caught " : "MISSED "} ${m.name}`);
    if (caughtBy === null) failures.push(`control not caught: ${m.name}`);
  }
}

// ---------- work bound ----------
const RUNS = [" ", "\n", " \n", "\t", "x", "_", "a ", ". ", "[a](", "[", "(", "implements\n", "needs\n", "declare\n", "declare a ", "a: ", "a.b ", "--", "\n|", '"', '\\"', '"a" ', "\\", "---\n", "\ncase ", "match ", "case ab\n", "\ncase ab ", "{ ", "{a ", "a\n", ",a "];
const TERMS = ["", "x", "1", "|", "&", "]", "(", "*", "{", "=", ":", "do", "type", "@", '"', '":', "```", "is", "export", "when", "--", "}"];
interface Bound { violations: number; calls: number; maxPerUnit: number; multiplier: number; constant: number; worstShape: string; startZero: Record<string, number>; disagreements: number }
function shapes(n: number): { name: string; line: string }[] {
  const out: { name: string; line: string }[] = [];
  for (const run of RUNS) {
    const body = run.repeat(Math.ceil(n / run.length)).slice(0, n);
    for (const term of TERMS) out.push({ name: `${JSON.stringify(run)}^n+${JSON.stringify(term)}`, line: `${body}${term}\n` });
    out.push({ name: `"a"+${JSON.stringify(run)}^n`, line: `a${body}\n` });
  }
  return out;
}
async function measure(srcDir: string, measured: readonly Variant[], lengths: readonly number[]): Promise<Record<string, Bound>> {
  const bounded = await import(`${srcDir}/bounded/index.ts`);
  const subject = await import(`${srcDir}/subject.ts`);
  const report: Record<string, Bound> = {};
  for (const [slot, v] of measured.entries()) {
    let last: any = null;
    const observed = bounded.createBoundedExecutor({ scannerSource: v.source, variant: slot, variantSpec: v.spec }, (w: any) => { last = w; });
    const plain = bounded.createBoundedExecutor({ scannerSource: v.source, variant: slot + 1000, variantSpec: v.spec });
    const b: Bound = { violations: 0, calls: 0, maxPerUnit: 0, multiplier: 0, constant: 0, worstShape: "", startZero: {}, disagreements: 0 };
    for (const n of lengths) {
      let zeroMax = 0;
      for (const shape of shapes(n)) {
        const line = shape.line;
        const len = line.length;
        const starts = new Set<number>([0]);
        const step = n >= 65536 ? len >> 2 : Math.max(1, len >> 5);
        for (let s = 0; s <= len; s += step) starts.add(s);
        for (let s = Math.max(0, len - 8); s <= len; s += 1) starts.add(s);
        // A fresh subject per start makes every call pay its own walk (no shared table).
        for (const s of [...starts].sort((x, y) => x - y)) {
          last = null;
          const got = observed.match(subject.createMatchSubject(line), s);
          b.calls += 1;
          if (last === null) { b.violations += 1; continue; }
          b.multiplier = last.multiplier;
          b.constant = last.constant;
          if (last.total > last.multiplier * len + last.constant) b.violations += 1;
          const perUnit = last.total / len;
          if (perUnit > b.maxPerUnit) { b.maxPerUnit = perUnit; b.worstShape = `${shape.name} n=${n} start=${s}`; }
          if (s === 0) zeroMax = Math.max(zeroMax, perUnit);
          if (n <= 4096) {
            const want = plain.match(subject.createMatchSubject(line), s);
            if (JSON.stringify(want?.captureIndices ?? null) !== JSON.stringify(got?.captureIndices ?? null)) b.disagreements += 1;
          }
        }
      }
      b.startZero[String(n)] = +zeroMax.toFixed(3);
    }
    b.maxPerUnit = +b.maxPerUnit.toFixed(3);
    // The slot keeps the key unique: the complex-type sources share their first 48 units.
    report[`${slot} ${v.spec.family} ${v.in} ${v.source.slice(0, 48)}`] = b;
  }
  return report;
}
const lengths = [1024, 4096, 16384, 65536].filter((n) => n <= (quick ? 4096 : MAX));
const workBound = await measure(SRC, variants, lengths);
if (Object.keys(workBound).length !== variants.length) failures.push("work bound: not one report per variant");
for (const [key, b] of Object.entries(workBound)) {
  console.error(`${b.violations === 0 && b.disagreements === 0 ? "ok  " : "FAIL"} ${key.padEnd(90)} bound ${b.multiplier}n+${b.constant} max ${b.maxPerUnit}/unit calls ${b.calls}`);
  if (b.violations > 0 || b.disagreements > 0) failures.push(`work bound ${key}`);
}
// The test's teeth: the run-lookahead family with its run cache disabled rescans the run at every position.
// Without a run-lookahead variant to break, the bound test has shown nothing about itself, so that fails too.
const teethVariants = variants.filter((v) => v.spec.family === "luwu-run-lookahead-v1").slice(0, 1);
let teeth: (Bound & { variant: string }) | null = null;
if (teethVariants.length === 0 && only === undefined) failures.push("no run-lookahead variant for the quadratic control");
if (teethVariants.length > 0) {
  const quadratic = mutate("quadratic-run", "bounded/runLookahead.ts", "if (position < runFrom || position >= runEnd) {", "if (true) {");
  teeth = { variant: teethVariants[0]!.source, ...Object.values(await measure(quadratic, teethVariants, [4096]))[0]! };
  console.error(`${teeth.violations > 0 ? "caught " : "MISSED "} quadratic run-lookahead copy: ${teeth.violations} bound violations, max ${teeth.maxPerUnit}/unit`);
  if (teeth.violations === 0) failures.push("quadratic copy stayed inside the bound");
}
rmSync(`${OUT}/mutants`, { recursive: true, force: true });

const summary = {
  ok: failures.length === 0,
  failures,
  quick,
  variants: variants.length,
  byTarget: Object.fromEntries(TARGET_NAMES.map((name) => [name, variants.filter((v) => v.in.split("+").includes(name)).length])),
  recogniser: { refuse: refuse.length, accept: accept.length, ...recogniser },
  fuzz: {
    inputs: fuzz.reduce((a, r) => a + r.inputs, 0), calls: fuzz.reduce((a, r) => a + r.calls, 0),
    midPairStarts: fuzz.reduce((a, r) => a + r.midPairStarts, 0), mismatches: fuzz.reduce((a, r) => a + r.mismatches, 0), results: fuzz,
  },
  controls,
  workBound: { lengths, variants: Object.keys(workBound).length, report: workBound, teeth },
  seconds: Math.round((performance.now() - t0) / 1000),
};
mkdirSync(`${OUT}/out`, { recursive: true });
writeFileSync(`${OUT}/out/families.json`, `${JSON.stringify(summary, null, 1)}\n`);
console.log(JSON.stringify({ ok: summary.ok, failures, variants: summary.variants, byTarget: summary.byTarget, fuzz: { inputs: summary.fuzz.inputs, calls: summary.fuzz.calls, midPairStarts: summary.fuzz.midPairStarts, mismatches: summary.fuzz.mismatches }, controls: `${controls.filter((c) => c.caught).length}/${controls.length} caught`, workBoundViolations: Object.values(workBound).reduce((a, b) => a + b.violations, 0), teeth: teeth?.violations ?? null, seconds: summary.seconds }));
process.exit(summary.ok ? 0 : 1);
