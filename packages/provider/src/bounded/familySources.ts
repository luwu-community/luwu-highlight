/*
  Recognition of bounded variants by scanner source, for the asset build and
  for the runtime re-check when LIGHT_CHECKS is off. recognizeVariant accepts
  a source only when renderVariant gives it back byte for byte, so a spec
  says everything the source says and nothing the parser skipped.

  Families claim only sources whose native search can be superlinear on a
  long line. An already linear pattern stays native, where the combined
  finder beats a separate executor.
*/

import type { FenceTail, Follower, FollowerArm, FollowerLead, RunAlternative, RunArm, VariantSpec } from "./variants";

// Escaped punctuation, or punctuation that needs no escape; letters, digits, whitespace and regex syntax are out.
const LITERAL = String.raw`(?:\\[!-\/:-@\[-\x60{-~]|[!"#%&',\-\/:;<=>@\x60~_])`;
// Escaped punctuation, or printable ASCII other than space, [, \ and ].
const CLASS_UNIT = String.raw`(?:\\[!-\/:-@\[-\x60{-~]|[!-Z^-~])`;

const literalPattern = new RegExp(`^${LITERAL}`);
const classUnitPattern = new RegExp(`^${CLASS_UNIT}`);
const wordPattern = /^[A-Za-z_][A-Za-z0-9_]*/;

function readClass(source: string, at: number): { body: string; next: number } | null {
  if (source[at] !== "[") return null;
  const units: string[] = [];
  let cursor = at + 1;
  while (cursor < source.length && source[cursor] !== "]") {
    const unit = classUnitPattern.exec(source.slice(cursor));
    if (unit === null) return null;
    units.push(unit[0]);
    cursor += unit[0].length;
  }
  if (cursor >= source.length || units.length === 0) return null;
  // Negation, ranges and Oniguruma's && intersection are out; - is literal only first or last.
  if (units[0] === "^") return null;
  for (let index = 1; index < units.length; index += 1) {
    if (units[index] === "&" && units[index - 1] === "&") return null;
    if (units[index] === "-" && index < units.length - 1) return null;
  }
  return { body: source.slice(at + 1, cursor), next: cursor + 1 };
}

function readLiteral(source: string, at: number): { text: string; next: number } | null {
  const match = literalPattern.exec(source.slice(at));
  return match === null ? null : { text: match[0], next: at + match[0].length };
}

const SPACES = String.raw`\s*`;

// Arms after \s*, in the order tried.
function readRunArm(source: string, at: number): { arm: RunArm; next: number } | null {
  if (source.startsWith("$", at)) return { arm: { kind: "lineEnd" }, next: at + 1 };
  const set = readClass(source, at);
  if (set !== null) return { arm: { kind: "set", body: set.body }, next: set.next };
  const word = wordPattern.exec(source.slice(at));
  if (word !== null && source.startsWith(String.raw`\b`, at + word[0].length)) {
    return { arm: { kind: "keyword", word: word[0] }, next: at + word[0].length + 2 };
  }
  const unit = readLiteral(source, at);
  if (unit === null || !source.startsWith("(?!", unit.next)) return null;
  const next = readLiteral(source, unit.next + 3);
  if (next === null || source[next.next] !== ")") return null;
  return { arm: { kind: "notFollowedBy", unit: unit.text, next: next.text }, next: next.next + 1 };
}

function parseRunLookahead(source: string): RunAlternative[] | null {
  const alternatives: RunAlternative[] = [];
  let cursor = 0;
  for (;;) {
    const lineStart = String.raw`^(?!\s*`;
    if (source.startsWith(lineStart, cursor)) {
      const set = readClass(source, cursor + lineStart.length);
      if (set === null || source[set.next] !== ")") return null;
      alternatives.push({ kind: "lineStartUnless", body: set.body });
      cursor = set.next + 1;
    } else if (source.startsWith("(?=", cursor)) {
      cursor += 3;
      const arms: RunArm[] = [];
      for (;;) {
        let read: { arm: RunArm; next: number } | null;
        if (source.startsWith(SPACES, cursor)) {
          read = readRunArm(source, cursor + SPACES.length);
        } else {
          const set = readClass(source, cursor);
          read = set === null ? null : { arm: { kind: "here", body: set.body }, next: set.next };
        }
        if (read === null) return null;
        arms.push(read.arm);
        cursor = read.next;
        if (source[cursor] === "|") {
          cursor += 1;
          continue;
        }
        if (source[cursor] !== ")") return null;
        cursor += 1;
        break;
      }
      alternatives.push({ kind: "lookahead", arms });
    } else {
      return null;
    }
    if (cursor === source.length) return alternatives;
    if (source[cursor] !== "|") return null;
    cursor += 1;
  }
}

function renderArm(arm: RunArm): string {
  switch (arm.kind) {
    case "keyword": return String.raw`\s*${arm.word}\b`;
    case "set": return String.raw`\s*[${arm.body}]`;
    case "here": return `[${arm.body}]`;
    case "notFollowedBy": return String.raw`\s*${arm.unit}(?!${arm.next})`;
    case "lineEnd": return String.raw`\s*$`;
  }
}

function renderAlternative(alternative: RunAlternative): string {
  return alternative.kind === "lineStartUnless"
    ? String.raw`^(?!\s*[${alternative.body}])`
    : `(?=${alternative.arms.map(renderArm).join("|")})`;
}

// The complex-type scope end, split around its two variable parts.
const COMPLEX_HEAD = String.raw`(?=[),}\]](?!\s*[&|]))|(?=\s*;)|(?=\s*(?:[*+%^]|\/\/?|(?<!\.)\.\.(?!\.)|-(?![->` +
  "`" + String.raw`])|~=|==))|(?=\s*\b(?:`;
const COMPLEX_MIDDLE = String.raw`)\b)|(?=^\s*$)|(?=^\s*(?:@|\b(?:export`;
const COMPLEX_EXPORT_TYPE = String.raw`\s+)?type\b`;
const COMPLEX_EXPORT_ALONE = String.raw`|type)\b`;
const COMPLEX_EXTERN = String.raw`|\b(?:declare\s+)?extern\s+type\b`;
const COMPLEX_TAIL = String.raw`))|(?=^\s*[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*\s*(?:(?:[+\-*/%^]|\.\.)?=(?!=)|\(|\[|:))`;

const IDENTIFIER_BEFORE_COLON = String.raw`[a-zA-Z_][a-zA-Z0-9_]*(?=\s*:)`;

const OPTIONAL_PREFIX_BRACE = new RegExp(String.raw`^\((${LITERAL})\)\?\\s\*\((${LITERAL})\)$`);
const NEGATED_UNIT = String.raw`(${CLASS_UNIT})\\n`;
const DELIMITED_LINK = new RegExp(
  String.raw`^\((${LITERAL})\)\(\[\^${NEGATED_UNIT}\]\*\)\((${LITERAL})\)` +
    String.raw`\((${LITERAL})\)\(\[\^${NEGATED_UNIT}\]\*\)\((${LITERAL})\)$`,
);
const LINE_START_KEYWORD = /^\^\\s\*\\b\(([a-z]+)\)\\b\(\?=\\s\+\[a-zA-Z_\](\|\\s\*\\\()?\)$/;
const PAREN_ARM = String.raw`|\s*\(`;
// The head and fence are literal runs; the info is a lowercase word, its last unit and the whole of it optional.
const LITERALS = `(?:${LITERAL})+`;
const LINE_START_FENCE = new RegExp(
  String.raw`^\^\\s\*\((${LITERALS})\)(?:\(\?!\\s\*(${LITERALS})\)|\\s\*\((${LITERALS})(\(\?:)?([a-z]+)(\?)?(\)\?)?\)\\s\*\$)$`,
);
// Only the head and the word lists are read here; renderVariant fixes the rest of the name form.
const LINE_START_DECLARATION = /^\^\\s\*\(([a-z]+)\)\\s\+(?:\(([a-z]+)\)\\b$|\(\?!\(\?:([a-z]+(?:\|[a-z]+)*)\)\\b\))/;
const DECLARED_NAME = String.raw`([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?::|;|--|$))`;

function unescape(text: string): string {
  return text.startsWith("\\") ? text.slice(1) : text;
}

export function renderVariant(spec: VariantSpec): string {
  switch (spec.family) {
    case "luwu-run-lookahead-v1":
      return spec.alternatives.map(renderAlternative).join("|");
    case "luwu-complex-type-scope-end-v2":
      return COMPLEX_HEAD + spec.keywords.join("|") + COMPLEX_MIDDLE +
        (spec.exportAlone ? COMPLEX_EXPORT_ALONE : COMPLEX_EXPORT_TYPE) +
        (spec.externType ? COMPLEX_EXTERN : "") + COMPLEX_TAIL;
    case "luwu-identifier-before-colon-v1":
      return IDENTIFIER_BEFORE_COLON;
    case "luwu-optional-prefix-brace-v1":
      return String.raw`(${spec.prefix})?\s*(${spec.brace})`;
    case "luwu-delimited-link-v1":
      return String.raw`(${spec.open1})([^${spec.close1Class}\n]*)(${spec.close1})` +
        String.raw`(${spec.open2})([^${spec.close2Class}\n]*)(${spec.close2})`;
    case "luwu-line-start-keyword-v1":
      return String.raw`^\s*\b(${spec.keyword})\b(?=\s+[a-zA-Z_]` + (spec.paren ? PAREN_ARM : "") + ")";
    case "luwu-line-start-declaration-v1":
      return String.raw`^\s*(${spec.keyword})\s+` + (spec.tail.kind === "word"
        ? String.raw`(${spec.tail.word})\b`
        : String.raw`(?!(?:${spec.tail.except.join("|")})\b)` + DECLARED_NAME);
    case "luwu-line-start-fence-v1":
      return String.raw`^\s*(${spec.head})` + renderFenceTail(spec.tail);
    case "luwu-keyword-follower-v1":
      return spec.arms.map(renderFollowerArm).join("|");
    case "luwu-item-name-v1":
      return `${ITEM_LEAD}[${spec.after}]${ITEM_NAME}[${spec.ends}]${ITEM_TAIL}`;
  }
}

// The item name, split around its two class bodies.
const ITEM_LEAD = String.raw`(?:^|(?<=`;
const ITEM_NAME = String.raw`))\s*\b([a-zA-Z_][a-zA-Z0-9_]*)\b(?=\s*(?:`;
const ITEM_TAIL = String.raw`|--|$))`;

// The line-start lead is what makes it superlinear: (?<=[...]) alone is linear and stays native.
function parseItemName(source: string): VariantSpec | null {
  if (!source.startsWith(ITEM_LEAD)) return null;
  const after = readClass(source, ITEM_LEAD.length);
  if (after === null || !source.startsWith(ITEM_NAME, after.next)) return null;
  // A word unit before the name would break the \b the executor takes as given.
  if (/[A-Za-z0-9_]/.test(after.body)) return null;
  const ends = readClass(source, after.next + ITEM_NAME.length);
  if (ends === null || source.slice(ends.next) !== ITEM_TAIL) return null;
  return { family: "luwu-item-name-v1", after: after.body, ends: ends.body };
}

function renderFenceTail(tail: FenceTail): string {
  if (tail.kind === "unlessFence") return String.raw`(?!\s*${tail.fence})`;
  const word = tail.lastOptional ? `${tail.info}?` : tail.info;
  return String.raw`\s*(${tail.fence}${tail.optional ? `(?:${word})?` : word})\s*$`;
}

function renderFollower(follower: Follower): string {
  switch (follower.kind) {
    case "word": return String.raw`${follower.word}\b`;
    case "signedDigit": return String.raw`-?\d`;
    case "set": return `[${follower.body}]`;
    case "notSpaceOrSet": return String.raw`[^\s${follower.body}]`;
    case "nameThen": return NAME_THEN + follower.words.join("|") + String.raw`)\b`;
  }
}

function renderFollowerArm(arm: FollowerArm): string {
  const lead = arm.lead.kind === "notAfter" ? String.raw`(?<![${arm.lead.body}])\b` : String.raw`^\s*\b`;
  return lead + arm.keyword + String.raw`\b(?=\s+(?:${arm.followers.map(renderFollower).join("|")}))`;
}

// A negated class's units after [^\s, up to and including its ]; - only last, as in readClass.
function readNegatedRest(source: string, at: number): { body: string; next: number } | null {
  const units: string[] = [];
  let cursor = at;
  while (cursor < source.length && source[cursor] !== "]") {
    const unit = classUnitPattern.exec(source.slice(cursor));
    if (unit === null) return null;
    units.push(unit[0]);
    cursor += unit[0].length;
  }
  if (cursor >= source.length) return null;
  for (let index = 0; index < units.length; index += 1) {
    if (units[index] === "&" && units[index - 1] === "&") return null;
    if (units[index] === "-" && index < units.length - 1) return null;
  }
  return { body: source.slice(at, cursor), next: cursor + 1 };
}

const SIGNED_DIGIT = String.raw`-?\d`;
const NAME_THEN = String.raw`[a-zA-Z_][a-zA-Z0-9_]*\s+(?:`;
const NOT_SPACE_OR = String.raw`[^\s`;
const AFTER_KEYWORD = String.raw`\b(?=\s+(?:`;
const LINE_LEAD = String.raw`^\s*\b`;
const lowerWordPattern = /^[a-z]+/;

// A name, a whitespace run and one of the words: (?:word|...)\b after NAME_THEN.
function readNameThen(source: string, at: number): { follower: Follower; next: number } | null {
  const words: string[] = [];
  let cursor = at + NAME_THEN.length;
  for (;;) {
    const word = lowerWordPattern.exec(source.slice(cursor));
    if (word === null) return null;
    words.push(word[0]);
    cursor += word[0].length;
    if (source[cursor] === "|") {
      cursor += 1;
      continue;
    }
    if (!source.startsWith(String.raw`)\b`, cursor)) return null;
    return { follower: { kind: "nameThen", words }, next: cursor + 3 };
  }
}

function readFollower(source: string, at: number): { follower: Follower; next: number } | null {
  if (source.startsWith(SIGNED_DIGIT, at)) return { follower: { kind: "signedDigit" }, next: at + SIGNED_DIGIT.length };
  if (source.startsWith(NAME_THEN, at)) return readNameThen(source, at);
  if (source.startsWith(NOT_SPACE_OR, at)) {
    const rest = readNegatedRest(source, at + NOT_SPACE_OR.length);
    return rest === null ? null : { follower: { kind: "notSpaceOrSet", body: rest.body }, next: rest.next };
  }
  const set = readClass(source, at);
  if (set !== null) return { follower: { kind: "set", body: set.body }, next: set.next };
  const word = lowerWordPattern.exec(source.slice(at));
  if (word === null || !source.startsWith(String.raw`\b`, at + word[0].length)) return null;
  return { follower: { kind: "word", word: word[0] }, next: at + word[0].length + 2 };
}

function parseKeywordFollower(source: string): FollowerArm[] | null {
  const arms: FollowerArm[] = [];
  let cursor = 0;
  for (;;) {
    let lead: FollowerLead;
    if (source.startsWith("(?<!", cursor)) {
      const set = readClass(source, cursor + 4);
      if (set === null || !source.startsWith(String.raw`)\b`, set.next)) return null;
      lead = { kind: "notAfter", body: set.body };
      cursor = set.next + 3;
    } else if (source.startsWith(LINE_LEAD, cursor)) {
      lead = { kind: "lineStart" };
      cursor += LINE_LEAD.length;
    } else {
      return null;
    }
    const keyword = lowerWordPattern.exec(source.slice(cursor));
    if (keyword === null || !source.startsWith(AFTER_KEYWORD, cursor + keyword[0].length)) return null;
    cursor += keyword[0].length + AFTER_KEYWORD.length;
    const followers: Follower[] = [];
    for (;;) {
      const read = readFollower(source, cursor);
      if (read === null) return null;
      followers.push(read.follower);
      cursor = read.next;
      if (source[cursor] === "|") {
        cursor += 1;
        continue;
      }
      if (!source.startsWith("))", cursor)) return null;
      cursor += 2;
      break;
    }
    arms.push({ lead, keyword: keyword[0], followers });
    if (cursor === source.length) return arms;
    if (source[cursor] !== "|") return null;
    cursor += 1;
  }
}

function claim(source: string): VariantSpec | null {
  if (source === IDENTIFIER_BEFORE_COLON) return { family: "luwu-identifier-before-colon-v1" };
  if (source.startsWith(COMPLEX_HEAD) && source.endsWith(COMPLEX_TAIL)) {
    const middle = source.indexOf(COMPLEX_MIDDLE, COMPLEX_HEAD.length);
    if (middle < 0) return null;
    const keywords = source.slice(COMPLEX_HEAD.length, middle).split("|");
    if (keywords.some((keyword) => !/^[a-z]+$/.test(keyword))) return null;
    if (new Set(keywords).size !== keywords.length) return null;
    const heads = source.slice(middle + COMPLEX_MIDDLE.length, source.length - COMPLEX_TAIL.length);
    const exportAlone = heads.startsWith(COMPLEX_EXPORT_ALONE);
    if (!exportAlone && !heads.startsWith(COMPLEX_EXPORT_TYPE)) return null;
    const rest = heads.slice((exportAlone ? COMPLEX_EXPORT_ALONE : COMPLEX_EXPORT_TYPE).length);
    if (rest !== "" && rest !== COMPLEX_EXTERN) return null;
    return {
      family: "luwu-complex-type-scope-end-v2",
      keywords,
      externType: rest !== "",
      ...(exportAlone ? { exportAlone: true as const } : {}),
    };
  }
  const brace = OPTIONAL_PREFIX_BRACE.exec(source);
  if (brace !== null) {
    const [, prefix, closer] = brace as unknown as [string, string, string];
    if (unescape(prefix) === unescape(closer)) return null;
    return { family: "luwu-optional-prefix-brace-v1", prefix, brace: closer };
  }
  const link = DELIMITED_LINK.exec(source);
  if (link !== null) {
    const [, open1, close1Class, close1, open2, close2Class, close2] =
      link as unknown as [string, string, string, string, string, string, string];
    if (unescape(close1Class) !== unescape(close1) || unescape(close2Class) !== unescape(close2)) return null;
    return { family: "luwu-delimited-link-v1", open1, close1Class, close1, open2, close2Class, close2 };
  }
  const keyword = LINE_START_KEYWORD.exec(source);
  if (keyword !== null) {
    return { family: "luwu-line-start-keyword-v1", keyword: keyword[1]!, ...(keyword[2] ? { paren: true as const } : {}) };
  }
  const fence = LINE_START_FENCE.exec(source);
  if (fence !== null) {
    const [, head, unless, opener, open, info, last, close] = fence as unknown as (string | undefined)[];
    if (unless !== undefined) return { family: "luwu-line-start-fence-v1", head: head!, tail: { kind: "unlessFence", fence: unless } };
    if ((open === undefined) !== (close === undefined)) return null;
    return {
      family: "luwu-line-start-fence-v1",
      head: head!,
      tail: { kind: "fence", fence: opener!, info: info!, lastOptional: last !== undefined, optional: open !== undefined },
    };
  }
  const declaration = LINE_START_DECLARATION.exec(source);
  if (declaration !== null) {
    const [, head, word, except] = declaration as unknown as [string, string, string | undefined, string | undefined];
    return {
      family: "luwu-line-start-declaration-v1",
      keyword: head,
      tail: word !== undefined ? { kind: "word", word } : { kind: "name", except: except!.split("|") },
    };
  }
  const item = parseItemName(source);
  if (item !== null) return item;
  const arms = parseKeywordFollower(source);
  // A lead (?<![...]) arm alone is linear and stays native; a line-start arm's ^\s* is what makes it superlinear.
  if (arms !== null) return arms.some((arm) => arm.lead.kind === "lineStart") ? { family: "luwu-keyword-follower-v1", arms } : null;
  const alternatives = parseRunLookahead(source);
  if (alternatives === null) return null;
  // Only a whitespace run makes these superlinear; (?=[,}]) alone stays native.
  const usesRun = alternatives.some((alternative) =>
    alternative.kind === "lineStartUnless" || alternative.arms.some((arm) => arm.kind !== "here"));
  return usesRun ? { family: "luwu-run-lookahead-v1", alternatives } : null;
}

export function recognizeVariant(source: string): VariantSpec | null {
  const spec = claim(source);
  return spec !== null && renderVariant(spec) === source ? spec : null;
}
