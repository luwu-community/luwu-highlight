// S3: exact intra-line incremental lexing (Wagner 1997, as adapted in research S3-probes/incr.ts and
// reviewed by RC2). A record keeps, per top-level scanNext iteration, the interpreter state and a sound
// bound on how far right that iteration's scanner calls read (reach.ts). After an edit at x:
//   left:  resume at the first iteration whose running read bound passes x; earlier iterations read only
//          unchanged text, so their outcome and tokens are identical;
//   right: stop when the new run reaches an old iteration's position shifted by the edit delta, at least
//          LBMAX past the edit, with the same (hash-consed) state, the same first-line flag, the same
//          pending-token edge, and equivalent per-line positions; then splice the old tokens.
// Positions (_enterPos, _anchorPos and the loop's anchorPosition) only ever matter through equality with
// the current linePos, and are never greater than it, so "equals linePos" is the whole position state an
// iteration needs. Hash-consed frames share their position scratch, so records save positions per
// iteration and restore them on resume; relocating them by the edit delta is RC2's frame relocation.
// An iteration saves only the frames its step changed: one step pushes or pops at the top of the stack, so the
// frames below the first one the previous iteration left unchanged are the previous iteration's, and a whole
// iteration is rebuilt by following, from it, each earlier iteration that saved frames lower down. Memory and
// time stay linear in the iterations at any depth.
import type { LineEdit, LineRecord, RecordedLine, StateStack } from "./api";
import { HL_INCREMENTAL } from "./features";
import { compile, ReachDFA } from "./reach";
import { CompiledRule, HL_SCAN } from "../vendor/vscode-textmate/src/rule";
import { _tokenizeString, HL_ITER } from "../vendor/vscode-textmate/src/grammar/tokenizeString";
import { LineTokens, HL_MODE_ROLES, HL_RAW, StateStackImpl } from "../vendor/vscode-textmate/src/grammar/grammar";
import type { Grammar, HlPackSink } from "../vendor/vscode-textmate/src/grammar/grammar";
import { disposeOnigString, type OnigString } from "../vendor/vscode-textmate/src/onigLib";

interface ReachInfo { dfa: ReachDFA | null }

/** Per-grammar facts the right-side convergence needs, fixed over every rule of the grammar (RC2 H5). */
interface GrammarFacts { lbMax: number; usable: boolean }
const facts = new WeakMap<Grammar, GrammarFacts>();

export function grammarFacts(grammar: Grammar): GrammarFacts {
	let f = facts.get(grammar);
	if (f !== undefined) return f;
	let lbMax = 0, usable = true;
	const rules: any[] = (grammar as any)._ruleId2desc;
	for (const rule of rules) {
		if (!rule) continue;
		for (const key of ["_match", "_begin", "_end", "_while"]) {
			const src: string | undefined = rule[key]?.source;
			if (src === undefined) continue;
			// \G makes results depend on anchorPosition in ways S3 did not validate; keep those grammars on full retokenization.
			if (src.includes("\\G")) usable = false;
			// Back-references never sit inside a lookbehind here; replace them so the left reach can be bounded.
			const c = compile(src.replace(/\\[1-9]/g, "x"));
			if (c.unbounded !== null || !Number.isFinite(c.lbMax)) usable = false;
			else if (c.lbMax > lbMax) lbMax = c.lbMax;
		}
	}
	f = { lbMax, usable };
	facts.set(grammar, f);
	return f;
}

function reachOf(rule: CompiledRule<any>): ReachInfo {
	let r = rule.hlReach as ReachInfo | undefined;
	if (r === undefined) {
		const comp = rule.regExps.map(compile);
		const bounded = comp.every(c => c.start !== null);
		r = { dfa: bounded ? new ReachDFA(comp.map(c => c.start!)) : null };
		rule.hlReach = r;
	}
	return r;
}

/** Bytes a record may take before it gives up its iterations: past the engine's whole record budget it is evicted at once. */
const RECORD_BYTES_MAX = 16 * 1024 * 1024;
/** Bytes an iteration costs beside the positions it saves: eight Int32 columns, one Uint8 and a state reference. */
const ITER_BYTES = 8 * 4 + 1 + 8;

/**
 * Test switches: an iteration whose stack is at most verifyDepth deep checks its rebuilt positions against its frames,
 * and a record past maxBytes gives up its iterations.
 */
export const HL_RECORD_CHECK = { verifyDepth: 0, maxBytes: RECORD_BYTES_MAX };

const grown = (a: Int32Array<ArrayBuffer>, n: number): Int32Array<ArrayBuffer> => {
	if (a.length >= n) return a;
	const b = new Int32Array(Math.max(n, a.length * 2));
	b.set(a);
	return b;
};
// Positions by frame depth, root first, two a frame: the last recorded iteration's, and rebuilds.
let MIRROR = new Int32Array(64), REBUILT = new Int32Array(64);
let mirrorOf: Iters | null = null, mirrorAt = -1;
// The frames whose position equals linePos, as 2 x depth + side (0 enter, 1 anchor), deepest first.
let EQ_A = new Int32Array(16), EQ_B = new Int32Array(16);

/** Growable typed columns of a record's iterations. */
class Iters {
	n = 0;
	linePos = new Int32Array(64);
	anchor = new Int32Array(64);
	first = new Uint8Array(64);
	tok = new Int32Array(64);
	lastEnd = new Int32Array(64);
	read = new Int32Array(64);
	/** Iteration i saves its frames from depth base[i] up; the ones below are as the iteration before left them. */
	base = new Int32Array(64);
	/** The latest earlier iteration with a lower base, -1 for none: the one that saved the frames just below base[i]. */
	back = new Int32Array(64);
	posOff = new Int32Array(65);
	stack: StateStackImpl[] = [];
	/** Saved positions, enter then anchor, iteration i's from its top frame down to depth base[i]. */
	pos = new Int32Array(256);
	/** Set once the record passes RECORD_BYTES_MAX: it saves no more, and the line keeps no iterations. */
	full = false;

	private grow(): void {
		const c = this.linePos.length * 2;
		const g32 = (a: Int32Array, n = c) => { const b = new Int32Array(n); b.set(a); return b; };
		this.linePos = g32(this.linePos); this.anchor = g32(this.anchor); this.tok = g32(this.tok);
		this.lastEnd = g32(this.lastEnd); this.read = g32(this.read); this.posOff = g32(this.posOff, c + 1);
		this.base = g32(this.base); this.back = g32(this.back);
		const f = new Uint8Array(c); f.set(this.first); this.first = f;
	}

	bytes(): number {
		return this.n * ITER_BYTES + this.posOff[this.n]! * 4;
	}

	/** Saves f's positions at o, and as the last iteration's at f's depth. */
	private save(o: number, f: StateStackImpl): number {
		if (o + 2 > this.pos.length) this.pos = grown(this.pos, o + 2);
		const e = f.getEnterPos(), a = f.getAnchorPos(), m = 2 * f.depth - 2;
		this.pos[o] = e; this.pos[o + 1] = a; MIRROR[m] = e; MIRROR[m + 1] = a;
		return o + 2;
	}

	push(linePos: number, anchor: number, first: boolean, stack: StateStackImpl, tok: number, lastEnd: number, read: number): number {
		if (this.n === this.linePos.length) this.grow();
		const i = this.n++;
		this.linePos[i] = linePos; this.anchor[i] = anchor; this.first[i] = first ? 1 : 0;
		this.tok[i] = tok; this.lastEnd[i] = lastEnd; this.read[i] = read;
		this.stack[i] = stack;
		if (i > 0 && (mirrorOf !== this || mirrorAt !== i - 1)) {
			MIRROR = grown(MIRROR, 2 * this.stack[i - 1]!.depth);
			this.rebuild(i - 1, MIRROR);
		}
		MIRROR = grown(MIRROR, 2 * stack.depth);
		let o = this.posOff[i]!, f: StateStackImpl | null = stack, d = stack.depth;
		if (i > 0) {
			let p: StateStackImpl = this.stack[i - 1]!;
			while (p.depth > d) p = p.parent!;
			// Frames above the last iteration's stack are new; then the first frame it left unchanged ends the walk
			for (; d > p.depth; d--) { o = this.save(o, f!); f = f!.parent; }
			let q: StateStackImpl | null = p;
			while (f !== null && (f !== q || f.getEnterPos() !== MIRROR[2 * d - 2] || f.getAnchorPos() !== MIRROR[2 * d - 1])) {
				o = this.save(o, f); f = f.parent; q = q!.parent; d--;
			}
		} else {
			for (; f !== null; f = f.parent, d--) o = this.save(o, f);
		}
		this.base[i] = d;
		this.posOff[i + 1] = o;
		let j = i - 1;
		while (j >= 0 && this.base[j]! >= d) j = this.back[j]!;
		this.back[i] = j;
		mirrorOf = this; mirrorAt = i;
		if (stack.depth <= HL_RECORD_CHECK.verifyDepth) this.verify(i);
		if (this.bytes() > HL_RECORD_CHECK.maxBytes) this.full = true;
		return i;
	}

	/** Iteration i's positions by frame depth, root first, into out: each depth from the latest iteration that saved it. */
	rebuild(i: number, out: Int32Array): void {
		let cur = this.stack[i]!.depth;
		for (let j = i; cur > 0; j = this.back[j]!) {
			if (j < 0) throw new Error(`HL_RECORD_CHAIN: iteration ${i} has no saved frame at depth ${cur}`);
			const b = this.base[j]!, top = this.stack[j]!.depth - 1, o = this.posOff[j]!;
			for (let q = cur - 1; q >= b; q--) { const e = o + 2 * (top - q); out[2 * q] = this.pos[e]!; out[2 * q + 1] = this.pos[e + 1]!; }
			cur = b;
		}
	}

	private verify(i: number): void {
		REBUILT = grown(REBUILT, 2 * this.stack[i]!.depth);
		this.rebuild(i, REBUILT);
		for (let f: StateStackImpl | null = this.stack[i]!; f; f = f.parent) {
			const m = 2 * f.depth - 2;
			if (REBUILT[m] !== f.getEnterPos() || REBUILT[m + 1] !== f.getAnchorPos()) throw new Error(`HL_RECORD_POSITIONS: iteration ${i}, depth ${f.depth}`);
		}
	}

	/** Appends iterations [from, to) of src with positions >= x moved by delta and token counts rebased. */
	appendRange(src: Iters, from: number, to: number, x: number, delta: number, tokBase: number): void {
		const cnt = to - from;
		if (cnt <= 0) return;
		while (this.n + cnt > this.linePos.length) this.grow();
		const n = this.n, pb = src.posOff[from]!, pl = src.posOff[to]! - pb, o = this.posOff[n]!;
		if (o + pl > this.pos.length) { let c = this.pos.length * 2; while (c < o + pl) c *= 2; const b = new Int32Array(c); b.set(this.pos.subarray(0, o)); this.pos = b; }
		this.first.set(src.first.subarray(from, to), n);
		this.base.set(src.base.subarray(from, to), n);
		for (let i = 0; i < cnt; i++) this.stack[n + i] = src.stack[from + i]!;
		if (delta === 0 && tokBase === 0) {
			this.linePos.set(src.linePos.subarray(from, to), n); this.anchor.set(src.anchor.subarray(from, to), n);
			this.tok.set(src.tok.subarray(from, to), n); this.lastEnd.set(src.lastEnd.subarray(from, to), n);
			this.read.set(src.read.subarray(from, to), n); this.pos.set(src.pos.subarray(pb, pb + pl), o);
		} else {
			for (let i = 0; i < cnt; i++) {
				const s = from + i, d = n + i, a = src.anchor[s]!;
				this.linePos[d] = src.linePos[s]! + delta; this.anchor[d] = a >= x ? a + delta : a;
				this.tok[d] = src.tok[s]! + tokBase; this.lastEnd[d] = src.lastEnd[s]! + delta; this.read[d] = src.read[s]! + delta;
			}
			for (let k = 0; k < pl; k++) { const p = src.pos[pb + k]!; this.pos[o + k] = p >= x ? p + delta : p; }
		}
		// A back pointer into the copied run moves with it; one before it goes to the latest iteration here with a lower
		// base. Those iterations' bases never rise along the run, so one walk down this record's pointers serves them all.
		let below = n - 1;
		for (let s = from; s < to; s++) {
			const b = src.back[s]!;
			if (b >= from) this.back[n + s - from] = b + n - from;
			else {
				const v = src.base[s]!;
				while (below >= 0 && this.base[below]! >= v) below = this.back[below]!;
				this.back[n + s - from] = below;
			}
		}
		for (let i = 1; i <= cnt; i++) this.posOff[n + i] = o + (src.posOff[from + i]! - pb);
		this.n = n + cnt;
		if (this.bytes() > HL_RECORD_CHECK.maxBytes) this.full = true;
	}

	restorePositions(i: number): void {
		REBUILT = grown(REBUILT, 2 * this.stack[i]!.depth);
		this.rebuild(i, REBUILT);
		for (let f: StateStackImpl | null = this.stack[i]!; f; f = f.parent) { const m = 2 * f.depth - 2; f.hlSetPositions(REBUILT[m]!, REBUILT[m + 1]!); }
	}

	/**
	 * The frames of iteration i whose position equals L, into EQ_A (side 0) or EQ_B (side 1), deepest first; their count.
	 * A position is never past the linePos of the iteration that saved it, so only the iterations at L can hold L.
	 */
	equalAt(i: number, L: number, side: 0 | 1): number {
		let eq = side === 0 ? EQ_A : EQ_B, n = 0, cur = this.stack[i]!.depth;
		for (let j = i; cur > 0 && j >= 0 && this.linePos[j] === L; j = this.back[j]!) {
			const b = this.base[j]!, top = this.stack[j]!.depth - 1, o = this.posOff[j]!;
			for (let q = cur - 1; q >= b; q--) {
				const e = o + 2 * (top - q);
				if (this.pos[e] === L) { if (n === eq.length) eq = grown(eq, n + 1); eq[n++] = 2 * q; }
				if (this.pos[e + 1] === L) { if (n === eq.length) eq = grown(eq, n + 1); eq[n++] = 2 * q + 1; }
			}
			cur = b;
		}
		if (side === 0) EQ_A = eq; else EQ_B = eq;
		return n;
	}

	/** First iteration with linePos >= p (linePos never decreases across iterations). */
	lowerBound(p: number): number {
		let lo = 0, hi = this.n;
		while (lo < hi) { const m = (lo + hi) >> 1; if (this.linePos[m]! < p) lo = m + 1; else hi = m; }
		return lo;
	}
}

/** Positions are equivalent when "equals linePos" agrees for the loop's anchor and every frame of the one stack both share. */
function positionsEquivalent(old: Iters, j: number, oldLinePos: number, now: Iters, c: number, newLinePos: number): boolean {
	if ((old.anchor[j] === oldLinePos) !== (now.anchor[c] === newLinePos)) return false;
	const a = old.equalAt(j, oldLinePos, 0), b = now.equalAt(c, newLinePos, 1);
	if (a !== b) return false;
	for (let t = 0; t < a; t++) if (EQ_A[t] !== EQ_B[t]) return false;
	return true;
}

export class LineRecordImpl implements LineRecord {
	constructor(
		readonly grammar: Grammar,
		readonly line: string,
		readonly entering: StateStack,
		readonly endState: StateStack,
		/** Raw role tokens [start, role] before the newline drop, as LineTokens produced them. */
		readonly toks: Int32Array,
		readonly tokN: number,
		readonly lastEnd: number,
		/** null when the grammar cannot use incremental lexing; edits then retokenize the whole line. */
		readonly iters: Iters | null,
	) { }
}

export interface EditStats { resumeIter: number; convIter: number; iterations: number; pendingEdgeOnly: number }
export const HL_INCREMENTAL_STATS: EditStats = { resumeIter: -1, convIter: -1, iterations: 0, pendingEdgeOnly: 0 };

// ---------- scanner-call read bounds of the current iteration ----------
// The top-level line is recognized by its OnigString object, never by comparing strings: a provider may hand back
// an equal copy (PROV's 8-bit copy in JavaScriptCore), and an equal-but-not-identical comparison is O(line) per call.
let logOnig: OnigString | null = null;
/** Scanner calls on another string than the recorded line (retokenized captures); 0 on Luau. A gate guard. */
export const HL_RECORD_STATS = { otherStringCalls: 0 };
let logContent = "";
let logRead = 0;
function logCall(rule: CompiledRule<any>, str: string | OnigString, start: number, result: { captureIndices: { start: number }[] } | null): void {
	const content = logContent;
	let reach: number;
	if (str !== logOnig) { reach = (typeof str === "string" ? str : str.content).length; HL_RECORD_STATS.otherStringCalls++; } // a retokenized capture reads only its substring
	else if (result === null) reach = content.length;
	else {
		const info = reachOf(rule);
		const s = result.captureIndices[0]!.start;
		if (info.dfa === null) reach = content.length;
		else { reach = 0; for (let r = start; r <= s; r++) { const v = info.dfa.reach(content, r); if (v > reach) reach = v; } }
	}
	if (reach > logRead) logRead = reach;
}

function packRecorded(grammar: Grammar, line: string, entering: StateStack, lt: LineTokens, endState: StateStackImpl, lineLength: number, iters: Iters | null, sink: HlPackSink): LineRecordImpl {
	const n = lt.hlCount;
	const toks = HL_RAW.buf.slice(0, n << 1);
	lt.hlPackInto(endState, lineLength, sink);
	return new LineRecordImpl(grammar, line, entering, endState, toks, n, lt.hlLastEnd, iters);
}

/** tokenizeLineRecorded: a roles-mode tokenize that also records every iteration. */
export function recordLine(grammar: Grammar, line: string, prevState: StateStack | null, sink: HlPackSink): LineRecordImpl {
	const entering = grammar.hlEnter(prevState as StateStackImpl | null);
	const isFirstLine = grammar.hlIsFirstLine;
	const content = line + "\n";
	const onig = grammar.createOnigString(content);
	const lt = new LineTokens(false, content, [], null, HL_MODE_ROLES);
	const iters = HL_INCREMENTAL && grammarFacts(grammar).usable ? new Iters() : null;
	let r;
	try {
		if (iters !== null) {
			logOnig = onig; logContent = content; logRead = 0;
			HL_SCAN.log = logCall;
			HL_ITER.hook = (linePos, stack, anchor, first) => {
				if (iters.full) { HL_SCAN.log = null; return false; }
				// Calls before the first iteration (while checks) belong to iteration 0.
				if (iters.n > 0) { iters.read[iters.n - 1] = logRead; logRead = 0; }
				iters.push(linePos, anchor, first, stack, lt.hlCount, lt.hlLastEnd, 0);
				return false;
			};
		}
		r = _tokenizeString(grammar, onig, isFirstLine, 0, entering, lt, null, true, 0);
		if (iters !== null && iters.n > 0) iters.read[iters.n - 1] = logRead;
	} finally {
		HL_SCAN.log = null; HL_ITER.hook = null; logOnig = null; logContent = "";
		disposeOnigString(onig);
	}
	return packRecorded(grammar, line, prevState ?? (StateStackImpl.NULL as StateStack), lt, r.stack, content.length, iters !== null && iters.full ? null : iters, sink);
}

/** retokenizeLineEdited: equal to recordLine(newLine, record.entering), reusing the record where exact. */
export function editLine(rec: LineRecordImpl, newLine: string, edit: LineEdit, sink: HlPackSink): LineRecordImpl {
	const grammar = rec.grammar;
	const old = rec.iters;
	const x = edit.start, delta = edit.newEnd - edit.oldEnd, editEnd = edit.newEnd;
	if (!(x >= 0 && edit.oldEnd >= x && edit.newEnd >= x && edit.oldEnd <= rec.line.length && newLine.length === rec.line.length + delta)) {
		throw new Error("HL_EDIT_MISMATCH");
	}
	HL_INCREMENTAL_STATS.resumeIter = -1; HL_INCREMENTAL_STATS.convIter = -1; HL_INCREMENTAL_STATS.iterations = 0;
	if (!HL_INCREMENTAL || old === null || old.n === 0) return recordLine(grammar, newLine, rec.entering, sink);
	// Left: the first iteration whose running read bound passes x.
	let k = 0, m = 0;
	while (k < old.n) { if (old.read[k]! > m) m = old.read[k]!; if (m > x) break; k++; }
	if (k >= old.n) k = old.n - 1;
	if (k === 0) return recordLine(grammar, newLine, rec.entering, sink);
	HL_INCREMENTAL_STATS.resumeIter = k;

	const gf = grammarFacts(grammar);
	const margin = editEnd + gf.lbMax;
	const content = newLine + "\n";
	const onig = grammar.createOnigString(content);
	const lt = new LineTokens(false, content, [], null, HL_MODE_ROLES);
	lt.hlSeed(rec.toks, old.tok[k]!, old.lastEnd[k]!);
	const iters = new Iters();
	iters.appendRange(old, 0, k, 0x7fffffff, 0, 0);
	let conv = -1, tokAtConv = 0;
	const stack0 = old.stack[k]!;
	old.restorePositions(k);
	let r;
	try {
		logOnig = onig; logContent = content; logRead = 0;
		HL_SCAN.log = logCall;
		HL_ITER.hook = (linePos, stack, anchor, first) => {
			HL_INCREMENTAL_STATS.iterations++;
			if (iters.full) { HL_SCAN.log = null; return false; }
			if (iters.n > k) { iters.read[iters.n - 1] = logRead; logRead = 0; }
			const c = iters.push(linePos, anchor, first, stack, lt.hlCount, lt.hlLastEnd, 0);
			if (linePos >= margin && !iters.full) {
				const target = linePos - delta;
				for (let j = old.lowerBound(target); j < old.n && old.linePos[j] === target; j++) {
					if (old.stack[j] !== stack || (old.first[j] === 1) !== first) continue;
					if (!positionsEquivalent(old, j, target, iters, c, linePos)) continue;
					// Pending-token edge (RC2: implied in 9.3.2, kept as a check because token production changed).
					if (old.lastEnd[j]! + delta !== lt.hlLastEnd || lt.hlLastEnd < editEnd) { HL_INCREMENTAL_STATS.pendingEdgeOnly++; continue; }
					conv = j; tokAtConv = lt.hlCount;
					return true;
				}
			}
			return false;
		};
		r = _tokenizeString(grammar, onig, old.first[k] === 1, old.linePos[k]!, stack0, lt, null, false, 0, old.anchor[k]!);
		if (conv < 0 && iters.n > k && !iters.full) iters.read[iters.n - 1] = logRead;
	} finally {
		HL_SCAN.log = null; HL_ITER.hook = null; logOnig = null; logContent = "";
		disposeOnigString(onig);
	}
	let endState: StateStackImpl = r.stack;
	if (conv >= 0) {
		HL_INCREMENTAL_STATS.convIter = conv;
		lt.hlAppend(rec.toks, old.tok[conv]!, rec.tokN, delta, rec.lastEnd + delta);
		endState = rec.endState as StateStackImpl;
		const tokBase = tokAtConv - old.tok[conv]!;
		// The converging iteration stays as saved here, equivalent to the old one; its reads are the old one's, moved
		iters.read[iters.n - 1] = old.read[conv]! + delta;
		iters.appendRange(old, conv + 1, old.n, x, delta, tokBase);
	}
	return packRecorded(grammar, newLine, rec.entering, lt, endState, content.length, iters.full ? null : iters, sink);
}
