// Detects JavaScriptCore's regular expression engine (YARR) once per realm.
//
// It picks two per-engine strategies, both exact, so a wrong answer costs
// speed, never correctness:
//
// - Lookbehind strategy. "guarded": lookbehinds become hand-coded guards
//   (guards.ts), so no finder holds a lookbehind. Needed on JavaScriptCore
//   releases that interpret every lookbehind RegExp (all shipping Safari and
//   iOS browsers as of 2026-09). "native": patterns run as written. V8 and
//   SpiderMonkey compile lookbehinds natively, and the guard bookkeeping only
//   costs them time.
// - The 8-bit line copy (string.ts). YARR scans 16-bit strings 1.6-1.9x
//   slower (RB review 3), and a line sliced from 16-bit text stays 16-bit.
//
// The check is behavioural, not a timing: it identifies YARR by its
// syntax-error wording for an unclosed group, "missing )". V8 says
// "Unterminated group" and SpiderMonkey "unterminated parenthetical"
// (observed in Bun 1.4, WebKit 26.5, Node 24, Chromium 151, Firefox 156). It
// costs a few microseconds and never flips. JavaScriptCore builds that do
// compile lookbehinds (Bun's fork, upstream after 319067@main) also get
// "guarded", which measured neutral there, and with the RegExp JIT off
// entirely (Lockdown-Mode-like) guarded is faster. Lane C's timing probe was
// measured as the alternative and rejected (report E).

import { EIGHT_BIT_COPY } from "./features";

export type GuardMode = "guarded" | "native";

// Test builds may replace these lines to force a choice; production keeps null.
const FORCED_GUARD_MODE: GuardMode | null = null;
const FORCED_EIGHT_BIT_LINES: boolean | null = null;

let yarr: boolean | undefined;

function detectYarr(): boolean {
  try {
    new RegExp("(");
  } catch (error) {
    if (error instanceof SyntaxError && error.message.includes("missing )")) return true;
  }
  return false;
}

export function guardModeForEngine(): GuardMode {
  if (FORCED_GUARD_MODE !== null) return FORCED_GUARD_MODE;
  yarr ??= detectYarr();
  return yarr ? "guarded" : "native";
}

export function wantsEightBitLines(): boolean {
  if (!EIGHT_BIT_COPY) return false;
  if (FORCED_EIGHT_BIT_LINES !== null) return FORCED_EIGHT_BIT_LINES;
  yarr ??= detectYarr();
  return yarr;
}
