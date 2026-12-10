import { LAZY_COMPLEX_TABLE } from "../features";
import {
  addCandidateChecks,
  addInspectedUnits,
  addStateTransitions,
  hasTrailingBoundary,
  isAsciiIdentifierStart,
  isAsciiSpace,
  isAsciiWord,
  literalAt,
  type OptionalWork,
} from "./shared";

// What the Luau and Luwu complex-type scope ends differ in.
export interface ComplexTypeShape {
  readonly keywords: readonly string[]; // The \b(?:...)\b list
  readonly externType: boolean; // Line-start type arm also takes (declare )?extern type
  readonly exportAlone?: true; // Line-start type arm takes export alone, not only export type
}

export interface CompiledComplexType {
  readonly byFirstUnit: readonly (readonly string[])[]; // Keywords per ASCII first unit
  readonly externType: boolean;
  readonly exportAlone: boolean;
}

// A dense array of plain arrays: JavaScriptCore stores frozen arrays as
// sparse dictionaries, so nothing here is frozen.
export function compileComplexType(shape: ComplexTypeShape): CompiledComplexType {
  const byFirstUnit: string[][] = [];
  for (let unit = 0; unit < 128; unit += 1) byFirstUnit.push([]);
  for (const keyword of shape.keywords) byFirstUnit[keyword.charCodeAt(0)]!.push(keyword);
  return { byFirstUnit, externType: shape.externType, exportAlone: shape.exportAlone === true };
}

/**
 * Successor table for the complex-type scope-end lookahead: the smallest
 * position at or after a start where the lookahead matches. It is evaluated
 * forward from each requested start and memoized, instead of over the whole
 * line at first use, so one keystroke on a long type line costs the walked
 * span, not the line.
 */
export interface ComplexTypeBoundaryIndex {
  /** Smallest boundary in [start, length], or -1. */
  successorAt(start: number, work: OptionalWork): number;
  retainedBytes(): number;
}

// The caller matched the first unit.
function keywordRestAt(input: string, position: number, keyword: string, work: OptionalWork): boolean {
  addCandidateChecks(work);
  const end = position + keyword.length;
  if (end > input.length) return false;
  for (let offset = 1; offset < keyword.length; offset += 1) {
    addInspectedUnits(work);
    if (input.charCodeAt(position + offset) !== keyword.charCodeAt(offset)) return false;
  }
  return hasTrailingBoundary(input, end, work);
}

// The caller already read the unit at position.
function keywordAt(
  input: string,
  position: number,
  unit: number,
  shape: CompiledComplexType,
  work: OptionalWork,
): boolean {
  if (unit >= 128) return false;
  const keywords = shape.byFirstUnit[unit]!;
  if (keywords.length === 0) return false;
  if (position > 0) {
    addInspectedUnits(work);
    if (isAsciiWord(input.charCodeAt(position - 1))) return false;
  }
  for (let index = 0; index < keywords.length; index += 1) {
    if (keywordRestAt(input, position, keywords[index]!, work)) return true;
  }
  return false;
}

// The ";", operator and keyword lookaheads at a non-space q < length.
function boundaryAtQ(
  input: string,
  q: number,
  unit: number,
  shape: CompiledComplexType,
  work: OptionalWork,
): boolean {
  const length = input.length;
  switch (unit) {
    case 0x3b: case 0x2a: case 0x2b: case 0x25: case 0x5e: case 0x2f:
      return true;
    case 0x7e: case 0x3d:
      if (q + 1 >= length) return false;
      addInspectedUnits(work);
      return input.charCodeAt(q + 1) === 0x3d;
    case 0x2d: {
      if (q + 1 >= length) return true;
      addInspectedUnits(work);
      const next = input.charCodeAt(q + 1);
      return next !== 0x2d && next !== 0x3e && next !== 0x60;
    }
    case 0x2e:
      if (q + 1 >= length) return false;
      addInspectedUnits(work);
      if (input.charCodeAt(q + 1) !== 0x2e) return false;
      addInspectedUnits(work, 2);
      return !(q > 0 && input.charCodeAt(q - 1) === 0x2e) &&
        !(q + 2 < length && input.charCodeAt(q + 2) === 0x2e);
    default:
      return keywordAt(input, q, unit, shape, work);
  }
}

function lineDeclarationAt(input: string, position: number, work: OptionalWork): boolean {
  let cursor = position;
  if (cursor >= input.length || !isAsciiIdentifierStart(input.charCodeAt(cursor))) return false;
  do {
    cursor += 1;
    while (cursor < input.length && isAsciiWord(input.charCodeAt(cursor))) {
      addInspectedUnits(work);
      cursor += 1;
    }
    if (cursor >= input.length || input.charCodeAt(cursor) !== 0x2e) break;
    addInspectedUnits(work);
    if (
      cursor + 1 >= input.length ||
      !isAsciiIdentifierStart(input.charCodeAt(cursor + 1))
    ) break;
    cursor += 1;
  } while (true);
  while (cursor < input.length && isAsciiSpace(input.charCodeAt(cursor))) {
    addInspectedUnits(work);
    cursor += 1;
  }
  if (cursor >= input.length) return false;
  const unit = input.charCodeAt(cursor);
  addInspectedUnits(work);
  if (unit === 0x28 || unit === 0x5b || unit === 0x3a) return true;
  let equals = cursor;
  if ("+-*/%^".includes(input[cursor]!)) equals += 1;
  else if (input.startsWith("..", cursor)) equals += 2;
  if (equals >= input.length || input.charCodeAt(equals) !== 0x3d) return false;
  addInspectedUnits(work);
  return equals + 1 >= input.length || input.charCodeAt(equals + 1) !== 0x3d;
}

// End of a non-empty whitespace run from position, else -1.
function spaceRunEnd(input: string, position: number, work: OptionalWork): number {
  let cursor = position;
  while (cursor < input.length && isAsciiSpace(input.charCodeAt(cursor))) {
    cursor += 1;
    addInspectedUnits(work);
  }
  return cursor > position ? cursor : -1;
}

function externTypeAt(input: string, position: number, work: OptionalWork): boolean {
  if (!literalAt(input, position, "extern", work)) return false;
  const type = spaceRunEnd(input, position + 6, work);
  return type >= 0 && literalAt(input, type, "type", work) &&
    hasTrailingBoundary(input, type + 4, work);
}

// The \b before each word always holds here: the unit before is whitespace, a line feed or the start.
function lineTypeOrAttributeAt(
  input: string,
  position: number,
  shape: CompiledComplexType,
  work: OptionalWork,
): boolean {
  if (position < input.length && input.charCodeAt(position) === 0x40) return true;
  if (
    literalAt(input, position, "type", work) &&
    hasTrailingBoundary(input, position + 4, work)
  ) return true;
  if (literalAt(input, position, "export", work)) {
    // Nothing after this arm starts with export.
    if (shape.exportAlone) return hasTrailingBoundary(input, position + 6, work);
    const type = spaceRunEnd(input, position + 6, work);
    if (type >= 0 && literalAt(input, type, "type", work) && hasTrailingBoundary(input, type + 4, work)) {
      return true;
    }
  }
  if (!shape.externType) return false;
  if (literalAt(input, position, "declare", work)) {
    const extern = spaceRunEnd(input, position + 7, work);
    if (extern >= 0 && externTypeAt(input, extern, work)) return true;
  }
  return externTypeAt(input, position, work);
}

class LazyBoundaryTable implements ComplexTypeBoundaryIndex {
  readonly #input: string;
  readonly #shape: CompiledComplexType;
  /** Per position: 0 unknown, NONE no boundary at or after it, else successor + 1. */
  readonly #successor: Uint16Array | Uint32Array;
  readonly #none: number;
  // The whitespace run last scanned: [runFrom, runEnd), its last LF (-1: none), and the q lookaheads at runEnd.
  #runFrom = -1;
  #runEnd = -1;
  #runLastLf = -1;
  #runQBoundary = false;

  constructor(input: string, shape: CompiledComplexType) {
    this.#input = input;
    this.#shape = shape;
    // Successors are at most length + 1 stored, so 16 bits hold lines up to 65,533 units.
    const short = input.length <= 65_533;
    this.#none = short ? 0xffff : 0xffff_ffff;
    this.#successor = short ? new Uint16Array(input.length + 1) : new Uint32Array(input.length + 1);
  }

  retainedBytes(): number {
    return this.#successor.byteLength;
  }

  // Scans the run from a space unit unless the cached run covers it.
  #run(from: number, work: OptionalWork): void {
    if (from >= this.#runFrom && from < this.#runEnd) return;
    const input = this.#input;
    const length = input.length;
    let cursor = from;
    let lastLf = -1;
    while (cursor < length) {
      addInspectedUnits(work);
      const unit = input.charCodeAt(cursor);
      if (!isAsciiSpace(unit)) break;
      if (unit === 0x0a) lastLf = cursor;
      cursor += 1;
    }
    this.#runFrom = from;
    this.#runEnd = cursor;
    this.#runLastLf = lastLf;
    this.#runQBoundary = cursor < length &&
      boundaryAtQ(input, cursor, input.charCodeAt(cursor), this.#shape, work);
  }

  #boundary(position: number, work: OptionalWork): boolean {
    const input = this.#input;
    const length = input.length;
    addCandidateChecks(work);
    let unit = -1;
    if (position < length) {
      addInspectedUnits(work);
      unit = input.charCodeAt(position);
    }
    let qAt: number;
    let qBoundary: boolean;
    let whitespaceHasLf: boolean;
    if (isAsciiSpace(unit)) {
      this.#run(position, work);
      qAt = this.#runEnd;
      qBoundary = this.#runQBoundary;
      whitespaceHasLf = this.#runLastLf >= position;
    } else {
      qAt = position;
      qBoundary = position < length && boundaryAtQ(input, position, unit, this.#shape, work);
      whitespaceHasLf = false;
    }
    addStateTransitions(work);
    if (unit === 0x29 || unit === 0x2c || unit === 0x7d || unit === 0x5d) {
      let qAfter = position + 1;
      if (qAfter < length) {
        addInspectedUnits(work);
        if (isAsciiSpace(input.charCodeAt(qAfter))) {
          this.#run(qAfter, work);
          qAfter = this.#runEnd;
        }
      }
      if (qAfter >= length) return true;
      addInspectedUnits(work);
      const next = input.charCodeAt(qAfter);
      if (next !== 0x26 && next !== 0x7c) return true;
    }
    if (qBoundary) return true;
    if (position !== 0 && position >= length) return false;
    if (position > 0) {
      addInspectedUnits(work);
      if (input.charCodeAt(position - 1) !== 0x0a) return false;
    }
    return qAt === length || whitespaceHasLf ||
      lineTypeOrAttributeAt(input, qAt, this.#shape, work) ||
      lineDeclarationAt(input, qAt, work);
  }

  successorAt(start: number, work: OptionalWork): number {
    const successor = this.#successor;
    const none = this.#none;
    const length = this.#input.length;
    let position = start;
    let answer: number;
    for (;;) {
      const known = successor[position]!;
      if (known !== 0) {
        answer = known === none ? -1 : known - 1;
        break;
      }
      if (this.#boundary(position, work)) {
        answer = position;
        break;
      }
      if (position === length) {
        answer = -1;
        break;
      }
      position += 1;
    }
    // Every walked position has the same successor; each is evaluated once.
    const stored = answer < 0 ? none : answer + 1;
    for (let index = start; index < position; index += 1) successor[index] = stored;
    successor[position] = stored;
    return answer;
  }

  fill(): void {
    const length = this.#input.length;
    let position = 0;
    while (position <= length) {
      const answer = this.successorAt(position, undefined);
      if (answer < 0) break;
      position = answer + 1;
    }
  }
}

export function buildComplexTypeBoundaryIndex(
  input: string,
  shape: CompiledComplexType,
): ComplexTypeBoundaryIndex {
  const table = new LazyBoundaryTable(input, shape);
  if (!LAZY_COMPLEX_TABLE) table.fill();
  return table;
}
