// Depth edits, stacked on included: a nested line keeps memory linear in its depth, and a token's scope list can be
// read as one id. Exact string replacements with match counts.
//
// Usage: node patch-depth.mjs <vendor src dir>
//
// A scope path's role is worked out from its parent's and kept as one number, so the packed path never builds a
// path's list. The list cache (Lean e4) is kept only on paths of HL_SEGMENTS_KEPT scopes or fewer; deeper, each call
// builds a fresh frozen list. IDS mode stores, per token, the id a caller's function gives its scope list, in the same
// [start, value] pairs as roles, with tokenizeLine's own rules for the newline token and an empty line.
import { readFileSync, writeFileSync } from "node:fs";

const [dir] = process.argv.slice(2);
if (!dir) throw new Error("usage: node patch-depth.mjs <srcDir>");

const SEGMENTS_E4 = `	// Lean e4: shared by every token with this path (IToken.scopes), so frozen.
	private _segments: ScopeName[] | undefined = undefined;

	public getSegments(): ScopeName[] {
		let segments = this._segments;
		if (segments === undefined) {
			segments = this._segments = Object.freeze(this._computeSegments()) as ScopeName[];
		}
		return segments;
	}
`;

const SEGMENTS_DEPTH = `	// Lean e4: shared by every token with this path (IToken.scopes), so frozen. Depth: kept only on a path of
	// HL_SEGMENTS_KEPT scopes or fewer; a deeper path builds a fresh frozen list at each call.
	private _segments: ScopeName[] | undefined = undefined;

	public getSegments(): ScopeName[] {
		let segments = this._segments;
		if (segments === undefined) {
			segments = Object.freeze(this._computeSegments()) as ScopeName[];
			if (segments.length <= HL_SEGMENTS_KEPT) {
				this._segments = segments;
			}
		}
		return segments;
	}

	// Depth: the C1 role of this path, worked out from its parent's and kept as one number, so no path needs its list.
	private _hlRole = -1;

	public hlRole(): number {
		let r = this._hlRole;
		if (r >= 0) {
			return r;
		}
		// Climb to the nearest path whose role is known or set by its own scope, the root counting as no role; the
		// paths passed on the way have no role of their own, so they take that one.
		let top: ScopeStack = this;
		for (;;) {
			r = top._hlRole;
			if (r >= 0) {
				break;
			}
			if (top.parent === null) {
				r = 0;
				break;
			}
			r = roleOfScope(top.scopeName);
			if (r >= 0) {
				break;
			}
			top = top.parent;
		}
		for (let item: ScopeStack = this; item !== top; item = item.parent!) {
			item._hlRole = r;
		}
		top._hlRole = r;
		return r;
	}
`;

const ROLE_CLASSIFY = `	// Fork: C1 role, classified once per interned node.
	private _hlRole = -1;

	public hlRole(): number {
		let r = this._hlRole;
		if (r < 0) {
			r = this._hlRole = classify(this.scopePath.getSegments());
		}
		return r;
	}
`;

const ROLE_FROM_PATH = `	// Fork: C1 role, read once per interned node from its scope path, which works it out without the path's list.
	private _hlRole = -1;

	public hlRole(): number {
		let r = this._hlRole;
		if (r < 0) {
			r = this._hlRole = this.scopePath.hlRole();
		}
		return r;
	}
`;

const STORE_ROLE = `			if (this._hlMode === HL_MODE_ROLES) {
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
`;

const STORE_ROLE_OR_ID = `			if (this._hlMode !== HL_MODE_STATE_ONLY) {
				const k = this._hlN << 1;
				if (k + 2 > HL_RAW.buf.length) {
					const g = new Int32Array(HL_RAW.buf.length * 2);
					g.set(HL_RAW.buf);
					HL_RAW.buf = g;
				}
				HL_RAW.buf[k] = this._lastTokenEndIndex;
				const idOf = this._hlIdOf;
				HL_RAW.buf[k + 1] = idOf === null ? (scopesList === null ? 0 : scopesList.hlRole()) : idOf(scopesList);
				this._hlN++;
			}
`;

const SCOPE_IDS = `
	/** Depth: tokenizeLine's tokens as [startIndex, idOf(scopes)] pairs, and the end state, without building scope lists. */
	public tokenizeLineScopeIds(lineText: string, prevState: StateStackImpl | null, idOf: HlScopeIdOf): { ids: Int32Array; endState: StateStackImpl } {
		const r = this._tokenize(lineText, prevState, HL_MODE_IDS, 0, idOf);
		return { ids: r.lineTokens.hlIdsResult(r.ruleStack, r.lineLength), endState: r.ruleStack };
	}
`;

const IDS_RESULT = `	/** Depth: getResult() for IDS mode, on the [start, id] pairs in HL_RAW: the same newline drop and empty-line token. */
	public hlIdsResult(stack: StateStackImpl, lineLength: number): Int32Array {
		if (this._hlN > 0 && HL_RAW.buf[(this._hlN - 1) << 1] === lineLength - 1) {
			// pop produced token for newline
			this._hlN--;
		}

		if (this._hlN === 0) {
			this._lastTokenEndIndex = -1;
			this.produce(stack, lineLength);
			HL_RAW.buf[0] = 0;
		}

		return HL_RAW.buf.slice(0, this._hlN << 1);
	}

	public getResult(stack: StateStackImpl, lineLength: number): IToken[] {`;

const edits = [
	["theme.ts", "import { CachedFn, isValidHexColor, OrMask, strArrCmp, strcmp } from './utils';\n",
		"import { CachedFn, isValidHexColor, OrMask, strArrCmp, strcmp } from './utils';\nimport { roleOfScope } from './localDeps';\n", 1],
	["theme.ts", "export class ScopeStack {\n",
		"/** Depth: past this many scopes a path keeps no list, which would make a nested line's memory grow with its depth squared. */\nexport const HL_SEGMENTS_KEPT = 256;\n\nexport class ScopeStack {\n", 1],
	["theme.ts", SEGMENTS_E4, SEGMENTS_DEPTH, 1],
	["localDeps.ts", "export { classify } from '../../../src/roles';\n", "export { roleOfScope } from '../../../src/roles';\n", 1],
	["grammar/grammar.ts", "import { classify, HL_FRAME_SCANNER_CACHE } from '../localDeps';\n", "import { HL_FRAME_SCANNER_CACHE } from '../localDeps';\n", 1],
	["grammar/grammar.ts", ROLE_CLASSIFY, ROLE_FROM_PATH, 1],
	["grammar/grammar.ts", "export const HL_MODE_STATE_ONLY = 3;\n",
		"export const HL_MODE_STATE_ONLY = 3;\n/** Depth: [start, id] pairs, the id given by the caller's HlScopeIdOf for each token's scopes. */\nexport const HL_MODE_IDS = 4;\nexport type HlScopeIdOf = (scopes: AttributedScopeStack | null) => number;\n", 1],
	["grammar/grammar.ts", "	// Fork: HL_MODE_OBJECTS / BINARY / ROLES / STATE_ONLY. Roles go to the shared HL_RAW as [start, role] pairs.\n",
		"	// Fork: HL_MODE_OBJECTS / BINARY / ROLES / STATE_ONLY / IDS. Roles, or the ids _hlIdOf gives, go to the shared HL_RAW as\n	// [start, value] pairs.\n", 1],
	["grammar/grammar.ts", "		mode: number = emitBinaryTokens ? HL_MODE_BINARY : HL_MODE_OBJECTS,\n	) {\n",
		"		mode: number = emitBinaryTokens ? HL_MODE_BINARY : HL_MODE_OBJECTS,\n		private readonly _hlIdOf: HlScopeIdOf | null = null,\n	) {\n", 1],
	["grammar/grammar.ts", STORE_ROLE, STORE_ROLE_OR_ID, 1],
	["grammar/grammar.ts", "		mode: number,\n		timeLimit: number\n	): {\n", "		mode: number,\n		timeLimit: number,\n		idOf: HlScopeIdOf | null = null\n	): {\n", 1],
	["grammar/grammar.ts", "			this.balancedBracketSelectors,\n			mode\n		);\n", "			this.balancedBracketSelectors,\n			mode,\n			idOf\n		);\n", 1],
	["grammar/grammar.ts", "		return this._tokenize(lineText, prevState, HL_MODE_STATE_ONLY, 0).ruleStack;\n	}\n",
		"		return this._tokenize(lineText, prevState, HL_MODE_STATE_ONLY, 0).ruleStack;\n	}\n" + SCOPE_IDS, 1],
	["grammar/grammar.ts", "	public getResult(stack: StateStackImpl, lineLength: number): IToken[] {", IDS_RESULT, 1],
];

const cache = new Map();
const get = (f) => { if (!cache.has(f)) cache.set(f, readFileSync(`${dir}/${f}`, "utf8").replace(/\r\n/g, "\n")); return cache.get(f); };
for (const [f, find, rep, n] of edits) {
	const parts = get(f).split(find);
	if (parts.length - 1 !== n) throw new Error(`depth ${f}: expected ${n} matches, found ${parts.length - 1}: ${find.slice(0, 80)}`);
	cache.set(f, parts.join(rep));
}
for (const [f, s] of cache) writeFileSync(`${dir}/${f}`, s);
console.log(`applied depth edits to ${dir}`);
