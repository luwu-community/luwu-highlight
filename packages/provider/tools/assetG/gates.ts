// Build-time checks that decide, per key, whether the provider may run it:
// a differential of every runtime executor against Oniguruma, and the
// soundness of the source analyses behind dispatch, startsWith literals and
// the skipped capture re-run. A key that fails either is marked for the
// Oniguruma fallback by the caller, never dropped.
import { createHash } from "node:crypto";

import type { RuntimePlan } from "../../src/artifact.ts";
import { combinableInfoForTesting, literalOf } from "../../src/combined.ts";
import { createDynamicEndExecutor } from "../../src/dynamicEnd.ts";
import { firstUnits, NONASCII, NULLABLE, UNIT_BITS, wholeGroup } from "../../src/firstChar.ts";
import { createNativeExecutor, type ScannerExecutor } from "../../src/nativeExecutor.ts";
import { createMatchSubject } from "../../src/subject.ts";
import { boundedExecutor } from "./bounded.ts";
import type { OnigLib } from "./textmate.ts";

/** A key the gates exercise: a plan, or a per-line source family with sample resolutions. */
export interface GateTarget {
  readonly keyIndex: number;
  readonly plan: RuntimePlan | null;
  /** Resolved sources a back-referencing end can take (dynamic keys only). */
  readonly resolved: readonly string[];
}

export interface Subjects {
  /** Every subject; the analyses must hold on any string. */
  readonly all: readonly string[];
  /** Subjects vscode-textmate can pass: no lone surrogate, LF only at the end. */
  readonly scannable: readonly string[];
}

const BASE_TOKENS = [
  " ", "\t", "\n", "=", "(", ")", "{", "}", "[", "]", ":", "::", ".", "..", "...", ",", ";", "-", "--", "->",
  "+", "*", "/", "//", "%", "^", "#", "~=", "==", "<", ">", "\"", "'", "`", "[[", "]]", "[=[", "]=]", "\\",
  "0x1F", "1e5", "0", "7", "A", "_", "x", "@", "?", "|", "&", "!", "$", "é", "ÿ", "Ā", "K",
  "ſ", "\u{1f600}", "\ud800", "\udc00",
];

/** Words the grammar's own patterns spell, so random subjects reach its keywords. */
function grammarWords(keys: readonly string[]): string[] {
  const words = new Set<string>();
  for (const key of keys) {
    for (const match of key.replace(/\\./g, " ").matchAll(/[A-Za-z_][A-Za-z0-9_]+/g)) words.add(match[0]);
  }
  return [...words].sort();
}

const hasLoneSurrogate = (text: string): boolean => /\p{Surrogate}/u.test(text.replace(/[\ud800-\udbff][\udc00-\udfff]/g, ""));

export function makeSubjects(keys: readonly string[], lines: readonly string[], seed: number, random: number): Subjects {
  const tokens = [...BASE_TOKENS, ...grammarWords(keys)];
  let state = seed | 0;
  const rand = () => ((state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0) >>> 0) / 2 ** 32;
  const all = [...new Set(lines.filter((line) => line.length > 0).map((line) => `${line}\n`))];
  for (let count = 0; count < random; count += 1) {
    let text = "";
    const n = 1 + Math.floor(rand() * 12);
    for (let k = 0; k < n; k += 1) text += tokens[Math.floor(rand() * tokens.length)];
    all.push(rand() < 0.5 ? `${text}\n` : text);
  }
  const scannable = all.filter((text) => !hasLoneSurrogate(text) && !text.slice(0, -1).includes("\n"));
  return { all, scannable };
}

export interface GateFailure { readonly keyIndex: number; readonly reason: string }

const sameCaptures = (a: readonly { start: number; end: number }[], b: readonly { start: number; end: number }[]): boolean =>
  a.length === b.length && a.every((capture, index) => capture.start === b[index]!.start && capture.end === b[index]!.end);

/** Every runtime executor of each target against Oniguruma, at every start position of every scannable subject. */
export function differential(targets: readonly GateTarget[], subjects: readonly string[], lib: OnigLib): {
  readonly failures: readonly GateFailure[];
  readonly tests: number;
  readonly matches: number;
} {
  const failures: GateFailure[] = [];
  let tests = 0;
  let matches = 0;
  const strings = subjects.map((text) => ({ text, onig: lib.createOnigString(text) }));
  try {
    for (const target of targets) {
      const cases: { source: string; executors: ScannerExecutor[] }[] = [];
      if (target.plan !== null) {
        cases.push({
          source: target.plan.scannerSource,
          executors: target.plan.variant < 0
            ? [createNativeExecutor(target.plan, false), createNativeExecutor(target.plan, true)]
            : [boundedExecutor(target.plan)],
        });
      }
      for (const source of target.resolved) {
        const executor = createDynamicEndExecutor(source);
        if (executor === null) { failures.push({ keyIndex: target.keyIndex, reason: `no executor for ${source}` }); continue; }
        cases.push({ source, executors: [executor] });
      }
      let failure: string | null = null;
      for (const { source, executors } of cases) {
        const scanner = lib.createOnigScanner([source]);
        try {
          for (const { text, onig } of strings) {
            const subject = createMatchSubject(text);
            for (let position = 0; position <= text.length && failure === null; position += 1) {
              const want = scanner.findNextMatchSync(onig, position, 0);
              tests += 1;
              if (want !== null) matches += 1;
              for (const executor of executors) {
                let got: ReturnType<ScannerExecutor["match"]>;
                try {
                  got = executor.match(subject, position);
                } catch (error) {
                  failure = `${source} throws ${String(error)} at ${position} of ${JSON.stringify(text)}`;
                  break;
                }
                if (want === null ? got !== null : got === null || !sameCaptures(got.captureIndices, want.captureIndices)) {
                  failure = `${source} differs from Oniguruma at ${position} of ${JSON.stringify(text)}`;
                  break;
                }
              }
            }
            if (failure !== null) break;
          }
        } finally {
          scanner.dispose();
          for (const executor of executors) executor.dispose();
        }
        if (failure !== null) break;
      }
      if (failure !== null) failures.push({ keyIndex: target.keyIndex, reason: `differential: ${failure}` });
    }
  } finally {
    for (const { onig } of strings) onig.dispose();
  }
  return { failures, tests, matches };
}

interface Alternative {
  readonly keyIndex: number;
  readonly mode: "native" | "guarded" | "dynamic";
  readonly source: string;
  readonly groups: number;
  readonly expression: RegExp;
}

export interface FactsResult {
  readonly failures: readonly GateFailure[];
  readonly alternatives: number;
  readonly byMode: Readonly<Record<string, number>>;
  readonly wholeAccepted: number;
  readonly literals: number;
  readonly tests: number;
  readonly matches: number;
  /** SHA-256 of every alternative's facts in order: first units, whole-group, literal. */
  readonly digest: string;
}

/**
 * The analyses the provider runs on each alternative it builds (native and
 * guarded modes, built exactly as the runtime builds them): the first-unit
 * set, the whole-group proof and the startsWith literal, each checked with a
 * sticky RegExp at every position of every subject.
 */
export function analysisFacts(targets: readonly GateTarget[], subjects: readonly string[]): FactsResult {
  const alternatives: Alternative[] = [];
  const seen = new Set<string>();
  const add = (executor: ScannerExecutor, keyIndex: number, mode: Alternative["mode"]): void => {
    for (const alt of combinableInfoForTesting(executor)?.alternatives ?? []) {
      const id = `${alt.source}\u0000${alt.expression.source}`;
      if (seen.has(id)) continue;
      seen.add(id);
      alternatives.push({ keyIndex, mode, source: alt.source, groups: alt.groups, expression: alt.expression });
    }
    executor.dispose();
  };
  for (const target of targets) {
    if (target.plan !== null && target.plan.variant < 0) {
      add(createNativeExecutor(target.plan, false), target.keyIndex, "native");
      add(createNativeExecutor(target.plan, true), target.keyIndex, "guarded");
    }
    for (const source of target.resolved) {
      const executor = createDynamicEndExecutor(source);
      if (executor !== null) add(executor, target.keyIndex, "dynamic");
    }
  }

  const failures = new Map<number, string>();
  const facts: unknown[] = [];
  let tests = 0;
  let matches = 0;
  let wholeAccepted = 0;
  let literals = 0;
  for (const alt of alternatives) {
    const units = firstUnits(alt.source);
    const literal = literalOf(alt.source);
    const whole = alt.groups === 1 && wholeGroup(alt.expression.source);
    if (whole) wholeAccepted += 1;
    if (literal !== null) literals += 1;
    let bits = "";
    for (let index = 0; index < UNIT_BITS; index += 1) bits += units[index] === 1 ? "1" : "0";
    facts.push([alt.keyIndex, alt.mode, alt.source, bits, whole, literal]);
    const sticky = new RegExp(alt.expression.source, "dyv");
    const bare = new RegExp(alt.source, "yv");
    let violation: string | null = null;
    for (const subject of subjects) {
      for (let position = 0; position <= subject.length && violation === null; position += 1) {
        tests += 1;
        bare.lastIndex = position;
        const hit = bare.test(subject);
        const end = bare.lastIndex;
        if (literal !== null && (hit !== subject.startsWith(literal, position) || (hit && end !== position + literal.length))) {
          violation = `literal ${JSON.stringify(literal)} at ${position}`;
        }
        if (!hit) continue;
        matches += 1;
        const unit = position >= subject.length ? NULLABLE : Math.min(subject.charCodeAt(position), NONASCII);
        if (units[unit] !== 1 && units[NULLABLE] !== 1) violation = `first unit at ${position} of ${JSON.stringify(subject)}`;
        if (whole) {
          sticky.lastIndex = position;
          const indices = sticky.exec(subject)?.indices;
          const g0 = indices?.[0];
          const g1 = indices?.[1];
          if (g0 === undefined || g1 === undefined || g0[0] !== g1[0] || g0[1] !== g1[1]) violation = `whole group at ${position}`;
        }
      }
      if (violation !== null) break;
    }
    if (violation !== null && !failures.has(alt.keyIndex)) {
      failures.set(alt.keyIndex, `analysis (${alt.mode} ${JSON.stringify(alt.source)}): ${violation}`);
    }
  }
  const byMode: Record<string, number> = { native: 0, guarded: 0, dynamic: 0 };
  for (const alt of alternatives) byMode[alt.mode] = (byMode[alt.mode] ?? 0) + 1;
  return {
    failures: [...failures].map(([keyIndex, reason]) => ({ keyIndex, reason })),
    alternatives: alternatives.length,
    byMode,
    wholeAccepted,
    literals,
    tests,
    matches,
    digest: createHash("sha256").update(JSON.stringify(facts)).digest("hex"),
  };
}
