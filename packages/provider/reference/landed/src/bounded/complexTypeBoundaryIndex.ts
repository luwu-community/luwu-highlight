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

export type ComplexTypeVariant = "base" | "private";

export interface ComplexTypeBoundaryIndex {
  readonly values: Uint16Array | Uint32Array;
  readonly sentinel: number;
}

const BASE_KEYWORDS = Object.freeze([
  "and", "or", "break", "class", "const", "continue", "do", "else", "elseif",
  "end", "for", "function", "if", "in", "local", "public", "repeat", "return",
  "then", "until", "while",
]);
const PRIVATE_KEYWORDS = Object.freeze([...BASE_KEYWORDS, "private"].sort());
const CLOSING_DELIMITERS = "),}]";

function isLineStart(input: string, position: number, work: OptionalWork): boolean {
  if (position === 0) return true;
  if (position >= input.length) return false;
  addInspectedUnits(work);
  return input.charCodeAt(position - 1) === 0x0a;
}

function operatorAt(input: string, position: number, work: OptionalWork): boolean {
  if (position >= input.length) return false;
  addInspectedUnits(work);
  const unit = input.charCodeAt(position);
  if (
    unit === 0x2a || unit === 0x2b || unit === 0x25 ||
    unit === 0x5e || unit === 0x2f
  ) return true;
  if (unit === 0x7e || unit === 0x3d) {
    if (position + 1 < input.length) addInspectedUnits(work);
    return input.charCodeAt(position + 1) === 0x3d;
  }
  if (unit === 0x2d) {
    if (position + 1 >= input.length) return true;
    addInspectedUnits(work);
    const next = input.charCodeAt(position + 1);
    return next !== 0x2d && next !== 0x3e && next !== 0x60;
  }
  if (
    unit === 0x2e && position + 1 < input.length &&
    input.charCodeAt(position + 1) === 0x2e
  ) {
    addInspectedUnits(work, 2);
    return !(position > 0 && input.charCodeAt(position - 1) === 0x2e) &&
      !(position + 2 < input.length && input.charCodeAt(position + 2) === 0x2e);
  }
  return false;
}

function keywordAt(
  input: string,
  position: number,
  keywords: readonly string[],
  work: OptionalWork,
): boolean {
  if (position > 0) {
    addInspectedUnits(work);
    if (isAsciiWord(input.charCodeAt(position - 1))) return false;
  }
  for (const keyword of keywords) {
    addCandidateChecks(work);
    if (
      literalAt(input, position, keyword, work) &&
      hasTrailingBoundary(input, position + keyword.length, work)
    ) return true;
  }
  return false;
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

function lineTypeOrAttributeAt(input: string, position: number, work: OptionalWork): boolean {
  if (position < input.length && input.charCodeAt(position) === 0x40) return true;
  if (
    literalAt(input, position, "type", work) &&
    hasTrailingBoundary(input, position + 4, work)
  ) return true;
  if (!literalAt(input, position, "export", work)) return false;
  let cursor = position + 6;
  let consumed = false;
  while (cursor < input.length && isAsciiSpace(input.charCodeAt(cursor))) {
    consumed = true;
    cursor += 1;
    addInspectedUnits(work);
  }
  return consumed && literalAt(input, cursor, "type", work) &&
    hasTrailingBoundary(input, cursor + 4, work);
}

function complexBoundaryAt(
  input: string,
  position: number,
  qAt: number,
  qAfter: number,
  whitespaceHasLfAt: boolean,
  keywords: readonly string[],
  work: OptionalWork,
): boolean {
  addCandidateChecks(work);
  if (position < input.length) {
    addInspectedUnits(work);
    if (CLOSING_DELIMITERS.includes(input[position]!)) {
      if (qAfter < input.length) addInspectedUnits(work);
      if (
        qAfter >= input.length ||
        (input[qAfter] !== "&" && input[qAfter] !== "|")
      ) return true;
    }
  }
  if (
    (qAt < input.length && input.charCodeAt(qAt) === 0x3b) ||
    operatorAt(input, qAt, work) || keywordAt(input, qAt, keywords, work)
  ) return true;
  if (!isLineStart(input, position, work)) return false;
  if (
    qAt === input.length || whitespaceHasLfAt ||
    lineTypeOrAttributeAt(input, qAt, work)
  ) return true;
  return lineDeclarationAt(input, qAt, work);
}

export function buildComplexTypeBoundaryIndex(
  input: string,
  variant: ComplexTypeVariant,
  work?: OptionalWork,
): ComplexTypeBoundaryIndex {
  const short = input.length <= 65_534;
  const sentinel = short ? 0xffff : 0xffff_ffff;
  const values: Uint16Array | Uint32Array = short
    ? new Uint16Array(input.length + 1)
    : new Uint32Array(input.length + 1);
  const keywords = variant === "private" ? PRIVATE_KEYWORDS : BASE_KEYWORDS;
  let successor = sentinel;
  let qAfter = input.length;
  let whitespaceHasLfAfter = false;

  for (let position = input.length; position >= 0; position -= 1) {
    const unit = position < input.length ? input.charCodeAt(position) : -1;
    const space = position < input.length && isAsciiSpace(unit);
    const qAt = space ? qAfter : position;
    const whitespaceHasLfAt: boolean =
      space && (unit === 0x0a || whitespaceHasLfAfter);
    if (
      complexBoundaryAt(
        input,
        position,
        qAt,
        qAfter,
        whitespaceHasLfAt,
        keywords,
        work,
      )
    ) successor = position;
    values[position] = successor;
    qAfter = qAt;
    whitespaceHasLfAfter = whitespaceHasLfAt;
    addStateTransitions(work);
  }

  return Object.freeze({ values, sentinel });
}
