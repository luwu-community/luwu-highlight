// Lookbehind guards: exact hand-coded forms of the sealed plan's lookbehinds.
//
// JavaScriptCore releases before upstream 319067@main (every shipping Safari
// as of 2026-09) run any RegExp that contains a lookbehind in the YARR
// interpreter, and one lookbehind alternative sends a whole combined finder
// there. In "guarded" mode (engineProbe.ts) a pattern whose lookbehind is a
// known one- or two-code-unit context check is split into that check (a
// guard, evaluated with charCodeAt) and a lookbehind-free remainder:
//
//   (?<!G)REST  matches at p  <=>  REST matches at p and guard(p)
//   (?<=G)REST  matches at p  <=>  REST matches at p and guard(p)
//
// A leading zero-width assertion only restricts where a match may start, so
// the remainder's match at an allowed start is the original match there, and
// a rejected start moves the leftmost search to the next code point. Proof:
// research/C/rewrites.ts and research/E/proof.ts against (?WDS) Oniguruma.
//
// Prefixes are recognised by exact text (a bounded table, like the bounded
// executors' source table); anything else keeps its lookbehind and stays
// exact, only slower on such engines.

/** Guard kinds. 0 means "no guard"; kind k is bit (k - 1) of a signature. */
export type GuardKind = number;
export const GUARD_NONE = 0;
/** (?<![^\.]\.|:) : not after a member dot (one not preceded by a dot) or a colon. */
const NOT_MEMBER = 1;
/** (?<=[^\.]\.|:) */
const MEMBER = 2;
/** (?<![\.]) and (?<!\.) */
const NOT_DOT = 3;
/** (?<=[a-zA-Z0-9_\>\)\}]) */
const IDENT_TAIL = 4;
/** (?<=^|\n(?!$)) */
const LINE_START = 5;
/** ((?<=[\t-\r \*\!\/]) : opens group 1, which starts at the match start. */
const PARAM_LEAD = 6;
/** (?<=\)) */
const CLOSE_PAREN = 7;
/** (?<=[\)\-\{\}\[\]"']) */
const BRACKET_QUOTE = 8;
/** Kinds are 1..GUARD_KINDS, so a signature fits in 8 bits. */
export const GUARD_KINDS = 8;

interface GuardShape {
  readonly prefix: string;
  readonly kind: GuardKind;
  readonly positive: boolean;
  /** The prefix opens a capture group that the remainder must reopen. */
  readonly reopen: boolean;
}

// String.raw keeps each prefix byte-identical to the sealed plan's text.
// Marked pure so a bundle that only reads GUARD_NONE drops the tables.
const SHAPES: readonly GuardShape[] = /* @__PURE__ */ Object.freeze(/* @__PURE__ */ [
  { prefix: String.raw`(?<![^\.]\.|:)`, kind: NOT_MEMBER, positive: false, reopen: false },
  { prefix: String.raw`(?<=[^\.]\.|:)`, kind: MEMBER, positive: true, reopen: false },
  { prefix: String.raw`(?<![\.])`, kind: NOT_DOT, positive: false, reopen: false },
  { prefix: String.raw`(?<!\.)`, kind: NOT_DOT, positive: false, reopen: false },
  { prefix: String.raw`(?<=[a-zA-Z0-9_\>\)\}])`, kind: IDENT_TAIL, positive: true, reopen: false },
  { prefix: String.raw`(?<=^|\n(?!$))`, kind: LINE_START, positive: true, reopen: false },
  { prefix: String.raw`((?<=[\t-\r \*\!\/])`, kind: PARAM_LEAD, positive: true, reopen: true },
  { prefix: String.raw`(?<=\))`, kind: CLOSE_PAREN, positive: true, reopen: false },
  { prefix: String.raw`(?<=[\)\-\{\}\[\]"'])`, kind: BRACKET_QUOTE, positive: true, reopen: false },
].map((shape) => Object.freeze(shape)));

function asciiTable(chars: string): Uint8Array {
  const table = new Uint8Array(128);
  for (let index = 0; index < chars.length; index += 1) table[chars.charCodeAt(index)] = 1;
  return table;
}

const IDENT_TAIL_UNITS = /* @__PURE__ */ asciiTable("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_>)}");
const PARAM_LEAD_UNITS = /* @__PURE__ */ asciiTable("\t\n\v\f\r *!/");
const BRACKET_QUOTE_UNITS = /* @__PURE__ */ asciiTable(")-{}[]\"'");

function unitIn(table: Uint8Array, input: string, index: number): boolean {
  if (index < 0) return false;
  const unit = input.charCodeAt(index);
  return unit < 128 && table[unit] === 1;
}

function memberBefore(input: string, position: number): boolean {
  if (position < 1) return false;
  const previous = input.charCodeAt(position - 1);
  if (previous === 0x3a) return true;
  // [^\.] consumes one code point before the dot; any unit other than "."
  // there (a surrogate included) is part of such a code point.
  return previous === 0x2e && position >= 2 && input.charCodeAt(position - 2) !== 0x2e;
}

/** Whether a match may start at `position` under the guard. */
export function guardHolds(kind: number, input: string, position: number): boolean {
  switch (kind) {
    case NOT_MEMBER: return !memberBefore(input, position);
    case MEMBER: return memberBefore(input, position);
    case NOT_DOT: return !(position >= 1 && input.charCodeAt(position - 1) === 0x2e);
    case IDENT_TAIL: return unitIn(IDENT_TAIL_UNITS, input, position - 1);
    case LINE_START:
      return position === 0 || (input.charCodeAt(position - 1) === 0x0a && position !== input.length);
    case PARAM_LEAD: return unitIn(PARAM_LEAD_UNITS, input, position - 1);
    case CLOSE_PAREN: return position >= 1 && input.charCodeAt(position - 1) === 0x29;
    case BRACKET_QUOTE: return unitIn(BRACKET_QUOTE_UNITS, input, position - 1);
    default: throw new Error("S3_GUARD_KIND");
  }
}

// Positive guards hold only right after one ASCII unit (or at 0 for
// LineStart), so the guard-true positions are found with a native search for
// that unit. Code-unit (not unicode) patterns: they never start mid-pair
// differently across engines. Shared, and only ever used with lastIndex set
// immediately before a synchronous test().
const ANCHORS: readonly (RegExp | null)[] = [
  null,
  null,
  /[.:]/g,
  null,
  /[a-zA-Z0-9_>)}]/g,
  /\n/g,
  /[\t-\r *!/]/g,
  /\)/g,
  /[)\-{}[\]"']/g,
];

export function nextCodePoint(input: string, position: number): number {
  const unit = input.charCodeAt(position);
  if (unit >= 0xd800 && unit <= 0xdbff && position + 1 < input.length) {
    const trailing = input.charCodeAt(position + 1);
    if (trailing >= 0xdc00 && trailing <= 0xdfff) return position + 2;
  }
  return position + 1;
}

/** One top-level alternative of a guarded pattern, in pattern order. */
export interface GuardedPart {
  /** Lookbehind-free source (the remainder after the guard prefix). */
  readonly source: string;
  readonly kind: GuardKind;
  readonly positive: boolean;
  /**
   * Positive guard whose remainder can match empty (a lookahead or nothing):
   * it would match almost everywhere, so it is searched guard-first.
   */
  readonly guardFirst: boolean;
}

/** A pattern rewritten without lookbehinds; null from guardedForm otherwise. */
export interface GuardedForm {
  readonly parts: readonly GuardedPart[];
  /** Capture groups of the whole pattern (parts carry them only when there is one part). */
  readonly groups: number;
}

const LOOKBEHIND = /\(\?<[=!]/;

/** Top-level alternatives of a v-mode source, or null on syntax this split does not understand. */
function topLevelAlternatives(pattern: string): string[] | null {
  const parts: string[] = [];
  let depth = 0;
  let classDepth = 0;
  let last = 0;
  for (let index = 0; index < pattern.length; index += 1) {
    const unit = pattern[index];
    if (unit === "\\") {
      index += 1;
      continue;
    }
    if (classDepth > 0) {
      if (unit === "[") classDepth += 1;
      else if (unit === "]") classDepth -= 1;
      continue;
    }
    if (unit === "[") classDepth = 1;
    else if (unit === "(") depth += 1;
    else if (unit === ")") {
      depth -= 1;
      if (depth < 0) return null;
    } else if (unit === "|" && depth === 0) {
      parts.push(pattern.slice(last, index));
      last = index + 1;
    }
  }
  if (depth !== 0 || classDepth !== 0) return null;
  parts.push(pattern.slice(last));
  return parts;
}

function guardedPart(source: string): GuardedPart | null {
  if (!LOOKBEHIND.test(source)) {
    return { source, kind: GUARD_NONE, positive: false, guardFirst: false };
  }
  for (const shape of SHAPES) {
    if (!source.startsWith(shape.prefix)) continue;
    const rest = shape.reopen
      ? `(${source.slice(shape.prefix.length)}`
      : source.slice(shape.prefix.length);
    // One guard per part, at its start; a remainder with its own top-level
    // alternation would bind differently without the prefix.
    if (LOOKBEHIND.test(rest)) return null;
    const alternatives = topLevelAlternatives(rest);
    if (alternatives === null || alternatives.length !== 1) return null;
    let matchesEmpty: boolean;
    try {
      matchesEmpty = new RegExp(`^(?:${rest})`, "v").test("");
    } catch {
      return null;
    }
    return { source: rest, kind: shape.kind, positive: shape.positive, guardFirst: shape.positive && matchesEmpty };
  }
  return null;
}

/**
 * The lookbehind-free form of a native pattern, or null when it has no
 * lookbehind or a shape outside the table. A pattern with top-level
 * alternatives is split into parts only when it has no capture groups (its
 * captures are then just the whole match).
 */
export function guardedForm(pattern: string, groups: number): GuardedForm | null {
  if (!LOOKBEHIND.test(pattern)) return null;
  const single = guardedPart(pattern);
  if (single !== null) return Object.freeze({ parts: Object.freeze([Object.freeze(single)]), groups });
  if (groups !== 0) return null;
  const sources = topLevelAlternatives(pattern);
  if (sources === null || sources.length < 2) return null;
  const parts: GuardedPart[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length === 0) return;
    parts.push(Object.freeze({ source: run.join("|"), kind: GUARD_NONE, positive: false, guardFirst: false }));
    run = [];
  };
  for (const source of sources) {
    const part = guardedPart(source);
    if (part === null) return null;
    if (part.kind === GUARD_NONE) {
      run.push(source);
      continue;
    }
    flush();
    parts.push(Object.freeze(part));
  }
  flush();
  return Object.freeze({ parts: Object.freeze(parts), groups: 0 });
}

/**
 * Leftmost match of a positive-guard part from `from`: scan guard-true
 * positions with the native anchor search and try the remainder sticky there.
 */
export function searchGuardFirst(
  kind: GuardKind,
  sticky: RegExp,
  input: string,
  from: number,
): RegExpExecArray | null {
  if (from === 0 && guardHolds(kind, input, 0)) {
    sticky.lastIndex = 0;
    const match = sticky.exec(input);
    if (match !== null) return match;
  }
  const anchor = ANCHORS[kind];
  if (anchor === null || anchor === undefined) throw new Error("S3_GUARD_KIND");
  // A guard-true position p > 0 follows its one-unit anchor at p - 1, so
  // searching anchors from max(from - 1, 0) visits every p >= max(from, 1)
  // in ascending order (anchor.lastIndex is p after a hit).
  let index = from > 0 ? from - 1 : 0;
  while (index < input.length) {
    anchor.lastIndex = index;
    if (!anchor.test(input)) break;
    const position = anchor.lastIndex;
    if (guardHolds(kind, input, position)) {
      sticky.lastIndex = position;
      const match = sticky.exec(input);
      if (match !== null) {
        anchor.lastIndex = 0;
        return match;
      }
    }
    index = position;
  }
  anchor.lastIndex = 0;
  return null;
}

/**
 * Leftmost match of a guarded part from `from`: search the remainder and
 * check the guard at each found start, resuming at the next code point.
 */
export function searchRemainderFirst(
  kind: GuardKind,
  search: RegExp,
  input: string,
  from: number,
): RegExpExecArray | null {
  let position = from;
  while (position <= input.length) {
    search.lastIndex = position;
    const match = search.exec(input);
    if (match === null) return null;
    const start = match.index;
    if (guardHolds(kind, input, start)) return match;
    if (start >= input.length) return null;
    position = nextCodePoint(input, start);
  }
  return null;
}
