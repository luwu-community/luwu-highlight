// Two extensions ENG feature-detects (engine/src/grammar.ts): exact time slicing inside one line, and a state
// codec for worker-to-page state diffs that rebuilds hash-consed states.
import type { LineJob, PackedLine, StateStack } from "./api";
import { _tokenizeString, HL_ITER } from "../vendor/vscode-textmate/src/grammar/tokenizeString";
import { LineTokens, HL_MODE_ROLES, HL_RAW, StateStackImpl } from "../vendor/vscode-textmate/src/grammar/grammar";
import type { AttributedScopeStack, Grammar, HlPackSink, StateStackFrame } from "../vendor/vscode-textmate/src/grammar/grammar";
import { disposeOnigString, type OnigString } from "../vendor/vscode-textmate/src/onigLib";
import { ruleIdFromNumber } from "../vendor/vscode-textmate/src/rule";

/** Iterations between deadline checks; a slice always runs at least this many minus one. */
const CHECK_EVERY = 32;

/**
 * Resumable roles-mode tokenization of one line. Each step resumes from the saved interpreter state
 * (linePos, stack, anchorPosition, first-line flag), restores the stack's per-line position scratch (other
 * lines may overwrite it on shared hash-consed frames between steps), and keeps its own token buffer.
 * The result equals tokenizeLinePacked(line, prevState).
 */
export function sliceLine(grammar: Grammar, line: string, prevState: StateStack | null): LineJob {
	const entering = grammar.hlEnter(prevState as unknown as StateStackImpl | null);
	const firstLine = grammar.hlIsFirstLine;
	const content = line + "\n";
	let onig: OnigString | null = null;
	const lt = new LineTokens(false, content, [], null, HL_MODE_ROLES);
	let buf: Int32Array = new Int32Array(256);
	let started = false, done = false, result: PackedLine | null = null;
	let linePos = 0, anchor = -1, isFirst = firstLine;
	let stack: StateStackImpl = entering;
	let pos = new Int32Array(16);

	const finish = (end: StateStackImpl) => {
		const sink: HlPackSink = { buf: new Uint32Array(64), n: 0, wide: false };
		const saved = HL_RAW.buf;
		HL_RAW.buf = buf;
		try { lt.hlPackInto(end, content.length, sink); } finally { HL_RAW.buf = saved; }
		result = { pairs: sink.buf.slice(0, sink.n), wide: sink.wide, endState: end as unknown as StateStack };
		done = true;
		if (onig !== null) { disposeOnigString(onig); onig = null; }
	};

	return {
		step(deadline: number): boolean {
			if (done) return true;
			if (onig === null) onig = grammar.createOnigString(content);
			const savedRaw = HL_RAW.buf;
			HL_RAW.buf = buf;
			let count = 0;
			let r;
			try {
				HL_ITER.hook = (lp, st, an, first) => {
					if (++count % CHECK_EVERY !== 0 || performance.now() < deadline) return false;
					linePos = lp; stack = st; anchor = an; isFirst = first;
					if (pos.length < 2 * st.depth) pos = new Int32Array(4 * st.depth);
					let o = 0;
					for (let f: StateStackImpl | null = st; f; f = f.parent) { pos[o++] = f.getEnterPos(); pos[o++] = f.getAnchorPos(); }
					return true;
				};
				if (!started) {
					started = true;
					entering.reset();
					r = _tokenizeString(grammar, onig, firstLine, 0, entering, lt, null, true, 0);
				} else {
					let o = 0;
					for (let f: StateStackImpl | null = stack; f; f = f.parent) { f.hlSetPositions(pos[o]!, pos[o + 1]!); o += 2; }
					r = _tokenizeString(grammar, onig, isFirst, linePos, stack, lt, null, false, 0, anchor);
				}
			} finally {
				HL_ITER.hook = null;
				buf = HL_RAW.buf;
				HL_RAW.buf = savedRaw;
			}
			if (HL_ITER.stopped) return false;
			finish(r.stack);
			return true;
		},
		result(): PackedLine {
			if (result === null) throw new Error("HL_SLICE_NOT_DONE");
			return result;
		},
		cancel(): void {
			done = true;
			if (onig !== null) { disposeOnigString(onig); onig = null; }
		},
	};
}

/** Bottom-up public frames (toStateStackFrame): structured-clone safe; null for INITIAL. */
export function serializeState(state: StateStack): StateStackFrame[] | null {
	const s = state as unknown as StateStackImpl;
	if (s === StateStackImpl.NULL) return null;
	const frames: StateStackFrame[] = [];
	for (let f: StateStackImpl | null = s; f; f = f.parent) frames.push(f.toStateStackFrame());
	return frames.reverse();
}

/**
 * Inverse of serializeState for the same grammar in another realm. Scope nodes are re-pushed through the
 * interning pushAttributed and frames through the hash-consing push, so the result is === to the state this
 * realm reaches by tokenizing. If a pushed node's attributes differ from the serialized ones (another theme),
 * it falls back to vscode-textmate's pushFrame, which is equal by value but not interned.
 */
export function deserializeState(grammar: Grammar, data: unknown): StateStack {
	if (data === null) return StateStackImpl.NULL as unknown as StateStack;
	const frames = data as StateStackFrame[];
	if (!Array.isArray(frames) || frames.length === 0) throw new Error("HL_STATE_DATA");
	// The first hlEnter compiles the whole rule graph, so every rule id of this grammar exists afterwards.
	const root = grammar.hlEnter(null);
	for (const f of frames) if (!grammar.getRule(ruleIdFromNumber(f.ruleId))) throw new Error("HL_STATE_FOREIGN");
	const interned = rebuildInterned(grammar, root, frames);
	if (interned !== null) return interned as unknown as StateStack;
	let s: StateStackImpl | null = null;
	for (const f of frames) s = StateStackImpl.pushFrame(s, f);
	return s as unknown as StateStack;
}

function rebuildInterned(grammar: Grammar, root: StateStackImpl, frames: StateStackFrame[]): StateStackImpl | null {
	if (JSON.stringify(root.toStateStackFrame()) !== JSON.stringify(frames[0]) || root.hlRuleId !== frames[0]!.ruleId) return null;
	let s = root;
	for (let i = 1; i < frames.length; i++) {
		const f = frames[i]!;
		const names = pushExtension(grammar, s.nameScopesList, f.nameScopesList);
		if (names === null) return null;
		const contents = pushExtension(grammar, names, f.contentNameScopesList);
		if (contents === null) return null;
		s = s.push(ruleIdFromNumber(f.ruleId), -1, -1, f.beginRuleCapturedEOL, f.endRule, names, contents);
	}
	return s;
}

function pushExtension(grammar: Grammar, base: AttributedScopeStack | null, ext: StateStackFrame["nameScopesList"]): AttributedScopeStack | null {
	let n = base;
	for (const e of ext) {
		if (n === null) return null;
		for (const name of e.scopeNames) n = n.pushAttributed(name, grammar);
		if (n.tokenAttributes !== e.encodedTokenAttributes) return null;
	}
	return n;
}
