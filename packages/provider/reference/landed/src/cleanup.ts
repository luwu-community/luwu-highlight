const MAX_CLEANUP_FAILURES = 65_535;

export function addCleanupFailure(count: number): number {
  return count >= MAX_CLEANUP_FAILURES ? MAX_CLEANUP_FAILURES : count + 1;
}

export function cleanupError(code: string, count: number): Error {
  return new Error(`${code}:${Math.min(count, MAX_CLEANUP_FAILURES)}`);
}
