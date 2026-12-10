// N2 prototype: static analyses of one capture-free or capturing JS "v" source.
//
// firstUnits(source): a sound over-approximation of the code unit a match can
// start with, as 130 bits: 0-127 ASCII, 128 any unit >= 0x80, 129 "can match
// empty" (then the alternative belongs in every bucket, end of input included).
// Anything the parser does not understand widens to ALL, so a gap in the
// parser costs speed, never correctness.
//
// wholeGroup(source): true when the pattern is zero-width assertions around one
// capturing group that holds no other group and has no quantifier, so group 1
// always spans exactly the whole match.

export const UNIT_BITS = 130;
export const NONASCII = 128;
export const NULLABLE = 129;

export type UnitSet = Uint8Array; // length 130, 0/1

class Unsupported extends Error {}

function all(): UnitSet { const s = new Uint8Array(UNIT_BITS).fill(1); return s; }
function none(): UnitSet { return new Uint8Array(UNIT_BITS); }
function union(a: UnitSet, b: UnitSet): UnitSet { const s = new Uint8Array(UNIT_BITS); for (let i = 0; i < UNIT_BITS; i++) s[i] = a[i]! | b[i]!; return s; }

// ASCII members of JS \s, \w, \d (v flag, no i flag); \s also has non-ASCII members.
const SPACE = [9, 10, 11, 12, 13, 32];
function addRange(s: UnitSet, lo: number, hi: number) {
  for (let c = lo; c <= Math.min(hi, 127); c++) s[c] = 1;
  if (hi >= 128) s[NONASCII] = 1;
}
function classEscape(letter: string): UnitSet | null {
  const s = none();
  switch (letter) {
    case "d": addRange(s, 48, 57); return s;
    case "w": addRange(s, 48, 57); addRange(s, 65, 90); addRange(s, 97, 122); s[95] = 1; return s;
    case "s": for (const c of SPACE) s[c] = 1; s[NONASCII] = 1; return s;
    case "D": case "W": case "S": {
      const pos = classEscape(letter.toLowerCase())!;
      for (let c = 0; c < 128; c++) s[c] = pos[c] ? 0 : 1;
      s[NONASCII] = 1;
      return s;
    }
  }
  return null;
}

/** Parses one escape at src[i] === "\\" outside or inside a class; returns the code point, or a set. */
function escapeAt(src: string, i: number, inClass: boolean): { end: number; code?: number; set?: UnitSet; zeroWidth?: boolean; widen?: boolean } {
  const c = src[i + 1];
  if (c === undefined) throw new Unsupported("trailing backslash");
  const set = classEscape(c);
  if (set) return { end: i + 2, set };
  switch (c) {
    case "b": return inClass ? { end: i + 2, code: 8 } : { end: i + 2, zeroWidth: true };
    case "B": if (inClass) throw new Unsupported("\\B in class"); return { end: i + 2, zeroWidth: true };
    case "t": return { end: i + 2, code: 9 };
    case "n": return { end: i + 2, code: 10 };
    case "v": return { end: i + 2, code: 11 };
    case "f": return { end: i + 2, code: 12 };
    case "r": return { end: i + 2, code: 13 };
    case "0": if (!/[0-9]/.test(src[i + 2] ?? "")) return { end: i + 2, code: 0 }; throw new Unsupported("octal");
    case "x": { const h = src.slice(i + 2, i + 4); if (!/^[0-9a-fA-F]{2}$/.test(h)) throw new Unsupported("\\x"); return { end: i + 4, code: parseInt(h, 16) }; }
    case "u": {
      if (src[i + 2] === "{") { const j = src.indexOf("}", i + 3); if (j < 0) throw new Unsupported("\\u{"); return { end: j + 1, code: parseInt(src.slice(i + 3, j), 16) }; }
      const h = src.slice(i + 2, i + 6); if (!/^[0-9a-fA-F]{4}$/.test(h)) throw new Unsupported("\\u"); return { end: i + 6, code: parseInt(h, 16) };
    }
    case "c": { const l = src.charCodeAt(i + 2); return { end: i + 3, code: l % 32 }; }
    case "p": case "P": case "k": case "q": return { end: i + 2, widen: true };
  }
  if (/[1-9]/.test(c)) return { end: i + 2, widen: true }; // backreference
  // Identity escape of a syntax character (v flag allows only these).
  if (/[\^$\\.*+?()[\]{}|\/\-&!#%,:;<=>@`~"' ]/.test(c)) return { end: i + 2, code: c.charCodeAt(0) };
  throw new Unsupported(`escape \\${c}`);
}

/** Parses a v-mode class starting at src[i] === "["; returns its unit set. Nested classes and set operations widen. */
function classAt(src: string, i: number): { end: number; set: UnitSet } {
  let j = i + 1;
  let negated = false;
  if (src[j] === "^") { negated = true; j++; }
  const s = none();
  let prev: number | null = null;
  let widen = false;
  while (j < src.length && src[j] !== "]") {
    const ch = src[j]!;
    if (ch === "[" || (ch === "&" && src[j + 1] === "&") || (ch === "-" && src[j + 1] === "-")) {
      // Nested class or set operation: skip to the matching "]" and widen.
      widen = true;
      let depth = 0;
      for (; j < src.length; j++) {
        if (src[j] === "\\") { j++; continue; }
        if (src[j] === "[") depth++;
        else if (src[j] === "]") { if (depth === 0) break; depth--; }
      }
      break;
    }
    if (ch === "-" && prev !== null && src[j + 1] !== "]") {
      // Range prev-next.
      let hi: number;
      let next: number;
      if (src[j + 1] === "\\") { const e = escapeAt(src, j + 1, true); if (e.code === undefined) throw new Unsupported("class range escape"); hi = e.code; next = e.end; }
      else { hi = src.codePointAt(j + 1)!; next = j + 1 + (hi > 0xffff ? 2 : 1); }
      if (hi < prev) throw new Unsupported("bad range");
      addRange(s, prev, hi);
      prev = null;
      j = next;
      continue;
    }
    if (ch === "\\") {
      const e = escapeAt(src, j, true);
      if (e.widen) widen = true;
      if (e.set) { for (let k = 0; k < UNIT_BITS; k++) s[k] = s[k]! | e.set[k]!; prev = null; }
      else if (e.code !== undefined) { addRange(s, e.code, e.code); prev = e.code; }
      j = e.end;
      continue;
    }
    const code = src.codePointAt(j)!;
    addRange(s, code, code);
    prev = code;
    j += code > 0xffff ? 2 : 1;
  }
  if (src[j] !== "]") throw new Unsupported("unclosed class");
  if (widen) { const a = all(); a[NULLABLE] = 0; return { end: j + 1, set: a }; }
  if (negated) {
    const n = none();
    for (let c = 0; c < 128; c++) n[c] = s[c] ? 0 : 1;
    n[NONASCII] = 1;
    return { end: j + 1, set: n };
  }
  return { end: j + 1, set: s };
}

interface Node { first: UnitSet; nullable: boolean }

class Parser {
  i = 0;
  constructor(readonly src: string) {}
  alternation(): Node {
    let node = this.sequence();
    while (this.src[this.i] === "|") { this.i++; const r = this.sequence(); node = { first: union(node.first, r.first), nullable: node.nullable || r.nullable }; }
    return node;
  }
  sequence(): Node {
    let first = none();
    let nullable = true;
    while (this.i < this.src.length && this.src[this.i] !== "|" && this.src[this.i] !== ")") {
      const t = this.term();
      if (nullable) first = union(first, t.first);
      nullable = nullable && t.nullable;
    }
    return { first, nullable };
  }
  term(): Node {
    const atom = this.atom();
    const q = this.quantifier();
    if (q === null) return atom;
    return { first: atom.first, nullable: atom.nullable || q === 0 };
  }
  /** Returns the quantifier's minimum, or null when there is none. */
  quantifier(): number | null {
    const c = this.src[this.i];
    let min: number | null = null;
    if (c === "*" || c === "?") { min = 0; this.i++; }
    else if (c === "+") { min = 1; this.i++; }
    else if (c === "{") {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(this.src.slice(this.i));
      if (!m) throw new Unsupported("brace");
      min = Number(m[1]); this.i += m[0].length;
    }
    if (min !== null && this.src[this.i] === "?") this.i++;
    return min;
  }
  atom(): Node {
    const src = this.src;
    const c = src[this.i]!;
    if (c === "(") {
      let zeroWidth = false;
      if (src.startsWith("(?:", this.i)) this.i += 3;
      else if (src.startsWith("(?=", this.i) || src.startsWith("(?!", this.i)) { this.i += 3; zeroWidth = true; }
      else if (src.startsWith("(?<=", this.i) || src.startsWith("(?<!", this.i)) { this.i += 4; zeroWidth = true; }
      else if (src.startsWith("(?<", this.i)) { const j = src.indexOf(">", this.i); if (j < 0) throw new Unsupported("named"); this.i = j + 1; }
      else if (src[this.i + 1] === "?") throw new Unsupported("group kind");
      else this.i += 1;
      const inner = this.alternation();
      if (src[this.i] !== ")") throw new Unsupported("unclosed group");
      this.i++;
      // A lookaround consumes nothing: transparent for the first unit.
      return zeroWidth ? { first: none(), nullable: true } : inner;
    }
    if (c === "[") { const r = classAt(src, this.i); this.i = r.end; return { first: r.set, nullable: false }; }
    if (c === ".") { this.i++; const s = all(); s[10] = 0; s[13] = 0; s[NULLABLE] = 0; return { first: s, nullable: false }; }
    if (c === "^" || c === "$") { this.i++; return { first: none(), nullable: true }; }
    if (c === "\\") {
      const e = escapeAt(src, this.i, false);
      this.i = e.end;
      if (e.zeroWidth) return { first: none(), nullable: true };
      if (e.widen) return { first: all(), nullable: true };
      if (e.set) return { first: e.set, nullable: false };
      const s = none(); addRange(s, e.code!, e.code!); return { first: s, nullable: false };
    }
    if (c === "*" || c === "+" || c === "?" || c === "{" || c === "}" || c === "]") throw new Unsupported(`stray ${c}`);
    const code = src.codePointAt(this.i)!;
    this.i += code > 0xffff ? 2 : 1;
    const s = none(); addRange(s, code, code);
    return { first: s, nullable: false };
  }
}

export function firstUnits(source: string): UnitSet {
  try {
    const p = new Parser(source);
    const node = p.alternation();
    if (p.i !== source.length) throw new Unsupported("trailing");
    const s = node.first.slice();
    if (node.nullable) return all();
    s[NULLABLE] = 0;
    return s;
  } catch (error) {
    if (error instanceof Unsupported) return all();
    throw error;
  }
}

/** Top-level zero-width items around exactly one plain capturing group with no inner groups. */
export function wholeGroup(source: string): boolean {
  let i = 0;
  let groups = 0;
  const n = source.length;
  const skipBalanced = (from: number): number => {
    // from points just past the opening "(...". Returns index past the matching ")"; -1 on inner capture.
    let depth = 0;
    for (let j = from; j < n; j++) {
      const ch = source[j];
      if (ch === "\\") { j++; continue; }
      if (ch === "[") { try { j = classAt(source, j).end - 1; } catch { return -1; } continue; }
      if (ch === "(") { if (source[j + 1] !== "?" || (source[j + 2] === "<" && source[j + 3] !== "=" && source[j + 3] !== "!")) return -1; depth++; continue; }
      if (ch === ")") { if (depth === 0) return j + 1; depth--; }
    }
    return -1;
  };
  while (i < n) {
    const ch = source[i];
    if (ch === "\\" && (source[i + 1] === "b" || source[i + 1] === "B")) { i += 2; continue; }
    if (ch === "^" || ch === "$") { i++; continue; }
    if (ch === "(") {
      const look = source.startsWith("(?=", i) || source.startsWith("(?!", i) ? 3 : source.startsWith("(?<=", i) || source.startsWith("(?<!", i) ? 4 : 0;
      if (look > 0) { const e = skipBalanced(i + look); if (e < 0) return false; i = e; if ((i < n && "*+?{".includes(source[i]!))) return false; continue; }
      if (source[i + 1] === "?") return false;
      const e = skipBalanced(i + 1);
      if (e < 0) return false;
      groups++;
      i = e;
      if ((i < n && "*+?{".includes(source[i]!))) return false;
      continue;
    }
    return false;
  }
  return groups === 1;
}
