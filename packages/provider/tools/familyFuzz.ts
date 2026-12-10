// Differential fuzz of one bounded variant against pinned Oniguruma (tools/families.ts runs it). Reusable
// as an asset build gate: fuzzVariant(source, spec) returns mismatches and
// counts. Inputs, per variant, from a token alphabet derived from its spec:
//   - every string of up to three tokens (two when the alphabet is large),
//     bare, with a final "\n" and wrapped in "\n";
//   - random strings of up to 14 tokens;
//   - adversarial long lines (token run then a terminator, alternations) at
//     n = 700 and 2,000, with sampled starts.
// Every start is queried for the short strings, in ascending or shuffled
// order on one subject (the complex-type table memoizes per subject).
import type { OnigLib } from "../../../tools/shared/oracle.ts";

export interface Cap { start: number; end: number; length: number }

export interface ExecutorLike { match(subject: unknown, start: number): { captureIndices: readonly Cap[] } | null }
export interface Factory {
  createExecutor(source: string, spec: unknown, slot: number): ExecutorLike;
  createSubject(input: string): unknown;
}
export interface FuzzResult {
  source: string;
  family: string;
  alphabet: number;
  exhaustiveDepth: number;
  inputs: number;
  calls: number;
  /** Calls whose start fell between the two halves of a surrogate pair. */
  midPairStarts: number;
  mismatches: number;
  first: string | null;
}

const SPACES = [" ", "\t", "\n", "\r", "\v", "\f", "   ", " \n ", "\n\n", "\t\n"];
const GENERIC = ["x", "_", "1", "é", "😀", ".", "(", ")", "{", "}", "[", "]", ",", ";", "=", "|", "&", ":", "-", "*", "`", "@"];

function decode(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) { if (text[i] === "\\") i += 1; out += text[i]; }
  return out;
}

function wordTokens(word: string): string[] {
  const out = [word, `${word}x`, `x${word}`, `${word} `, word.slice(0, -1)];
  return out.filter((t) => t.length > 0);
}

export function alphabetFor(spec: any): string[] {
  const tokens = new Set<string>([...SPACES, ...GENERIC]);
  const addUnits = (text: string) => { for (const u of decode(text)) tokens.add(u); };
  switch (spec.family) {
    case "luwu-run-lookahead-v1":
      for (const alt of spec.alternatives) {
        if (alt.kind === "lineStartUnless") { addUnits(alt.body); continue; }
        for (const arm of alt.arms) {
          if (arm.kind === "keyword") for (const t of wordTokens(arm.word)) tokens.add(t);
          else if (arm.kind === "set" || arm.kind === "here") addUnits(arm.body);
          else if (arm.kind === "notFollowedBy") { addUnits(arm.unit); addUnits(arm.next); tokens.add(decode(arm.unit) + decode(arm.next)); }
        }
      }
      break;
    case "luwu-complex-type-scope-end-v2":
      for (const k of spec.keywords) tokens.add(k);
      for (const t of ["elsex", "endx", "xor", "type", "typex", "export", "export type", "declare", "extern", "extern type",
        "declare extern type", "declare type", "externtype", "a.b", "a =", "a(", "a[", "a:", "a +=", "a ..=", "a ==", "a.",
        "~=", "==", "..", "...", "--", "->", "-`", "//", "/", "+", "%", "^", "privat", "trai", "expec", "declar"]) tokens.add(t);
      if (spec.exportAlone) for (const t of ["exportx", "export\n", "export(", "xexport"]) tokens.add(t);
      break;
    case "luwu-identifier-before-colon-v1":
      for (const t of ["ab", "a1", "1a", "::"]) tokens.add(t);
      break;
    case "luwu-optional-prefix-brace-v1":
      addUnits(spec.prefix); addUnits(spec.brace);
      tokens.add(decode(spec.prefix) + decode(spec.brace));
      break;
    case "luwu-delimited-link-v1":
      for (const k of ["open1", "close1", "open2", "close2"]) addUnits(spec[k]);
      tokens.add(decode(spec.close1) + decode(spec.open2));
      tokens.add("a");
      break;
    case "luwu-line-start-keyword-v1":
      for (const t of wordTokens(spec.keyword)) tokens.add(t);
      tokens.add(`${spec.keyword} x`);
      if (spec.paren) for (const t of [`${spec.keyword}(`, `${spec.keyword} (`, `${spec.keyword}\n(`]) tokens.add(t);
      break;
    case "luwu-line-start-declaration-v1": {
      // Kept under 46 tokens, so every string of three is tried.
      const keyword: string = spec.keyword;
      for (const t of [keyword, `${keyword} `, `${keyword}x`, `x${keyword}`, `${keyword} x`]) tokens.add(t);
      if (spec.tail.kind === "word") {
        const word: string = spec.tail.word;
        for (const t of [word, `${word}x`, word.slice(0, -1), `${keyword} ${word}`, `${keyword}\n${word}`]) tokens.add(t);
      } else {
        const except: string[] = spec.tail.except;
        for (const w of except) tokens.add(w);
        for (const t of [`${except[0]}x`, `${keyword} ${except[0]}`, "--", "x:"]) tokens.add(t);
      }
      break;
    }
    case "luwu-line-start-fence-v1": {
      const head = decode(spec.head);
      const fence = decode(spec.tail.fence);
      for (const t of [head, head.slice(0, -1), fence, fence.slice(0, -1), `${head}${fence}`, `${head} ${fence}`]) tokens.add(t);
      if (spec.tail.kind === "fence") {
        const info: string = spec.tail.info;
        for (const t of [info, info.slice(0, -1), `${info}x`, `${fence}${info}`, `${fence}${info.slice(0, -1)}`]) tokens.add(t);
      }
      break;
    }
    case "luwu-keyword-follower-v1":
      for (const arm of spec.arms) {
        for (const t of wordTokens(arm.keyword)) tokens.add(t);
        tokens.add(`\n${arm.keyword} `);
        if (arm.lead.kind === "notAfter") addUnits(arm.lead.body);
        for (const f of arm.followers) {
          if (f.kind === "word") { tokens.add(f.word); tokens.add(`${f.word}x`); }
          else if (f.kind === "signedDigit") for (const t of ["1", "-1", "-x"]) tokens.add(t);
          else if (f.kind === "nameThen") {
            for (const t of ["ab", "a1"]) tokens.add(t);
            for (const w of f.words) for (const t of [w, `${w}x`, `ab ${w}`, `ab\n${w}`, `x${w}`]) tokens.add(t);
          } else addUnits(f.body);
        }
      }
      break;
    case "luwu-item-name-v1":
      addUnits(spec.after);
      addUnits(spec.ends);
      for (const t of ["--", "ab", "a1", "1a", "x--", "x -", "x\n"]) tokens.add(t);
      break;
  }
  return [...tokens];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function longShapes(alphabet: readonly string[], rand: () => number): string[] {
  const out: string[] = [];
  const runs = [" ", "\n", " \n", "\t", "x", "a ", "_", "\n😀", "😀 "];
  for (const n of [700, 2000]) {
    for (const run of runs) {
      const body = run.repeat(Math.ceil(n / run.length)).slice(0, n);
      // Every token after the whitespace runs; a sample after the others.
      const share = run.trim() === "" ? Math.min(1, 40 / alphabet.length) : 0.2;
      const terms = alphabet.filter(() => rand() < share);
      for (const term of terms) { out.push(body + term); out.push(term + body); }
      out.push(body);
    }
    for (let k = 0; k < 12; k += 1) {
      const a = alphabet[Math.floor(rand() * alphabet.length)]!;
      const b = alphabet[Math.floor(rand() * alphabet.length)]!;
      out.push((a + b).repeat(Math.ceil(n / (a + b).length)));
    }
  }
  return out;
}

export interface FuzzOptions { seed?: number; random?: number; longStarts?: number }

export function fuzzVariant(lib: OnigLib, source: string, spec: any, slot: number, factory: Factory, options: FuzzOptions = {}): FuzzResult {
  const rand = mulberry32(options.seed ?? 0x5eed);
  const alphabet = alphabetFor(spec);
  const depth = alphabet.length <= 45 ? 3 : 2;
  const scanner = lib.createOnigScanner([source]);
  const executor = factory.createExecutor(source, spec, slot);
  let inputs = 0, calls = 0, midPairStarts = 0, mismatches = 0;
  let first: string | null = null;
  const check = (input: string, starts: readonly number[]) => {
    inputs += 1;
    const subject = factory.createSubject(input);
    const string = lib.createOnigString(input);
    for (const s of starts) {
      calls += 1;
      if (
        s > 0 && s < input.length &&
        (input.charCodeAt(s) & 0xfc00) === 0xdc00 && (input.charCodeAt(s - 1) & 0xfc00) === 0xd800
      ) midPairStarts += 1;
      const want = JSON.stringify(scanner.findNextMatchSync(string, s, 0)?.captureIndices.map((c: Cap) => ({ start: c.start, end: c.end, length: c.length })) ?? null);
      const got = JSON.stringify(executor.match(subject, s)?.captureIndices.map((c) => ({ start: c.start, end: c.end, length: c.length })) ?? null);
      if (want !== got) { mismatches += 1; first ??= `${JSON.stringify(input.length > 80 ? `${input.slice(0, 40)}...${input.slice(-30)}` : input)} @${s}: want ${want} got ${got}`; }
    }
    string.dispose();
  };
  const allStarts = (input: string) => {
    const starts = Array.from({ length: input.length + 1 }, (_, i) => i);
    if (rand() < 0.5) for (let i = starts.length - 1; i > 0; i -= 1) { const j = Math.floor(rand() * (i + 1)); [starts[i], starts[j]] = [starts[j]!, starts[i]!]; }
    return starts;
  };
  const forms = (body: string) => [body, `${body}\n`, `\n${body}\n`];
  // Exhaustive up to `depth` tokens.
  const rec = (prefix: string, left: number) => {
    for (const f of forms(prefix)) check(f, allStarts(f));
    if (left === 0) return;
    for (const t of alphabet) rec(prefix + t, left - 1);
  };
  rec("", depth);
  // Random.
  for (let k = 0; k < (options.random ?? 6000); k += 1) {
    let body = "";
    const n = 1 + Math.floor(rand() * 14);
    for (let i = 0; i < n; i += 1) body += alphabet[Math.floor(rand() * alphabet.length)];
    for (const f of forms(body)) check(f, allStarts(f));
  }
  // Long adversarial lines, sampled starts in ascending order (as a scanner asks).
  for (const body of longShapes(alphabet, rand)) {
    const line = `${body}\n`;
    const n = line.length;
    const set = new Set<number>([0, 1, 2, n >> 1, n - 3, n - 2, n - 1, n]);
    for (let k = 0; k < (options.longStarts ?? 12); k += 1) set.add(Math.floor(rand() * (n + 1)));
    check(line, [...set].filter((s) => s >= 0 && s <= n).sort((a, b) => a - b));
  }
  scanner.dispose();
  return { source, family: spec.family, alphabet: alphabet.length, exhaustiveDepth: depth, inputs, calls, midPairStarts, mismatches, first };
}
