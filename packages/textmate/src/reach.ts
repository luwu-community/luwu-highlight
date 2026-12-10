// Sound right-reach bound for Oniguruma patterns (the subset TextMate grammars use).
//
// reach(start, text, r) over-approximates the exclusive end of the positions a
// leftmost-first search attempt at r can consult, in Oniguruma semantics. It is
// the "lookahead" field of Wagner's incremental lexer (CSD-97-946 5.3.6) and
// tree-sitter's lookahead_bytes, computed statically because neither native
// RegExp nor vscode-oniguruma reports what a search read.
//
// Soundness argument: a backtracking matcher's result is a function of the
// characters on the paths it explores, and every explored path is a run of the
// pattern's NFA on the input. Simulating all NFA threads at once (ignoring
// priorities, atomicity and assertion outcomes) visits a superset of those
// paths. Lookaheads spawn extra threads; lookbehinds and ^ read only to the
// left; other zero-width assertions are charged two characters to the right.
// Counted repeats wider than 8 become stars, which only adds paths. Anything
// unrecognized, and any backreference, makes the pattern unbounded.

/** A character predicate that also carries its set as sorted inclusive ranges [lo, hi, lo, hi, ...] over code points. */
export type Pred = ((c: number) => boolean) & { readonly set: readonly number[] };
type Node =
  | { k: "char"; pred: Pred; next: Node | null }
  | { k: "split"; outs: (Node | null)[] }
  | { k: "eps"; next: Node | null }
  | { k: "peek"; next: Node | null } // zero-width assertion that reads to the right
  | { k: "look"; body: Node | null; next: Node | null } // lookahead: body runs as an extra thread
  | { k: "match" };

export class Unbounded extends Error {}

interface Frag { start: Node; outs: ((n: Node) => void)[] }
export const MAX_CP = 0x10ffff;
/** Normalizes ranges (sort, merge) and builds the predicate. */
export function mk(ranges: readonly number[]): Pred {
  const pairs: [number, number][] = [];
  for (let i = 0; i < ranges.length; i += 2) pairs.push([ranges[i]!, ranges[i + 1]!]);
  pairs.sort((a, b) => a[0] - b[0]);
  const set: number[] = [];
  for (const [lo, hi] of pairs) {
    if (set.length > 0 && lo <= set[set.length - 1]! + 1) { if (hi > set[set.length - 1]!) set[set.length - 1] = hi; }
    else set.push(lo, hi);
  }
  const f = (x: number) => { for (let i = 0; i < set.length; i += 2) if (x >= set[i]! && x <= set[i + 1]!) return true; return false; };
  return Object.assign(f, { set: Object.freeze(set) });
}
const isWord = mk([48, 57, 65, 90, 95, 95, 97, 122]);
const isDigit = mk([48, 57]);
const isSpace = mk([9, 13, 32, 32]);
const isHex = mk([48, 57, 65, 70, 97, 102]);
const one = (c: number) => mk([c, c]);
// Non-ASCII code points are let through every class that is not plainly ASCII, so (?WDS) or Unicode modes cannot make a class narrower than the predicate.
const ANY: Pred = mk([0, MAX_CP]);

class Parser {
  i = 0;
  lbMax = 0; // left reach in code units (lookbehind length, plus 1 for \b \B ^)
  constructor(private s: string, private ci = false) {}
  peek() { return this.s[this.i]; }
  eof() { return this.i >= this.s.length; }
  parseAlt(): Frag[] {
    const alts: Frag[][] = [[]];
    while (!this.eof() && this.peek() !== ")") {
      if (this.peek() === "|") { this.i++; alts.push([]); continue; }
      alts[alts.length - 1]!.push(this.parseQuantified());
    }
    return alts.map(seq => this.concat(seq));
  }
  concat(seq: Frag[]): Frag {
    if (seq.length === 0) { const n: any = { k: "eps", next: null }; return { start: n, outs: [(m: Node) => { n.next = m; }] }; }
    for (let j = 0; j + 1 < seq.length; j++) { const nxt = seq[j + 1]!.start; for (const o of seq[j]!.outs) o(nxt); }
    return { start: seq[0]!.start, outs: seq[seq.length - 1]!.outs };
  }
  alternation(fr: Frag[]): Frag {
    if (fr.length === 1) return fr[0]!;
    const n: any = { k: "split", outs: fr.map(f => f.start) };
    return { start: n, outs: fr.flatMap(f => f.outs) };
  }
  parseQuantified(): Frag {
    const atomStart = this.i;
    let f = this.parseAtom();
    const atomEnd = this.i;
    for (;;) {
      const c = this.peek();
      let min = -1, max = -1;
      if (c === "*") { min = 0; max = Infinity; this.i++; }
      else if (c === "+") { min = 1; max = Infinity; this.i++; }
      else if (c === "?") { min = 0; max = 1; this.i++; }
      else if (c === "{") {
        const m = /^\{(\d*)(,?)(\d*)\}/.exec(this.s.slice(this.i));
        if (!m || (m[1] === "" && m[3] === "")) { break; }
        this.i += m[0].length;
        min = m[1] === "" ? 0 : +m[1]!;
        max = m[2] === "" ? min : m[3] === "" ? Infinity : +m[3]!;
      } else break;
      if (this.peek() === "?" || this.peek() === "+") this.i++; // lazy / possessive: same paths
      f = this.repeat(f, min, max, atomStart, atomEnd);
    }
    return f;
  }
  reparse(a: number, b: number): Frag {
    const save = this.i; this.i = a; const f = this.parseAtom(); if (this.i !== b) throw new Unbounded("reparse"); this.i = save; return f;
  }
  star(f: Frag): Frag {
    const n: any = { k: "split", outs: [f.start, null] };
    for (const o of f.outs) o(n);
    return { start: n, outs: [(m: Node) => { n.outs[1] = m; }] };
  }
  opt(f: Frag): Frag {
    const n: any = { k: "split", outs: [f.start, null] };
    return { start: n, outs: [...f.outs, (m: Node) => { n.outs[1] = m; }] };
  }
  repeat(f: Frag, min: number, max: number, a: number, b: number): Frag {
    if (max > 8) max = Infinity;
    if (max === Infinity && min > 2) min = 1; // x{5,} -> x+ adds paths only
    const parts: Frag[] = [];
    for (let j = 0; j < min; j++) parts.push(j === 0 ? f : this.reparse(a, b));
    if (max === Infinity) parts.push(this.star(min === 0 ? f : this.reparse(a, b)));
    else for (let j = min; j < max; j++) parts.push(this.opt(j === 0 && min === 0 ? f : this.reparse(a, b)));
    if (parts.length === 0) return this.concat([]);
    return this.concat(parts);
  }
  charFrag(pred: Pred): Frag {
    const n: any = { k: "char", pred, next: null };
    return { start: n, outs: [(m: Node) => { n.next = m; }] };
  }
  zero(kind: "eps" | "peek"): Frag {
    const n: any = { k: kind, next: null };
    return { start: n, outs: [(m: Node) => { n.next = m; }] };
  }
  lit(c: number): Pred {
    if (this.ci) { const l = String.fromCodePoint(c).toLowerCase().codePointAt(0)!, u = String.fromCodePoint(c).toUpperCase().codePointAt(0)!; return mk([c, c, l, l, u, u]); }
    return one(c);
  }
  parseAtom(): Frag {
    const c = this.s[this.i]!;
    if (c === "(") return this.parseGroup();
    if (c === "[") { this.i++; return this.charFrag(this.parseClass()); }
    if (c === ".") { this.i++; return this.charFrag(mk([0, 9, 11, MAX_CP])); }
    if (c === "^") { this.i++; this.lbMax = Math.max(this.lbMax, 1); return this.zero("eps"); }
    if (c === "$") { this.i++; return this.zero("peek"); }
    if (c === "\\") return this.parseEscape();
    const cp = this.s.codePointAt(this.i)!;
    this.i += cp > 0xffff ? 2 : 1;
    return this.charFrag(this.lit(cp));
  }
  parseGroup(): Frag {
    this.i++; // (
    let kind: "cap" | "look" | "behind" = "cap";
    if (this.s.startsWith("?:", this.i) || this.s.startsWith("?>", this.i)) this.i += 2;
    else if (this.s.startsWith("?=", this.i) || this.s.startsWith("?!", this.i)) { this.i += 2; kind = "look"; }
    else if (this.s.startsWith("?<=", this.i) || this.s.startsWith("?<!", this.i)) { this.i += 3; kind = "behind"; }
    else if (/^\?<[A-Za-z_]\w*>/.test(this.s.slice(this.i))) { this.i = this.s.indexOf(">", this.i) + 1; }
    else if (/^\?[imx-]+[:)]/.test(this.s.slice(this.i))) {
      const m = /^\?([imx-]+)([:)])/.exec(this.s.slice(this.i))!;
      const turnedOn = m[1]!.split("-")[0]!;
      // Extended mode makes blanks and # comments pattern syntax, which this reader would take as literal text
      if (turnedOn.includes("x")) throw new Unbounded("extended mode");
      const on = turnedOn.includes("i");
      this.i += m[0].length;
      if (m[2] === ")") { this.ci = this.ci || on; return this.concat([]); } // option applies to the rest: widen only
      const save = this.ci; this.ci = this.ci || on;
      const body = this.alternation(this.parseAlt()); this.ci = save;
      if (this.s[this.i] !== ")") throw new Unbounded("group");
      this.i++;
      return body;
    } else if (this.s[this.i] === "?") throw new Unbounded(`group ${this.s.slice(this.i, this.i + 4)}`);
    const startBody = this.i;
    const body = this.alternation(this.parseAlt());
    if (this.s[this.i] !== ")") throw new Unbounded("unclosed");
    const bodySrc = this.s.slice(startBody, this.i);
    this.i++;
    if (kind === "cap") return body;
    if (kind === "behind") {
      // Reads only to the left; a lookahead nested inside could read right of the outer position, so refuse it.
      if (/\(\?[=!]/.test(bodySrc)) throw new Unbounded("lookahead in lookbehind");
      this.lbMax = Math.max(this.lbMax, maxLen(bodySrc) + 1);
      return this.zero("eps");
    }
    const m: Node = { k: "match" };
    for (const o of body.outs) o(m);
    const n: any = { k: "look", body: body.start, next: null };
    return { start: n, outs: [(x: Node) => { n.next = x; }] };
  }
  parseEscape(): Frag {
    const e = this.s[this.i + 1];
    if (e === undefined) throw new Unbounded("trailing backslash");
    this.i += 2;
    switch (e) {
      case "b": case "B": this.lbMax = Math.max(this.lbMax, 1); return this.zero("peek");
      case "A": case "G": return this.zero("eps");
      case "z": case "Z": return this.zero("peek");
      case "w": return this.charFrag(isWord);
      case "W": case "S": case "D": case "H": return this.charFrag(ANY);
      case "d": return this.charFrag(isDigit);
      case "s": return this.charFrag(isSpace);
      case "h": return this.charFrag(isHex);
      case "n": return this.charFrag(one(10));
      case "t": return this.charFrag(one(9));
      case "r": return this.charFrag(one(13));
      case "f": return this.charFrag(one(12));
      case "v": return this.charFrag(one(11));
      case "e": return this.charFrag(one(27));
      case "a": return this.charFrag(one(7));
      case "p": case "P": { const j = this.s.indexOf("}", this.i); if (j < 0) throw new Unbounded("prop"); this.i = j + 1; return this.charFrag(ANY); }
      case "x": {
        const m = /^\{([0-9a-fA-F]+)\}|^([0-9a-fA-F]{1,2})/.exec(this.s.slice(this.i));
        if (!m) throw new Unbounded("hex");
        this.i += m[0].length;
        return this.charFrag(this.lit(parseInt(m[1] ?? m[2]!, 16)));
      }
      case "u": {
        const m = /^[0-9a-fA-F]{4}/.exec(this.s.slice(this.i));
        if (!m) throw new Unbounded("u");
        this.i += 4;
        return this.charFrag(this.lit(parseInt(m[0], 16)));
      }
      case "k": throw new Unbounded("named backreference");
      default:
        if (/[1-9]/.test(e)) throw new Unbounded("backreference");
        if (/[0-9a-zA-Z]/.test(e)) throw new Unbounded(`escape \\${e}`);
        return this.charFrag(this.lit(e.codePointAt(0)!));
    }
  }
  parseClass(): Pred {
    let neg = false;
    if (this.peek() === "^") { neg = true; this.i++; }
    const items: Pred[] = [];
    let first = true;
    while (!this.eof() && (this.peek() !== "]" || first)) {
      first = false;
      if (this.s.startsWith("[:", this.i)) {
        const j = this.s.indexOf(":]", this.i); if (j < 0) throw new Unbounded("posix");
        this.i = j + 2; items.push(ANY); continue;
      }
      if (this.peek() === "[" || this.s.startsWith("&&", this.i)) throw new Unbounded("nested class");
      const lo = this.classAtom();
      if (lo.single !== null && this.peek() === "-" && this.s[this.i + 1] !== "]") {
        this.i++;
        const hi = this.classAtom();
        if (hi.single === null) throw new Unbounded("range");
        const a = lo.single, b = hi.single;
        if (this.ci) items.push(mk([a, b, 128, MAX_CP, 65, 122]));
        else items.push(mk([a, b]));
      } else items.push(lo.pred);
    }
    if (this.peek() !== "]") throw new Unbounded("unclosed class");
    this.i++;
    const union = mk(items.flatMap(p => p.set));
    if (!neg) return union;
    // A negated class is widened to every non-ASCII code point as well as the ASCII complement.
    const out: number[] = [];
    let next = 0;
    for (let i = 0; i < union.set.length && union.set[i]! <= 127; i += 2) {
      if (union.set[i]! > next) out.push(next, union.set[i]! - 1);
      next = union.set[i + 1]! + 1;
    }
    if (next <= 127) out.push(next, 127);
    out.push(128, MAX_CP);
    return mk(out);
  }
  classAtom(): { single: number | null; pred: Pred } {
    const c = this.s[this.i]!;
    if (c !== "\\") { const cp = this.s.codePointAt(this.i)!; this.i += cp > 0xffff ? 2 : 1; return { single: cp, pred: this.lit(cp) }; }
    const e = this.s[this.i + 1]!;
    this.i += 2;
    switch (e) {
      case "w": return { single: null, pred: isWord };
      case "d": return { single: null, pred: isDigit };
      case "s": return { single: null, pred: isSpace };
      case "h": return { single: null, pred: isHex };
      case "W": case "D": case "S": case "H": return { single: null, pred: ANY };
      case "n": return { single: 10, pred: one(10) };
      case "t": return { single: 9, pred: one(9) };
      case "r": return { single: 13, pred: one(13) };
      case "f": return { single: 12, pred: one(12) };
      case "v": return { single: 11, pred: one(11) };
      case "p": case "P": { const j = this.s.indexOf("}", this.i); this.i = j + 1; return { single: null, pred: ANY }; }
      case "x": {
        const m = /^\{([0-9a-fA-F]+)\}|^([0-9a-fA-F]{1,2})/.exec(this.s.slice(this.i));
        if (!m) throw new Unbounded("hex");
        this.i += m[0].length; const v = parseInt(m[1] ?? m[2]!, 16); return { single: v, pred: one(v) };
      }
      case "u": { const v = parseInt(this.s.slice(this.i, this.i + 4), 16); this.i += 4; return { single: v, pred: one(v) }; }
      default:
        if (/[0-9a-zA-Z]/.test(e)) throw new Unbounded(`class escape \\${e}`);
        { const v = e.codePointAt(0)!; return { single: v, pred: this.lit(v) }; }
    }
  }
}

/** Maximum code-unit length of a lookbehind body (Oniguruma requires it bounded): longest char path in its NFA. */
function maxLen(src: string): number {
  const p = new Parser(src);
  const f = p.alternation(p.parseAlt());
  if (!p.eof()) throw new Unbounded("lookbehind tail");
  const m: Node = { k: "match" };
  for (const o of f.outs) o(m);
  const memo = new Map<Node, number>(), onPath = new Set<Node>();
  const longest = (n: Node | null): number => {
    if (!n || n.k === "match") return 0;
    const hit = memo.get(n); if (hit !== undefined) return hit;
    if (onPath.has(n)) throw new Unbounded("unbounded lookbehind");
    onPath.add(n);
    let v: number;
    switch (n.k) {
      case "char": v = 2 + longest(n.next); break; // a code point may be two code units
      case "split": v = Math.max(...n.outs.map(longest)); break;
      default: v = longest(n.next); break; // eps, peek, look (zero width)
    }
    onPath.delete(n); memo.set(n, v);
    return v;
  };
  return longest(f.start) + p.lbMax;
}

export interface Compiled { start: Node | null; lbMax: number; unbounded: string | null }
export function compile(source: string): Compiled {
  try {
    const p = new Parser(source);
    const f = p.alternation(p.parseAlt());
    if (!p.eof()) throw new Unbounded(`unparsed tail at ${p.i}`);
    const m: Node = { k: "match" };
    for (const o of f.outs) o(m);
    return { start: f.start, lbMax: p.lbMax, unbounded: null };
  } catch (e) {
    if (e instanceof Unbounded) return { start: null, lbMax: Infinity, unbounded: e.message };
    throw e;
  }
}

/** Exclusive end of the positions any attempt of any compiled pattern at r can read. */
export function reachMany(starts: Node[], text: string, r: number): number {
  let maxRead = r;
  let cur = new Set<Node>();
  const add = (n: Node | null, i: number, into: Set<Node>) => {
    const stack: (Node | null)[] = [n];
    while (stack.length) {
      const x = stack.pop();
      if (!x || into.has(x)) continue;
      into.add(x);
      switch (x.k) {
        case "split": for (const o of x.outs) stack.push(o); break;
        case "eps": stack.push(x.next); break;
        case "peek": maxRead = Math.max(maxRead, Math.min(text.length, i + 2)); stack.push(x.next); break;
        case "look": stack.push(x.body); stack.push(x.next); break;
      }
    }
  };
  for (const s of starts) add(s, r, cur);
  let i = r;
  for (;;) {
    let anyChar = false;
    for (const n of cur) if (n.k === "char") { anyChar = true; break; }
    if (!anyChar) break;
    if (i >= text.length) { maxRead = Math.max(maxRead, text.length); break; }
    const cp = text.codePointAt(i)!;
    const w = cp > 0xffff ? 2 : 1;
    maxRead = Math.max(maxRead, i + w);
    const next = new Set<Node>();
    for (const n of cur) if (n.k === "char" && n.pred(cp)) add(n.next, i + w, next);
    cur = next;
    i += w;
  }
  return maxRead;
}

interface DState { nodes: Node[]; peek: boolean; hasChar: boolean; ascii: (DState | undefined)[]; other: Map<number, DState> }
/** Character steps taken by every ReachDFA.reach call (a deterministic work counter for the record-cost gate). */
export const REACH_WORK = { steps: 0 };

/** Lazily determinized form of reachMany for one scanner: same result, O(1) amortized per character. */
export class ReachDFA {
  private ids = new Map<Node, number>();
  private cache = new Map<string, DState>();
  private start: DState;
  constructor(starts: Node[]) { this.start = this.state(starts); }
  private id(n: Node) { let v = this.ids.get(n); if (v === undefined) { v = this.ids.size; this.ids.set(n, v); } return v; }
  private state(seeds: (Node | null)[]): DState {
    const into = new Set<Node>();
    let peek = false;
    const stack = [...seeds];
    while (stack.length) {
      const x = stack.pop();
      if (!x || into.has(x)) continue;
      into.add(x);
      if (x.k === "split") for (const o of x.outs) stack.push(o);
      else if (x.k === "eps") stack.push(x.next);
      else if (x.k === "peek") { peek = true; stack.push(x.next); }
      else if (x.k === "look") { stack.push(x.body); stack.push(x.next); }
    }
    const chars = [...into].filter(n => n.k === "char");
    const key = (peek ? "p" : "") + chars.map(n => this.id(n)).sort((a, b) => a - b).join(",");
    let s = this.cache.get(key);
    if (!s) { s = { nodes: chars, peek, hasChar: chars.length > 0, ascii: [], other: new Map() }; this.cache.set(key, s); }
    return s;
  }
  private step(s: DState, cp: number): DState {
    let t = cp < 128 ? s.ascii[cp] : s.other.get(cp);
    if (t) return t;
    t = this.state(s.nodes.filter(n => (n as any).pred(cp)).map(n => (n as any).next));
    if (cp < 128) s.ascii[cp] = t; else s.other.set(cp, t);
    return t;
  }
  reach(text: string, r: number): number {
    let s = this.start, maxRead = r, i = r;
    const len = text.length;
    if (s.peek) maxRead = Math.max(maxRead, Math.min(len, r + 2));
    while (s.hasChar) {
      if (i >= len) { maxRead = Math.max(maxRead, len); break; }
      const cp = text.codePointAt(i)!;
      const w = cp > 0xffff ? 2 : 1;
      if (i + w > maxRead) maxRead = i + w;
      s = this.step(s, cp);
      i += w;
      REACH_WORK.steps++;
      if (s.peek && Math.min(len, i + 2) > maxRead) maxRead = Math.min(len, i + 2);
    }
    return maxRead;
  }
}

/**
 * Code points that can be the first character a match of `source` consumes, as ranges; null when the
 * pattern can match the empty string or is unbounded. Lookahead bodies and other zero-width parts are
 * skipped, which only widens the set.
 */
export function firstChars(source: string): readonly number[] | null {
  const c = compile(source);
  if (c.start === null) return null;
  const seen = new Set<Node>(), stack: (Node | null)[] = [c.start], ranges: number[] = [];
  while (stack.length) {
    const x = stack.pop();
    if (!x || seen.has(x)) continue;
    seen.add(x);
    switch (x.k) {
      case "match": return null;
      case "char": for (const v of x.pred.set) ranges.push(v); break;
      case "split": for (const o of x.outs) stack.push(o); break;
      case "look": stack.push(x.next); break;
      default: stack.push(x.next); break;
    }
  }
  return mk(ranges).set;
}
