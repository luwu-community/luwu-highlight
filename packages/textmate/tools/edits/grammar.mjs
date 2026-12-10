import { readFileSync, writeFileSync } from "node:fs";
const f = process.argv[2];
let s = readFileSync(f, "utf8");
const rep = (a, b, n = 1) => { const k = s.split(a).length - 1; if (k !== n) throw new Error(`expected ${n} got ${k}: ${a.slice(0, 90)}`); s = s.split(a).join(b); };

// ---------- imports ----------
rep("import { DebugFlags } from '../debug';\n",
`import { DebugFlags } from '../debug';
import { classify, HL_FRAME_SCANNER_CACHE } from '../localDeps';
`);
rep("import { ruleIdFromNumber, IRuleFactoryHelper, IRuleRegistry, Rule, RuleFactory, RuleId, ruleIdToNumber } from '../rule';",
	"import { ruleIdFromNumber, IRuleFactoryHelper, IRuleRegistry, Rule, RuleFactory, RuleId, ruleIdToNumber, CompiledRule, BeginEndRule } from '../rule';");

// ---------- Grammar: modes, cached root, packed and state-only entry points ----------
rep(`	public tokenizeLine(
		lineText: string,
		prevState: StateStackImpl | null,
		timeLimit: number = 0
	): ITokenizeLineResult {
		const r = this._tokenize(lineText, prevState, false, timeLimit);`,
`	/** Fork: packed C1 role spans (C2) appended to sink.buf from sink.n; returns the end state. */
	public tokenizeLineRolesInto(lineText: string, prevState: StateStackImpl | null, sink: HlPackSink): StateStackImpl {
		const r = this._tokenize(lineText, prevState, HL_MODE_ROLES, 0);
		r.lineTokens.hlPackInto(r.ruleStack, r.lineLength, sink);
		return r.ruleStack;
	}

	/** Fork: the same state transitions as tokenizeLine, no tokens. */
	public tokenizeLineStateOnly(lineText: string, prevState: StateStackImpl | null): StateStackImpl {
		return this._tokenize(lineText, prevState, HL_MODE_STATE_ONLY, 0).ruleStack;
	}

	/** Fork: the entering stack _tokenize would use (root for a first line), with positions reset; sets hlIsFirstLine. */
	public hlEnter(prevState: StateStackImpl | null): StateStackImpl {
		if (this._rootId === -1) {
			this._rootId = RuleFactory.getCompiledRuleId(
				this._grammar.repository.$self,
				this,
				this._grammar.repository
			);
			// This ensures ids are deterministic, and thus equal in renderer and webworker.
			this.getInjections();
		}
		if (prevState && prevState !== StateStackImpl.NULL) {
			this.hlIsFirstLine = false;
			prevState.reset();
			return prevState;
		}
		this.hlIsFirstLine = true;
		// Fork: one root per theme epoch, so equal states stay one object across documents.
		const cached = this._hlRoot;
		if (cached !== null && this._hlRootKey === this.internKey) {
			cached.reset();
			return cached;
		}
		const root = this._createRoot();
		this._hlRoot = root;
		this._hlRootKey = this.internKey;
		return root;
	}

	public hlIsFirstLine = false;
	private _hlRoot: StateStackImpl | null = null;
	private _hlRootKey: object | null = null;

	public tokenizeLine(
		lineText: string,
		prevState: StateStackImpl | null,
		timeLimit: number = 0
	): ITokenizeLineResult {
		const r = this._tokenize(lineText, prevState, HL_MODE_OBJECTS, timeLimit);`);
rep("\t\tconst r = this._tokenize(lineText, prevState, true, timeLimit);", "\t\tconst r = this._tokenize(lineText, prevState, HL_MODE_BINARY, timeLimit);");
rep(`	private _tokenize(
		lineText: string,
		prevState: StateStackImpl | null,
		emitBinaryTokens: boolean,
		timeLimit: number
	): {`,
`	private _tokenize(
		lineText: string,
		prevState: StateStackImpl | null,
		mode: number,
		timeLimit: number
	): {`);
// _tokenize body: entering stack through hlEnter, root creation factored out
rep(`		if (this._rootId === -1) {
			this._rootId = RuleFactory.getCompiledRuleId(
				this._grammar.repository.$self,
				this,
				this._grammar.repository
			);
			// This ensures ids are deterministic, and thus equal in renderer and webworker.
			this.getInjections();
		}

		let isFirstLine: boolean;
		if (!prevState || prevState === StateStackImpl.NULL) {
			isFirstLine = true;
			const rawDefaultMetadata =`,
`		prevState = this.hlEnter(prevState);
		const isFirstLine = this.hlIsFirstLine;

		lineText = lineText + "\\n";
		const onigLineText = this.createOnigString(lineText);
		const lineLength = onigLineText.content.length;
		const lineTokens = new LineTokens(
			mode === HL_MODE_BINARY,
			lineText,
			this._tokenTypeMatchers,
			this.balancedBracketSelectors,
			mode
		);
		const lineFonts = new LineFonts();
		HL_STATE_ONLY.on = mode === HL_MODE_STATE_ONLY;
		let r;
		try {
			r = _tokenizeString(
				this,
				onigLineText,
				isFirstLine,
				0,
				prevState,
				lineTokens,
				// Lean e1: with a font-free theme every font result is empty, so skip the pass.
				mode < HL_MODE_ROLES && this.themeProvider.themeHasFonts() ? lineFonts : null,
				true,
				timeLimit
			);
		} finally {
			HL_STATE_ONLY.on = false;
		}

		disposeOnigString(onigLineText);

		return {
			lineLength: lineLength,
			lineTokens: lineTokens,
			lineFonts: lineFonts,
			ruleStack: r.stack,
			stoppedEarly: r.stoppedEarly,
		};
	}

	private _createRoot(): StateStackImpl {
		{
			const rawDefaultMetadata =`);
rep(`			prevState = new StateStackImpl(
				null,
				this._rootId,
				-1,
				-1,
				false,
				null,
				scopeList,
				scopeList
			);
		} else {
			isFirstLine = false;
			prevState.reset();
		}

		lineText = lineText + "\\n";
		const onigLineText = this.createOnigString(lineText);
		const lineLength = onigLineText.content.length;
		const lineTokens = new LineTokens(
			emitBinaryTokens,
			lineText,
			this._tokenTypeMatchers,
			this.balancedBracketSelectors
		);
		const lineFonts = new LineFonts();
		const r = _tokenizeString(
			this,
			onigLineText,
			isFirstLine,
			0,
			prevState,
			lineTokens,
			// Lean e1: with a font-free theme every font result is empty, so skip the pass.
			this.themeProvider.themeHasFonts() ? lineFonts : null,
			true,
			timeLimit
		);

		disposeOnigString(onigLineText);

		return {
			lineLength: lineLength,
			lineTokens: lineTokens,
			lineFonts: lineFonts,
			ruleStack: r.stack,
			stoppedEarly: r.stoppedEarly,
		};
	}`,
`			return new StateStackImpl(
				null,
				this._rootId as unknown as RuleId,
				-1,
				-1,
				false,
				null,
				scopeList,
				scopeList
			);
		}
	}`);
s = s.replace("import { _tokenizeString } from './tokenizeString';", "import { _tokenizeString, HL_STATE_ONLY } from './tokenizeString';");

// ---------- AttributedScopeStack: role memo ----------
rep(`	public getScopeNames(): string[] {
		return this.scopePath.getSegments();
	}`,
`	public getScopeNames(): string[] {
		return this.scopePath.getSegments();
	}

	// Fork: C1 role, classified once per interned node.
	private _hlRole = -1;

	public hlRole(): number {
		let r = this._hlRole;
		if (r < 0) {
			r = this._hlRole = classify(this.scopePath.getSegments());
		}
		return r;
	}`);

// ---------- StateStackImpl: ids, hash-consing, scanner cache, position access ----------
rep(`		this.depth = this.parent ? this.parent.depth + 1 : 1;
		this._enterPos = enterPos;
		this._anchorPos = anchorPos;
	}`,
`		this.depth = this.parent ? this.parent.depth + 1 : 1;
		this._enterPos = enterPos;
		this._anchorPos = anchorPos;
		this.hlId = ++hlNextStateId;
	}

	/** Fork: stable small id; hash-consing makes it one id per distinct state. */
	public readonly hlId: number;

	/** Fork: per-line scratch positions, restored when a record resumes mid-line (S3). */
	public hlSetPositions(enterPos: number, anchorPos: number): void {
		this._enterPos = enterPos;
		this._anchorPos = anchorPos;
	}

	public get hlRuleId(): number {
		return ruleIdToNumber(this.ruleId);
	}

	// Fork: compiled scanner per (\\A, \\G) variant; compileAG depends only on (rule, endRule, flags).
	private _hlSc: (CompiledRule | undefined)[] | undefined = undefined;
	private _hlScGrammar: unknown = undefined;

	public hlScanner(rule: Rule, grammar: IRuleRegistry & IOnigLib, allowA: boolean, allowG: boolean): CompiledRule {
		if (!HL_FRAME_SCANNER_CACHE) {
			return rule.compileAG(grammar, this.endRule, allowA, allowG);
		}
		const k = (allowA ? 2 : 0) + (allowG ? 1 : 0);
		let sc = this._hlSc;
		if (sc !== undefined && this._hlScGrammar === grammar) {
			const hit = sc[k];
			if (hit !== undefined) {
				return hit;
			}
		}
		const made = rule.compileAG(grammar, this.endRule, allowA, allowG);
		// A back-referenced end shares one pattern list whose scanners setSource disposes when the end changes.
		if (!(rule instanceof BeginEndRule && rule.endHasBackReferences)) {
			if (sc === undefined || this._hlScGrammar !== grammar) {
				sc = this._hlSc = [undefined, undefined, undefined, undefined];
				this._hlScGrammar = grammar;
			}
			sc[k] = made;
		}
		return made;
	}`);
rep(`	public push(
		ruleId: RuleId,
		enterPos: number,
		anchorPos: number,
		beginRuleCapturedEOL: boolean,
		endRule: string | null,
		nameScopesList: AttributedScopeStack | null,
		contentNameScopesList: AttributedScopeStack | null,
	): StateStackImpl {
		return new StateStackImpl(`,
`	// Fork: children by rule id; equal (parent, rule, EOL flag, endRule, scope lists) is one object.
	private _hlKids: Map<RuleId, StateStackImpl[]> | undefined = undefined;

	public push(
		ruleId: RuleId,
		enterPos: number,
		anchorPos: number,
		beginRuleCapturedEOL: boolean,
		endRule: string | null,
		nameScopesList: AttributedScopeStack | null,
		contentNameScopesList: AttributedScopeStack | null,
	): StateStackImpl {
		let kids = this._hlKids;
		if (kids === undefined) {
			kids = this._hlKids = new Map();
		}
		let list = kids.get(ruleId);
		if (list === undefined) {
			list = [];
			kids.set(ruleId, list);
		}
		for (let i = 0; i < list.length; i++) {
			const k = list[i];
			if (k.endRule === endRule && k.beginRuleCapturedEOL === beginRuleCapturedEOL && k.nameScopesList === nameScopesList && k.contentNameScopesList === contentNameScopesList) {
				// Positions are per-line scratch (reset each line, set on push), as in 9.3.2.
				k._enterPos = enterPos;
				k._anchorPos = anchorPos;
				return k;
			}
		}
		const made = new StateStackImpl(
			this,
			ruleId,
			enterPos,
			anchorPos,
			beginRuleCapturedEOL,
			endRule,
			nameScopesList,
			contentNameScopesList
		);
		list.push(made);
		return made;
	}

	public pushUninterned(
		ruleId: RuleId,
		enterPos: number,
		anchorPos: number,
		beginRuleCapturedEOL: boolean,
		endRule: string | null,
		nameScopesList: AttributedScopeStack | null,
		contentNameScopesList: AttributedScopeStack | null,
	): StateStackImpl {
		return new StateStackImpl(`);
rep(`		if (this.endRule === endRule) {
			return this;
		}
		return new StateStackImpl(
			this.parent,`,
`		if (this.endRule === endRule) {
			return this;
		}
		if (this.parent) {
			return this.parent.push(this.ruleId, this._enterPos, this._anchorPos, this.beginRuleCapturedEOL, endRule, this.nameScopesList, this.contentNameScopesList);
		}
		return new StateStackImpl(
			this.parent,`);
rep("export class StateStackImpl implements StateStack {", "let hlNextStateId = 0;\n\nexport class StateStackImpl implements StateStack {");

// ---------- LineTokens: role and state-only modes ----------
rep(`	constructor(
		emitBinaryTokens: boolean,
		lineText: string,
		tokenTypeOverrides: TokenTypeMatcher[],
		private readonly balancedBracketSelectors: BalancedBracketSelectors | null,
	) {
		this._emitBinaryTokens = emitBinaryTokens;`,
`	// Fork: HL_MODE_OBJECTS / BINARY / ROLES / STATE_ONLY. Roles go to the shared HL_RAW as [start, role] pairs.
	private readonly _hlMode: number;
	private _hlN = 0;

	constructor(
		emitBinaryTokens: boolean,
		lineText: string,
		tokenTypeOverrides: TokenTypeMatcher[],
		private readonly balancedBracketSelectors: BalancedBracketSelectors | null,
		mode: number = emitBinaryTokens ? HL_MODE_BINARY : HL_MODE_OBJECTS,
	) {
		this._hlMode = mode;
		this._emitBinaryTokens = emitBinaryTokens;`);
rep(`		if (this._lastTokenEndIndex >= endIndex) {
			return;
		}

		if (this._emitBinaryTokens) {`,
`		if (this._lastTokenEndIndex >= endIndex) {
			return;
		}

		if (this._hlMode >= HL_MODE_ROLES) {
			if (this._hlMode === HL_MODE_ROLES) {
				const k = this._hlN << 1;
				if (k + 2 > HL_RAW.buf.length) {
					const g = new Int32Array(HL_RAW.buf.length * 2);
					g.set(HL_RAW.buf);
					HL_RAW.buf = g;
				}
				HL_RAW.buf[k] = this._lastTokenEndIndex;
				HL_RAW.buf[k + 1] = scopesList === null ? 0 : scopesList.hlRole();
				this._hlN++;
			}
			this._lastTokenEndIndex = endIndex;
			return;
		}

		if (this._emitBinaryTokens) {`);
rep(`	public getResult(stack: StateStackImpl, lineLength: number): IToken[] {`,
`	/** Fork: raw role tokens produced so far ([start, role] pairs in HL_RAW) and the pending edge. */
	public get hlCount(): number { return this._hlN; }
	public get hlLastEnd(): number { return this._lastTokenEndIndex; }

	/** Fork: seeds a role-mode line with a recorded prefix (count pairs from src) before resuming mid-line. */
	public hlSeed(src: Int32Array, count: number, lastEnd: number): void {
		const need = count << 1;
		if (need > HL_RAW.buf.length) {
			let n = HL_RAW.buf.length;
			while (n < need) n *= 2;
			HL_RAW.buf = new Int32Array(n);
		}
		HL_RAW.buf.set(src.subarray(0, need), 0);
		this._hlN = count;
		this._lastTokenEndIndex = lastEnd;
	}

	/** Fork: appends shifted recorded tokens [from, to) of src (the converged suffix of an S3 splice). */
	public hlAppend(src: Int32Array, from: number, to: number, delta: number, lastEnd: number): void {
		const need = (this._hlN + to - from) << 1;
		if (need > HL_RAW.buf.length) {
			let n = HL_RAW.buf.length;
			while (n < need) n *= 2;
			const g = new Int32Array(n);
			g.set(HL_RAW.buf.subarray(0, this._hlN << 1));
			HL_RAW.buf = g;
		}
		const b = HL_RAW.buf;
		let o = this._hlN << 1;
		for (let i = from << 1, e = to << 1; i < e; i += 2) {
			b[o++] = src[i] + delta;
			b[o++] = src[i + 1];
		}
		this._hlN += to - from;
		this._lastTokenEndIndex = lastEnd;
	}

	/**
	 * Fork: getResult(), then classify and pack, without token objects. Drops the produced newline
	 * token; an empty result is one token from 0 with the stack's content scopes. A span ends at the next
	 * start or at the text length; zero-length spans are skipped, equal adjacent roles merge, role 0 is not
	 * emitted. Lines of WIDE_LINE_THRESHOLD code units or more use [start, length, role] triples.
	 */
	public hlPackInto(stack: StateStackImpl, lineLength: number, sink: HlPackSink): void {
		const raw = HL_RAW.buf;
		let n = this._hlN;
		if (n > 0 && raw[(n - 1) << 1] === lineLength - 1) {
			n--;
		}
		const textLength = lineLength - 1;
		const wide = textLength >= HL_WIDE_LINE_THRESHOLD;
		sink.wide = wide;
		let buf = sink.buf;
		let o = sink.n;
		if (n === 0) {
			const scopes = stack.contentNameScopesList;
			const role = scopes === null ? 0 : scopes.hlRole();
			if (role !== 0 && textLength > 0) {
				if (o + 3 > buf.length) buf = sink.buf = hlGrow(buf, o + 3);
				buf[o++] = 0;
				if (wide) { buf[o++] = textLength; buf[o++] = role; } else buf[o++] = (textLength << 8) | role;
			}
			sink.n = o;
			return;
		}
		let curRole = 0, curStart = 0, curEnd = 0;
		for (let k = 0; k <= n; k++) {
			let start = 0, end = 0, role = -1;
			if (k < n) {
				start = raw[k << 1];
				end = k + 1 < n ? raw[(k + 1) << 1] : textLength;
				if (end > textLength) end = textLength;
				if (end <= start) continue;
				role = raw[(k << 1) + 1];
				if (role === curRole && start === curEnd) { curEnd = end; continue; }
			}
			if (curRole !== 0 && curEnd > curStart) {
				if (o + 3 > buf.length) buf = sink.buf = hlGrow(buf, o + 3);
				buf[o++] = curStart;
				if (wide) { buf[o++] = curEnd - curStart; buf[o++] = curRole; } else buf[o++] = ((curEnd - curStart) << 8) | curRole;
			}
			curRole = role; curStart = start; curEnd = end;
		}
		sink.n = o;
	}

	public getResult(stack: StateStackImpl, lineLength: number): IToken[] {`);
// ---------- module-level fork declarations ----------
rep("export class LineTokens {",
`/** Fork token modes of LineTokens and Grammar._tokenize. */
export const HL_MODE_OBJECTS = 0;
export const HL_MODE_BINARY = 1;
export const HL_MODE_ROLES = 2;
export const HL_MODE_STATE_ONLY = 3;
export const HL_WIDE_LINE_THRESHOLD = 1 << 24;

/** Fork: shared scratch for role-mode tokens of the line being tokenized (single-threaded, not re-entrant across lines). */
export const HL_RAW: { buf: Int32Array } = { buf: new Int32Array(2048) };

/** Fork: caller-owned output; buf may be replaced by a larger copy. */
export interface HlPackSink { buf: Uint32Array; n: number; wide: boolean }

function hlGrow(buf: Uint32Array, need: number): Uint32Array {
	let n = Math.max(16, buf.length * 2);
	while (n < need) n *= 2;
	const g = new Uint32Array(n);
	g.set(buf);
	return g;
}

export class LineTokens {`);
writeFileSync(f, s);
console.log("grammar.ts ok");
{
	// _createRoot runs outside _tokenize's narrowing of _rootId.
	let t = readFileSync(f, "utf8");
	if (t.split("this.getRule(this._rootId)").length !== 2) throw new Error("root rule lookup not found once");
	t = t.replace("this.getRule(this._rootId)", "this.getRule(this._rootId as unknown as RuleId)");
	writeFileSync(f, t);
}
