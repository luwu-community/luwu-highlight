// Chooses how lookbehind patterns run, once per realm.
//
// "guarded": lookbehinds become hand-coded guards (guards.ts), so no finder
// holds a lookbehind. Needed on JavaScriptCore releases that interpret every
// lookbehind RegExp (all shipping Safari and iOS browsers as of 2026-09).
// "native": patterns run as written. V8 and SpiderMonkey compile lookbehinds
// natively, and the guard bookkeeping only costs them time.
//
// Both modes are exact, so a wrong choice costs speed, never correctness.
//
// The check is behavioural, not a timing: it identifies JavaScriptCore's
// regular expression engine (YARR) by its syntax-error wording for an
// unclosed group, "missing )". V8 says "Unterminated group" and SpiderMonkey
// "unterminated parenthetical" (observed in Bun 1.4, WebKit 26.5, Node 24,
// Chromium 151, Firefox 156). It costs a few microseconds and never flips.
// JavaScriptCore builds that do compile lookbehinds (Bun's fork, upstream
// after 319067@main) also get "guarded", which measured neutral there, and
// with the RegExp JIT off entirely (Lockdown-Mode-like) guarded is faster.
// Lane C's timing probe was measured as the alternative and rejected: pages
// that are not cross-origin isolated get 0.1-1 ms timers, so it mostly
// measured zero, and an adaptive version cost up to 31 ms and still chose
// wrongly in WebKit 28 times in 100 (report E).

export type GuardMode = "guarded" | "native";

// Test builds may replace this line to force one mode; production keeps null.
const FORCED_GUARD_MODE: GuardMode | null = null;

let detected: GuardMode | undefined;

function detect(): GuardMode {
  try {
    new RegExp("(");
  } catch (error) {
    if (error instanceof SyntaxError && error.message.includes("missing )")) return "guarded";
  }
  return "native";
}

export function guardModeForEngine(): GuardMode {
  if (FORCED_GUARD_MODE !== null) return FORCED_GUARD_MODE;
  detected ??= detect();
  return detected;
}
