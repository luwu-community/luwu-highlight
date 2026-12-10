import type { LexicalCapture, LexicalMatch, LexicalProvider } from "@luwu/lexical-contract";
import { LexicalStartupFailure } from "./failure";

interface CanaryMatch {
  readonly index: number;
  readonly captureIndices: readonly [Readonly<LexicalCapture>, Readonly<LexicalCapture>];
}

/** Trusted repository-owned probe data, not an arbitrary user regex configuration. */
export interface LexicalCanaryAuthority {
  readonly sources: readonly [string, string, string];
  readonly input: string;
  readonly starts: readonly [number, number];
  readonly expected: readonly [CanaryMatch, CanaryMatch];
  readonly noMatchInput: string;
}

/** Source-owned result. Cleanup failure outranks a semantic mismatch. */
export type LexicalCanaryOutcome = "passed" | "mismatch" | "cleanup-failed";

function requireProbe(condition: boolean): asserts condition {
  if (!condition) throw new Error("S4_CANARY_MISMATCH");
}

// Fixed cardinalities and caps: three <=512-unit patterns, two <=64-unit subjects,
// two expected matches with two captures each. No corpus, grammar, or history.
function snapshot(authority: LexicalCanaryAuthority): LexicalCanaryAuthority {
  const { sources, input, starts, expected, noMatchInput } = authority;
  requireProbe(Array.isArray(sources) && sources.length === 3);
  requireProbe(Array.isArray(starts) && starts.length === 2);
  requireProbe(Array.isArray(expected) && expected.length === 2);
  requireProbe(typeof input === "string" && input.length > 0 && input.length <= 64);
  requireProbe(typeof noMatchInput === "string" && noMatchInput.length <= 64);
  const copiedSources = sources.map(source => {
    requireProbe(typeof source === "string" && source.length > 0 && source.length <= 512);
    return source;
  }) as [string, string, string];
  const copiedStarts = starts.map(start => {
    requireProbe(Number.isInteger(start) && start > 0 && start <= input.length);
    return start;
  }) as [number, number];
  const copyMatch = (match: CanaryMatch): CanaryMatch => {
    const { index, captureIndices } = match;
    requireProbe(Number.isInteger(index) && index >= 0 && index < 3);
    requireProbe(Array.isArray(captureIndices) && captureIndices.length === 2);
    const captures = captureIndices.map(capture => {
      const { start, end, length } = capture;
      requireProbe(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end >= start && end <= input.length && length === end - start);
      return { start, end, length };
    }) as [LexicalCapture, LexicalCapture];
    return { index, captureIndices: captures };
  };
  const copiedExpected: [CanaryMatch, CanaryMatch] = [copyMatch(expected[0]), copyMatch(expected[1])];
  return { sources: copiedSources, input, starts: copiedStarts, expected: copiedExpected, noMatchInput };
}

function requireMatch(actual: LexicalMatch | null, expected: CanaryMatch): void {
  requireProbe(actual !== null && actual.index === expected.index && actual.captureIndices.length === 2);
  for (let index = 0; index < 2; index++) {
    const found = actual.captureIndices[index]!;
    const wanted = expected.captureIndices[index]!;
    requireProbe(found.start === wanted.start && found.end === wanted.end && found.length === wanted.length);
  }
}

/** One attempt, never throws: returns 1 when cleanup failed. */
function release(resource: { dispose(): void }): number {
  try { resource.dispose(); return 0; } catch { return 1; }
}

/** Package-internal. Never throws, and never inspects a thrown value: the outcome
 * comes only from which phase failed. Acquired temporaries are released once, in
 * reverse order, and a failed release cannot skip the others. */
export function probeLexicalProvider(provider: LexicalProvider, authority: LexicalCanaryAuthority): LexicalCanaryOutcome {
  let passed = false;
  let cleanupFailures = 0;
  try {
    const probe = snapshot(authority);
    const scanner = provider.createOnigScanner(probe.sources);
    try {
      const input = provider.createOnigString(probe.input);
      try {
        const noMatch = provider.createOnigString(probe.noMatchInput);
        try {
          for (let index = 0; index < 2; index++) {
            requireMatch(scanner.findNextMatchSync(input, probe.starts[index]!, 0), probe.expected[index]!);
          }
          requireProbe(scanner.findNextMatchSync(noMatch, 0, 0) === null);
          let rejected = false;
          try { scanner.findNextMatchSync(input, 0, 1); } catch { rejected = true; }
          requireProbe(rejected);
          passed = true;
        } finally { cleanupFailures += release(noMatch); }
      } finally { cleanupFailures += release(input); }
    } finally { cleanupFailures += release(scanner); }
  } catch { /* Probe, allocation, or authority failure; never attach raw causes. */ }
  return cleanupFailures !== 0 ? "cleanup-failed" : passed ? "passed" : "mismatch";
}

/** Standalone form; RegistryEpoch is the only product caller of the probe. */
export function runLexicalProviderCanary(provider: LexicalProvider, authority: LexicalCanaryAuthority): void {
  const outcome = probeLexicalProvider(provider, authority);
  if (outcome !== "passed") {
    throw new LexicalStartupFailure(outcome === "mismatch" ? "S4_CANARY_MISMATCH" : "S4_REGISTRY_CLEANUP");
  }
}
