import type { LexicalCapture } from "./contract";

import { captureIndices } from "./capture";
import { DISPATCH, LITERAL_STARTS_WITH, SKIP_CAPTURE_RERUN } from "./features";
import { firstUnits, NULLABLE, wholeGroup } from "./firstChar";
import { GUARD_NONE, guardHolds, nextCodePoint } from "./guards";
import type { ScannerExecutor } from "./nativeExecutor";
import type { MatchSubject } from "./subject";

// Lane N2's matcher techniques on top of the landed alternation:
// - P1: skip the capture re-run when group 1 provably spans the whole match.
// - P2-P5: a marker-free finder finds the leftmost start; the alternatives
//   whose first code unit can occur there (firstChar.ts) are tried in order by
//   a small sticky alternation; the start position's bucket is tried first, and
//   short gaps are walked through the bucket table before calling the finder.
// - P6: a one-candidate bucket holding an ASCII literal is decided by startsWith.
// Soundness of both analyses over every plan pattern and guarded remainder is
// checked at build time (tools/buildAssetG.ts); RB2 reviewed the winner rule.
const NO_BUCKET = 255;
const WALK_LIMIT = 8;

interface DispatchBucket {
  /** Group alternative indices, ascending. */
  readonly alts: Int32Array;
  /** Lazily: sticky "yv" marker alternation over alts (or the one alternative, capture-free). */
  finder: RegExp | null;
}

interface Dispatch {
  /** The group's alternation without markers, flags "gv". */
  readonly plain: RegExp;
  /** Code unit class (0-127, 128 non-ASCII, 129 end of input) -> bucket, NO_BUCKET for none. */
  readonly bucketOf: Uint8Array;
  readonly buckets: readonly DispatchBucket[];
  /** Alternative -> capture-free source. */
  readonly altSource: readonly string[];
  /** Alternative -> lazily built sticky "yv" capture-free RegExp (guarded groups). */
  readonly altSticky: (RegExp | null)[];
  /** Alternative -> its text when the source is a plain ASCII literal, else null. */
  readonly altLiteral: readonly (string | null)[];
  /**
   * Positions the P5 walk tries before the finder. A group where every ASCII
   * unit has a bucket (a string body) can skip nothing, so it tries only the
   * start (P3): N2's longString regression and its suggested fix.
   */
  readonly walkLimit: number;
}

/** The literal a capture-free source matches, when it is only ASCII literal units (optionally in one (?:...)). */
export function literalOf(source: string): string | null {
  let s = source;
  if (s.startsWith("(?:") && s.endsWith(")")) s = s.slice(3, -1);
  let out = "";
  for (let i = 0; i < s.length; i += 1) {
    let ch = s[i]!;
    if (ch === "\\") {
      const next = s[i + 1];
      if (next === undefined || !"^$\\.*+?()[]{}|/-,:;=<>!#%&@`~\"' ".includes(next)) return null;
      ch = next;
      i += 1;
    } else if ("^$.*+?()[]{}|".includes(ch)) {
      return null;
    }
    if (ch.charCodeAt(0) > 0x7e || ch.charCodeAt(0) < 0x20) return null;
    out += ch;
  }
  return out.length === 0 ? null : out;
}

function buildDispatch(members: readonly Member[]): Dispatch | null {
  const count = members.length;
  const units = members.map((m) => firstUnits(m.alternative.source));
  const keyToId = new Map<string, number>();
  const buckets: DispatchBucket[] = [];
  const bucketOf = new Uint8Array(NULLABLE + 1).fill(NO_BUCKET);
  for (let unit = 0; unit <= NULLABLE; unit += 1) {
    const alts: number[] = [];
    for (let alt = 0; alt < count; alt += 1) {
      const set = units[alt]!;
      if (set[unit] === 1 || set[NULLABLE] === 1) alts.push(alt);
    }
    if (alts.length === 0) continue;
    const key = alts.join(",");
    let id = keyToId.get(key);
    if (id === undefined) {
      id = buckets.length;
      if (id >= NO_BUCKET) return null;
      keyToId.set(key, id);
      buckets.push({ alts: Int32Array.from(alts), finder: null });
    }
    bucketOf[unit] = id;
  }
  let dense = true;
  for (let unit = 0; unit < 128 && dense; unit += 1) dense = bucketOf[unit] !== NO_BUCKET;
  return {
    walkLimit: dense ? 1 : WALK_LIMIT,
    plain: new RegExp(members.map((m) => `(?:${m.alternative.source})`).join("|"), "gv"),
    bucketOf,
    buckets,
    altSource: members.map((m) => m.alternative.source),
    altSticky: new Array<RegExp | null>(count).fill(null),
    altLiteral: members.map((m) => LITERAL_STARTS_WITH ? literalOf(m.alternative.source) : null),
  };
}

/**
 * Per-provider caches, released with the provider. Scanners are rebuilt per
 * grammar load, and the analyses depend only on sources, so equal groups share
 * one dispatch (and its lazily compiled bucket RegExps). Each map is bounded.
 */
export interface ProviderCaches {
  /** Main alternation sources already built by this provider. */
  readonly compiledSources: Set<string>;
  readonly dispatchByGroup: Map<string, Dispatch | null>;
  readonly wholeBySource: Map<string, boolean>;
}

const MAX_GROUP_ANALYSES = 256;
const MAX_WHOLE_ANALYSES = 2048;

export function createProviderCaches(): ProviderCaches {
  return { compiledSources: new Set(), dispatchByGroup: new Map(), wholeBySource: new Map() };
}

export function clearProviderCaches(caches: ProviderCaches): void {
  caches.compiledSources.clear();
  caches.dispatchByGroup.clear();
  caches.wholeBySource.clear();
}

function wholeOf(caches: ProviderCaches | null, source: string): boolean {
  const cached = caches?.wholeBySource.get(source);
  if (cached !== undefined) return cached;
  const whole = wholeGroup(source);
  if (caches !== null && caches.wholeBySource.size < MAX_WHOLE_ANALYSES) caches.wholeBySource.set(source, whole);
  return whole;
}

function dispatchOf(caches: ProviderCaches | null, members: readonly Member[]): Dispatch | null {
  const key = members.map((m) => `${m.alternative.guard}:${m.alternative.source}`).join("\u0001");
  const cached = caches?.dispatchByGroup.get(key);
  if (cached !== undefined) return cached;
  const dispatch = buildDispatch(members);
  if (caches !== null && caches.dispatchByGroup.size < MAX_GROUP_ANALYSES) caches.dispatchByGroup.set(key, dispatch);
  return dispatch;
}

function bucketFinder(d: Dispatch, bucket: DispatchBucket): RegExp {
  let finder = bucket.finder;
  if (finder === null) {
    const alts = bucket.alts;
    finder = bucket.finder = alts.length === 1
      ? new RegExp(d.altSource[alts[0]!]!, "yv")
      : new RegExp(Array.from(alts, (alt) => `(?:${d.altSource[alt]!})()`).join("|"), "yv");
  }
  return finder;
}

function altSticky(d: Dispatch, alt: number): RegExp {
  return d.altSticky[alt] ??= new RegExp(d.altSource[alt]!, "yv");
}

function unitClass(input: string, position: number): number {
  if (position >= input.length) return NULLABLE;
  const unit = input.charCodeAt(position);
  return unit < 128 ? unit : 128;
}

/**
 * The winner at `position` among the bucket's candidates, or -1. Native groups
 * take the first candidate whose alternative matches there; guarded groups also
 * need the candidate's guard to hold. `out[0]` receives the match end.
 */
function decideAt(group: FinderGroup, d: Dispatch, input: string, position: number, out: Int32Array): number {
  const id = d.bucketOf[unitClass(input, position)]!;
  if (id === NO_BUCKET) return -1;
  const bucket = d.buckets[id]!;
  const alts = bucket.alts;
  // P6: a one-candidate bucket whose alternative is a plain ASCII literal is
  // decided by a string comparison instead of a sticky RegExp test.
  if (alts.length === 1) {
    const literal = d.altLiteral[alts[0]!];
    if (literal !== null) {
      if (!input.startsWith(literal!, position)) return -1;
      const alt = alts[0]!;
      const kind = group.altGuard[alt]!;
      if (kind !== GUARD_NONE && !guardHolds(kind, input, position)) return -1;
      out[0] = position + literal!.length;
      return alt;
    }
  }
  if (group.guards === null) {
    const finder = bucketFinder(d, bucket);
    finder.lastIndex = position;
    if (alts.length === 1) {
      if (!finder.test(input)) return -1;
      out[0] = finder.lastIndex;
      return alts[0]!;
    }
    const match = finder.exec(input);
    if (match === null) return -1;
    let k = 0;
    while (k < alts.length && match[k + 1] === undefined) k += 1;
    if (k === alts.length) throw new Error("S3_DISPATCH_SHAPE");
    out[0] = finder.lastIndex;
    return alts[k]!;
  }
  // P4: the bucket's remainder alternation decides the first candidate whose
  // remainder matches; earlier candidates fail there whatever their guards.
  // Only a failing guard falls back to trying the later candidates one by one.
  let from = 0;
  {
    const finder = bucketFinder(d, bucket);
    finder.lastIndex = position;
    let k = -1;
    let end = 0;
    if (alts.length === 1) {
      if (finder.test(input)) { k = 0; end = finder.lastIndex; }
    } else {
      const match = finder.exec(input);
      if (match !== null) {
        k = 0;
        while (k < alts.length && match[k + 1] === undefined) k += 1;
        if (k === alts.length) throw new Error("S3_DISPATCH_SHAPE");
        end = finder.lastIndex;
      }
    }
    if (k < 0) return -1;
    const alt = alts[k]!;
    const kind = group.altGuard[alt]!;
    if (kind === GUARD_NONE || guardHolds(kind, input, position)) {
      out[0] = end;
      return alt;
    }
    from = k + 1;
  }
  for (let k = from; k < alts.length; k += 1) {
    const alt = alts[k]!;
    const kind = group.altGuard[alt]!;
    if (kind !== GUARD_NONE && !guardHolds(kind, input, position)) continue;
    const sticky = altSticky(d, alt);
    sticky.lastIndex = position;
    if (sticky.test(input)) {
      out[0] = sticky.lastIndex;
      return alt;
    }
  }
  return -1;
}

const decided = new Int32Array(1);

function findDispatched(group: FinderGroup, subject: MatchSubject, input: string, startPosition: number): GroupWinner | null {
  const d = group.dispatch!;
  let from = nativeStartFor(input, startPosition);
  let alt = -1;
  let start = 0;
  let end = 0;
  {
    // P5: walk up to WALK_LIMIT code points with the bucket table before handing
    // the rest of the line to the marker-free finder. An empty bucket means no
    // alternative can start there, so most gaps cost one table read per unit.
    for (let step = 0; step < d.walkLimit; step += 1) {
      if (d.bucketOf[unitClass(input, from)] !== NO_BUCKET) {
        alt = decideAt(group, d, input, from, decided);
        if (alt >= 0) {
          start = from;
          end = decided[0]!;
          break;
        }
      }
      if (from >= input.length) return null;
      from = nextCodePoint(input, from);
    }
  }
  while (alt < 0) {
    const plain = d.plain;
    plain.lastIndex = from;
    const match = plain.exec(input);
    if (match === null) return null;
    start = match.index;
    alt = decideAt(group, d, input, start, decided);
    if (alt >= 0) {
      end = decided[0]!;
      // Native: the alternation's first match at `start` is the winner's own.
      if (group.guards === null && end !== plain.lastIndex) throw new Error("S3_DISPATCH_DIVERGENCE");
      break;
    }
    if (group.guards === null) throw new Error("S3_DISPATCH_DIVERGENCE");
    // Guarded: every remainder matching here had a failing guard.
    if (start >= input.length) return null;
    from = nextCodePoint(input, start);
  }
  return finishWinner(group, subject, input, alt, start, end);
}

function finishWinner(group: FinderGroup, subject: MatchSubject, input: string, alt: number, start: number, end: number): GroupWinner {
  const groups = group.altGroups[alt]!;
  if (groups === 0) {
    return { slot: group.altSlot[alt]!, start, captureIndices: [{ start, end, length: end - start }] };
  }
  if (groups === 1 && group.altWhole[alt] === 1) {
    return {
      slot: group.altSlot[alt]!,
      start,
      captureIndices: [{ start, end, length: end - start }, { start, end, length: end - start }],
    };
  }
  const expression = group.altExpression[alt]!;
  expression.lastIndex = start;
  const exact = expression.exec(input);
  const whole = exact?.indices?.[0];
  if (
    exact === null || whole === undefined || whole[0] !== start || whole[1] !== end ||
    exact.length !== groups + 1
  ) {
    throw new Error("S3_COMBINED_DIVERGENCE");
  }
  return { slot: group.altSlot[alt]!, start, captureIndices: captureIndices(subject, exact.indices!) };
}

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
/** Bound on the provider's record of built main sources. */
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

/** The alternatives an executor contributes (build-time soundness gate and tests). */
export function combinableInfoForTesting(executor: ScannerExecutor): CombinableInfo | undefined {
  return combinable.get(executor);
}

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
  /** Alternative -> 1 when its one group always spans the whole match (firstChar.ts). */
  readonly altWhole: Uint8Array;
  /** Marker-free finder plus first-unit buckets; null when off or for a single alternative. */
  readonly dispatch: Dispatch | null;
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

function buildGroup(members: readonly Member[], source: string, caches: ProviderCaches | null): FinderGroup | null {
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
      // Not frozen: JavaScriptCore keeps frozen arrays as sparse dictionaries (D3 F6).
      altSource: members.map((m) => m.alternative.source),
      laterKinds,
      resolvers: new Map<number, Resolver | null>(),
    });
  }
  const dispatch = DISPATCH && !single ? dispatchOf(caches, members) : null;
  return Object.freeze({
    // With dispatch the marker alternation is never run, so it is not built.
    finder: single
      ? members[0]!.alternative.expression
      : dispatch !== null ? dispatch.plain : new RegExp(source === "" ? groupSource(members) : source, "gv"),
    single,
    altSlot: Int32Array.from(members, (m) => m.slot),
    altGroups: Int32Array.from(members, (m) => m.alternative.groups),
    altExpression: members.map((m) => m.alternative.expression),
    altGuard,
    guards,
    altWhole: Uint8Array.from(members, (m) =>
      SKIP_CAPTURE_RERUN && m.alternative.groups === 1 && wholeOf(caches, m.alternative.expression.source) ? 1 : 0),
    dispatch,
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
  caches: ProviderCaches | null,
): CombinedPlan {
  const compiledSources = caches?.compiledSources ?? null;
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
    main: buildGroup(main, mainSource, caches),
    heavy: buildGroup(heavy, heavy.length > 1 ? groupSource(heavy) : "", caches),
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
  if (group.dispatch !== null) return findDispatched(group, subject, input, startPosition);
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
  return finishWinner(group, subject, input, alt, start, end);
}
