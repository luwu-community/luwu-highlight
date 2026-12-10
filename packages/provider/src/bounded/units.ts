import { addInspectedUnits, addStateTransitions, isAsciiIdentifierStart, isAsciiSpace, isAsciiWord, type OptionalWork } from "./shared";

// ASCII-only unit sets: familySources.ts admits nothing else, so a non-ASCII unit is never a member.
export type UnitSet = Uint8Array;

export function runEnd(input: string, position: number, work: OptionalWork): number {
  let cursor = position;
  while (cursor < input.length) {
    addInspectedUnits(work);
    if (!isAsciiSpace(input.charCodeAt(cursor))) break;
    cursor += 1;
    addStateTransitions(work);
  }
  return cursor;
}

export function unitSet(units: string): UnitSet {
  const set = new Uint8Array(128);
  for (let index = 0; index < units.length; index += 1) set[units.charCodeAt(index)] = 1;
  return set;
}

export function inSet(set: UnitSet, unit: number): boolean {
  return unit < 128 && set[unit] === 1;
}

// Spellings only ever escape punctuation (familySources.ts), so a backslash stands for the unit after it.
export function decodeSpelling(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 0x5c) index += 1;
    out += text[index];
  }
  return out;
}

export function literalUnit(text: string): number {
  return decodeSpelling(text).charCodeAt(0);
}

// Oniguruma's ^: the start, or just after a line feed that is not the last unit.
export function isLineStart(input: string, position: number): boolean {
  return position === 0 ||
    (position < input.length && input.charCodeAt(position - 1) === 0x0a);
}

// ([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?:[ends]|--|$)) at `from`: the end of the name, or -1.
export function nameAloneEnd(input: string, from: number, ends: UnitSet, work: OptionalWork): number {
  const length = input.length;
  if (from >= length) return -1;
  addInspectedUnits(work);
  if (!isAsciiIdentifierStart(input.charCodeAt(from))) return -1;
  // Only the whole identifier ends at a \b.
  let end = from + 1;
  while (end < length) {
    addInspectedUnits(work);
    if (!isAsciiWord(input.charCodeAt(end))) break;
    end += 1;
  }
  // $ holds before any line feed of the run after the name, and at the end of the input.
  let cursor = end;
  while (cursor < length) {
    addInspectedUnits(work);
    const unit = input.charCodeAt(cursor);
    if (!isAsciiSpace(unit)) break;
    if (unit === 0x0a) return end;
    cursor += 1;
  }
  if (cursor === length) return end;
  const unit = input.charCodeAt(cursor);
  if (inSet(ends, unit)) return end;
  if (unit === 0x2d && cursor + 1 < length) {
    addInspectedUnits(work);
    if (input.charCodeAt(cursor + 1) === 0x2d) return end;
  }
  return -1;
}

// The position after the first line feed at or after `from`, or -1.
export function afterNextLf(input: string, from: number, work: OptionalWork): number {
  for (let cursor = from; cursor < input.length; cursor += 1) {
    addInspectedUnits(work);
    if (input.charCodeAt(cursor) === 0x0a) return cursor + 1;
  }
  return -1;
}
