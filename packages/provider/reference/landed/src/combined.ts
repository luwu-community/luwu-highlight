import type { LexicalCapture } from "@luwu/lexical-contract";

import { captureIndices } from "./capture";
import { GUARD_NONE, guardHolds, nextCodePoint } from "./guards";
import type { ScannerExecutor } from "./nativeExecutor";
import type { MatchSubject } from "./subject";

// One alternation per scanner replaces "run every native pattern, keep the
// leftmost". A JS alternation searched from lastIndex tries each start
// position in order and, at each position, each alternative in order, so its
// first match has the smallest start and, among those, the lowest alternative
// index: the same rule as a (?WDS) Oniguruma scanner. The winning
// alternative's own RegExp, run from the winning start, reproduces the exact
// captures, because a pattern's match at a fixed position does not depend on
// where the search began (the sealed plan has no \G, and JS lookbehind sees the
// whole subject exactly as Oniguruma's does).
//
// Guarded mode (guards.ts) adds alternatives whose leading lookbehind was
// replaced by a hand-coded guard. The finder then matches the remainder where
// the guard may fail; findInGroup checks the guard at the found start and, if
// it fails, resolves that position among the later alternatives (the earlier
// ones already failed there, and a remainder fails wherever its original
// does), else resumes the search at the next code point.

/**
 * Patterns longer than this go to a second, "heavy" alternation instead of
 * the main one. V8 compiles a combined RegExp in time roughly equal to the sum
 * of its alternatives, and each distinct scanner list is a distinct RegExp, so
 * an expensive alternative shared by several scanners would be compiled once
 * per scanner. The long keyword lists (the sealed plan's 1,447-character
 * library-function list alone costs about 7 ms of V8 compile time) sit in the
 * same relative order in every large scanner, so their heavy alternation has
 * one source and the engine's RegExp cache compiles it once per provider.
 */
export const HEAVY_PATTERN_LENGTH = 140;

/**
 * When to build a scanner's alternations. V8 compiles a large alternation in
 * a few milliseconds (JSC in well under one), the price of several hundred
 * searches, so a main alternation longer than EAGER_COMBINE_SOURCE_LENGTH is
 * built only after the scanner has served COMBINE_AFTER_CALLS searches, or at
 * once when the provider has already compiled the same source (the engines
 * cache compiled RegExps by source and flags). Until then the scanner runs
 * its executors one by one with the per-subject memo.
 */
export const EAGER_COMBINE_SOURCE_LENGTH = 1024;
export const COMBINE_AFTER_CALLS = 512;
/** Bound on the provider's record of compiled main sources. */
const MAX_COMPILED_SOURCES = 64;

/** One alternative an executor contributes to a scanner-wide alternation. */
export interface FinderAlternative {
  /** Capture-free source. */
  readonly source: string;
  /** Capture groups of the RegExp in `expression`. */
  readonly groups: number;
  /** Guard kind (guards.ts) checked at the match start; GUARD_NONE for none. */
  readonly guard: number;
  /**
   * A "dgv" RegExp whose match at the alternative's start reproduces the
   * executor's captures: the executor's own RegExp, or its guard-free
   * remainder when guarded.
   */
  readonly expression: RegExp;
}

/** A native executor that can join a scanner-wide alternation. */
export interface CombinableInfo {
  /** JS pattern source, compiled by the executor with flags "dgv". */
  readonly pattern: string;
  /**
   * The executor's alternatives in order (one, or its top-level parts when
   * guarded), or null when it cannot join.
   */
  readonly alternatives: readonly FinderAlternative[] | null;
}

const combinable = new WeakMap<ScannerExecutor, CombinableInfo>();

export function markCombinable(executor: ScannerExecutor, info: CombinableInfo): void {
  const alternatives = info.alternatives === null
    ? null
    : Object.freeze(info.alternatives.map((alternative) => Object.freeze({ ...alternative })));
  combinable.set(executor, Object.freeze({ pattern: info.pattern, alternatives }));
}

// Rewrites are per sealed plan object, so the cache is bounded by the plan
// count and dies with the verified artifact.
const strippedByPlan = new WeakMap<object, StrippedPattern | null>();

export function strippedForPlan(plan: object, pattern: string): StrippedPattern | null {
  let stripped = strippedByPlan.get(plan);
  if (stripped === undefined) {
    stripped = stripCaptureGroups(pattern);
    strippedByPlan.set(plan, stripped);
  }
  return stripped;
}

// Executors whose result is a pure leftmost search of (subject, start): native
// patterns, the dynamic long-bracket close, and the deterministic-bounded
// families. Their last result per subject can be reused (see scanner.ts).
// Test-hook executors are never marked.
const memoizable = new WeakSet<ScannerExecutor>();

export function markMemoizable(executor: ScannerExecutor): void {
  memoizable.add(executor);
}

export interface StrippedPattern {
  readonly source: string;
  readonly groups: number;
}

/**
 * Rewrites every capturing group as non-capturing and counts them. Returns
 * null for syntax that would change meaning without the groups
 * (backreferences, named groups) or that this scanner does not understand.
 */
export function stripCaptureGroups(pattern: string): StrippedPattern | null {
  let out = "";
  let last = 0;
  let groups = 0;
  let classDepth = 0;
  // Indexing, not charCodeAt: the capture-classification tests count every
  // String.prototype.charCodeAt call as a subject read.
  for (let index = 0; index < pattern.length; index += 1) {
    const unit = pattern[index];
    if (unit === "\\") {
      const next = pattern[index + 1];
      if (next === undefined) return null;
      // Backreferences (\1-\9, \k<name>) would need renumbering.
      if (classDepth === 0 && ((next >= "1" && next <= "9") || next === "k")) return null;
      index += 1;
      continue;
    }
    if (classDepth > 0) {
      if (unit === "[") classDepth += 1; // v-mode nested class
      else if (unit === "]") classDepth -= 1;
      continue;
    }
    if (unit === "[") {
      classDepth = 1;
      continue;
    }
    if (unit !== "(") continue;
    if (pattern[index + 1] === "?") {
      // (?<name> captures; (?<= and (?<! do not.
      if (pattern[index + 2] === "<") {
        const kind = pattern[index + 3];
        if (kind !== "=" && kind !== "!") return null;
      }
      continue;
    }
    out += `${pattern.slice(last, index + 1)}?:`;
    last = index + 1;
    groups += 1;
  }
  if (classDepth !== 0) return null;
  const source = out + pattern.slice(last);
  // In v-mode an unescaped "(" is a group opener everywhere (class syntax
  // requires escaping it), so the rewrite is exact for any pattern the
  // executor compiled. Construction parses without compiling, which keeps
  // this check cheap; group counts are rechecked on every match instead of
  // by compiling here (findInGroup).
  try {
    new RegExp(source, "v");
  } catch {
    return null;
  }
  return { source, groups };
}

/** One alternation over some of a scanner's native executors. */
export interface FinderGroup {
  /** `(?:p0)()|(?:p1)()|...` with flags "gv", or the single executor's own RegExp. */
  readonly finder: RegExp;
  readonly single: boolean;
  /** Alternative -> scanner executor index (ascending). */
  readonly altSlot: Int32Array;
  /** Alternative -> capture-group count in its own pattern. */
  readonly altGroups: Int32Array;
  /** Alternative -> the "dgv" RegExp that reproduces its captures at its start. */
  readonly altExpression: readonly RegExp[];
  /** Alternative -> guard kind (GUARD_NONE: none); all zero in native mode. */
  readonly altGuard: Uint8Array;
  /** What guard resolution needs; null when no alternative has a guard. */
  readonly guards: GroupGuards | null;
}

/** Resolution of a guard failure at one position (see findInGroup). */
interface Resolver {
  /** `(?:a)()|(?:b)()|...` over the eligible later alternatives, flags "yv". */
  readonly finder: RegExp;
  /** Resolver alternative -> group alternative. */
  readonly altMap: Int32Array;
}

interface GroupGuards {
  /** Alternative -> capture-free source. */
  readonly altSource: readonly string[];
  /** Alternative -> bit (kind - 1) set for each guard kind among later alternatives. */
  readonly laterKinds: Uint8Array;
  /**
   * (alternative << 8 | guard signature) -> resolver, or null when no later
   * alternative is eligible. Bounded by alternatives x 2^kinds and released
   * with the plan; in practice a handful of entries.
   */
  readonly resolvers: Map<number, Resolver | null>;
}

/** Per-scanner execution plan, built lazily on the first search. */
export interface CombinedPlan {
  /** False while the scanner runs every executor separately. */
  readonly combined: boolean;
  readonly main: FinderGroup | null;
  /** Long patterns; searched with a per-subject memo. */
  readonly heavy: FinderGroup | null;
  /** Executors run one by one (bounded, test hooks), ascending scanner index. */
  readonly separate: Int32Array;
  /** Separate executor -> 1 when its last result may be reused. */
  readonly separateMemoizable: Uint8Array;
}

interface Member {
  readonly slot: number;
  readonly alternative: FinderAlternative;
}

function groupSource(members: readonly Member[]): string {
  return members.map((m) => `(?:${m.alternative.source})()`).join("|");
}

function buildGroup(members: readonly Member[], source: string): FinderGroup | null {
  const count = members.length;
  if (count === 0) return null;
  const altGuard = Uint8Array.from(members, (m) => m.alternative.guard);
  const guarded = altGuard.some((kind) => kind !== GUARD_NONE);
  // The single fast path runs the executor's own RegExp as the finder; a
  // guarded alternative needs the marker form and the guard loop.
  const single = count === 1 && !guarded;
  let guards: GroupGuards | null = null;
  if (guarded) {
    const laterKinds = new Uint8Array(count);
    let kinds = 0;
    for (let alt = count - 1; alt >= 0; alt -= 1) {
      laterKinds[alt] = kinds;
      const kind = altGuard[alt]!;
      if (kind !== GUARD_NONE) kinds |= 1 << (kind - 1);
    }
    guards = Object.freeze({
      altSource: Object.freeze(members.map((m) => m.alternative.source)),
      laterKinds,
      resolvers: new Map<number, Resolver | null>(),
    });
  }
  return Object.freeze({
    finder: single ? members[0]!.alternative.expression : new RegExp(source === "" ? groupSource(members) : source, "gv"),
    single,
    altSlot: Int32Array.from(members, (m) => m.slot),
    altGroups: Int32Array.from(members, (m) => m.alternative.groups),
    altExpression: Object.freeze(members.map((m) => m.alternative.expression)),
    altGuard,
    guards,
  });
}

function memoizableFlags(executors: readonly ScannerExecutor[], separate: readonly number[]): Uint8Array {
  return Uint8Array.from(separate, (slot) => memoizable.has(executors[slot]!) ? 1 : 0);
}

/**
 * Builds the scanner's alternations, or (when `force` is false and the main
 * alternation is large and not yet compiled by this provider) a plan that
 * runs every executor separately.
 */
export function buildCombinedPlan(
  executors: readonly ScannerExecutor[],
  force: boolean,
  compiledSources: Set<string> | null,
): CombinedPlan {
  const main: Member[] = [];
  const heavy: Member[] = [];
  const separate: number[] = [];
  for (let slot = 0; slot < executors.length; slot += 1) {
    const executor = executors[slot]!;
    const info = combinable.get(executor);
    const alternatives = info?.alternatives ?? null;
    if (info === undefined || alternatives === null || !memoizable.has(executor)) {
      separate.push(slot);
      continue;
    }
    // An executor's alternatives stay together and in order in one group.
    const group = info.pattern.length > HEAVY_PATTERN_LENGTH ? heavy : main;
    for (const alternative of alternatives) group.push({ slot, alternative });
  }
  const mainSource = main.length > 1 ? groupSource(main) : "";
  const large = mainSource.length > EAGER_COMBINE_SOURCE_LENGTH;
  if (large && !force && compiledSources?.has(mainSource) !== true) {
    const all = Array.from(executors, (_, slot) => slot);
    return Object.freeze({
      combined: false,
      main: null,
      heavy: null,
      separate: Int32Array.from(all),
      separateMemoizable: memoizableFlags(executors, all),
    });
  }
  if (large && compiledSources !== null && compiledSources.size < MAX_COMPILED_SOURCES) {
    compiledSources.add(mainSource);
  }
  return Object.freeze({
    combined: true,
    main: buildGroup(main, mainSource),
    heavy: buildGroup(heavy, heavy.length > 1 ? groupSource(heavy) : ""),
    separate: Int32Array.from(separate),
    separateMemoizable: memoizableFlags(executors, separate),
  });
}

/**
 * Pinned Oniguruma maps both UTF-16 units of a valid pair to its start.
 * Engines differ when native lastIndex points at the trailing unit, so bound
 * the engine-call index; returned offsets stay as the engine reports them.
 */
export function nativeStartFor(input: string, startPosition: number): number {
  if (startPosition > 0 && startPosition < input.length) {
    const trailing = input.charCodeAt(startPosition);
    if (trailing >= 0xdc00 && trailing <= 0xdfff) {
      const leading = input.charCodeAt(startPosition - 1);
      if (leading >= 0xd800 && leading <= 0xdbff) return startPosition - 1;
    }
  }
  return startPosition;
}

export interface GroupWinner {
  readonly slot: number;
  readonly start: number;
  readonly captureIndices: LexicalCapture[];
}

/**
 * The sticky finder that decides `position` after alternative `alt` matched
 * there but its guard failed: the earlier alternatives already failed there
 * (a remainder matches wherever its original does), so the winner is the
 * first later alternative whose guard holds at `position` and whose
 * remainder matches there. Null when no later alternative is eligible.
 */
function resolveAt(guards: GroupGuards, altGuard: Uint8Array, alt: number, input: string, position: number): Resolver | null {
  let signature = 0;
  const later = guards.laterKinds[alt]!;
  for (let kind = 1; later >> (kind - 1) !== 0; kind += 1) {
    if (((later >> (kind - 1)) & 1) === 1 && guardHolds(kind, input, position)) signature |= 1 << (kind - 1);
  }
  const key = (alt << 8) | signature;
  let resolver = guards.resolvers.get(key);
  if (resolver === undefined) {
    const eligible: number[] = [];
    for (let next = alt + 1; next < altGuard.length; next += 1) {
      const kind = altGuard[next]!;
      if (kind === GUARD_NONE || ((signature >> (kind - 1)) & 1) === 1) eligible.push(next);
    }
    resolver = eligible.length === 0
      ? null
      : Object.freeze({
        finder: new RegExp(eligible.map((next) => `(?:${guards.altSource[next]!})()`).join("|"), "yv"),
        altMap: Int32Array.from(eligible),
      });
    guards.resolvers.set(key, resolver);
  }
  return resolver;
}

/** Leftmost, then lowest-index, match of the group from startPosition, or null. */
export function findInGroup(
  group: FinderGroup,
  subject: MatchSubject,
  input: string,
  startPosition: number,
): GroupWinner | null {
  const finder = group.finder;
  let from = nativeStartFor(input, startPosition);
  let match: RegExpExecArray | null;
  let start: number;
  let alt: number;
  let end: number;
  for (;;) {
    finder.lastIndex = from;
    match = finder.exec(input);
    if (match === null) return null;
    start = match.index;
    if (group.single) {
      if (match.indices?.[0] === undefined) throw new Error("S3_REGEXP_INDICES");
      return { slot: group.altSlot[0]!, start, captureIndices: captureIndices(subject, match.indices) };
    }
    // The finder's only groups are the markers; exactly one is defined.
    const count = group.altSlot.length;
    if (match.length !== count + 1) throw new Error("S3_COMBINED_SHAPE");
    alt = 0;
    while (alt < count && match[alt + 1] === undefined) alt += 1;
    if (alt === count) throw new Error("S3_COMBINED_SHAPE");
    end = finder.lastIndex;
    const kind = group.altGuard[alt]!;
    if (kind === GUARD_NONE || guardHolds(kind, input, start)) break;
    const resolver = resolveAt(group.guards!, group.altGuard, alt, input, start);
    if (resolver !== null) {
      const resolverFinder = resolver.finder;
      resolverFinder.lastIndex = start;
      const resolved = resolverFinder.exec(input);
      if (resolved !== null) {
        const eligible = resolver.altMap.length;
        if (resolved.length !== eligible + 1) throw new Error("S3_COMBINED_SHAPE");
        let k = 0;
        while (k < eligible && resolved[k + 1] === undefined) k += 1;
        if (k === eligible) throw new Error("S3_COMBINED_SHAPE");
        alt = resolver.altMap[k]!;
        end = resolverFinder.lastIndex;
        break;
      }
    }
    // Nothing matches at `start`: the leftmost match starts later.
    if (start >= input.length) return null;
    from = nextCodePoint(input, start);
  }
  if (group.altGroups[alt] === 0) {
    const captures = [{ start, end, length: end - start }];
    return { slot: group.altSlot[alt]!, start, captureIndices: captures };
  }
  // The alternative matches at `start`, so its own leftmost search from
  // `start` returns that same match with its captures.
  const expression = group.altExpression[alt]!;
  expression.lastIndex = start;
  const exact = expression.exec(input);
  const whole = exact?.indices?.[0];
  if (
    exact === null || whole === undefined || whole[0] !== start || whole[1] !== end ||
    exact.length !== group.altGroups[alt]! + 1
  ) {
    throw new Error("S3_COMBINED_DIVERGENCE");
  }
  return { slot: group.altSlot[alt]!, start, captureIndices: captureIndices(subject, exact.indices!) };
}
