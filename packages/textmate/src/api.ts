// Public types of packages/textmate: roles (C1), packed spans (C2) and the grammar API (C3).
// ENG and ED code against this file; the implementation lives in index.ts.

/** Opaque, hash-consed tokenizer state. Equal states are `===` within one registry and theme. */
export interface StateStack {
	readonly _stackElementBrand: void;
	readonly depth: number;
	clone(): StateStack;
	equals(other: StateStack): boolean;
}

/**
 * vscode-textmate token, unchanged semantics. `scopes` arrays are frozen, and shared by every token with the same path
 * up to 256 scopes deep; a deeper path's array is built at each call, so a nested line keeps no list per level.
 */
export interface IToken {
	startIndex: number;
	readonly endIndex: number;
	readonly scopes: readonly string[];
}

export interface ITokenizeLineResult {
	readonly tokens: IToken[];
	readonly ruleStack: StateStack;
	readonly stoppedEarly: boolean;
}

/**
 * C2 packed spans of one line. Narrow layout (`wide === false`): pairs
 * `[start, (length << 8) | role]`. Wide layout (`wide === true`, only when the
 * line is at least WIDE_LINE_THRESHOLD code units): triples `[start, length, role]`.
 * Only spans with a non-zero role are emitted; equal adjacent roles are merged.
 */
export interface PackedLine {
	readonly pairs: Uint32Array;
	readonly wide: boolean;
	readonly endState: StateStack;
}

/** Opaque per-line record for intra-line incremental lexing (S3). Owned by the grammar that made it. */
export interface LineRecord {
	readonly line: string;
	readonly entering: StateStack;
	readonly endState: StateStack;
}

export interface RecordedLine extends PackedLine {
	readonly record: LineRecord;
}

/** One replaced range in UTF-16 code units of the old line: [start, oldEnd) became [start, newEnd) in the new line. */
export interface LineEdit {
	readonly start: number;
	readonly oldEnd: number;
	readonly newEnd: number;
}

export interface FastForward {
	/** UTF-16 code units whose presence could make the line anything other than one token with an unchanged state. */
	readonly triggers: ReadonlySet<number>;
	/** Extension: C1 role of the single token a trigger-free line produces (0 = default, emit nothing). */
	readonly role: number;
	/** Extension: true when `line` contains any trigger code unit (same answer as scanning against `triggers`). */
	lineHasTrigger(line: string): boolean;
}

/** The interpreter without intra-line incremental lexing or fast-forward (the "core" entry). */
export interface IGrammarCore {
	tokenizeLine(lineText: string, prevState: StateStack | null, timeLimit?: number): ITokenizeLineResult;
	/** C2 packed role spans plus the end state. Exactly tokenizeLine + classify + pack. */
	tokenizeLinePacked(lineText: string, prevState: StateStack | null): PackedLine;
	/** Extension: appends the line's spans to a caller-owned batch buffer from sink.n (sink.buf may be replaced by a larger copy). */
	tokenizeLinePackedInto(lineText: string, prevState: StateStack | null, sink: PackSink): StateStack;
	/** End state only: the same state transitions as tokenizeLine, no tokens (captures are skipped, so retokenized captures make fewer scanner calls). */
	tokenizeLineStateOnly(lineText: string, prevState: StateStack | null): StateStack;
	/** Stable small integer per distinct state (hash-consed, so one id per equal state); INITIAL is 0, others start at 2. */
	stateId(state: StateStack): number;
	readonly roleClassifierVersion: string;
	/** Extension (ENG): resumable tokenizeLinePacked for exact time slicing inside one huge line. */
	tokenizeLineSliced(lineText: string, prevState: StateStack | null): LineJob;
	/** Extension (ENG): the public frames of a state, structured-clone safe; null for INITIAL. */
	serializeState(state: StateStack): unknown;
	/** Extension (ENG): inverse of serializeState for the same grammar in another realm; returns the hash-consed (===) state when the theme matches. */
	deserializeState(data: unknown): StateStack;
}

/** A resumable whole-line tokenization. */
export interface LineJob {
	/** Runs until done or until performance.now() reaches deadline (checked every 32 iterations); true when done. */
	step(deadline: number): boolean;
	/** The finished result, equal to tokenizeLinePacked; only after step returned true. */
	result(): PackedLine;
	/** Releases the line string when a job is abandoned before it finishes. */
	cancel(): void;
}

/** A caller-owned packed batch buffer: spans are appended at n; wide is set for the last line appended. */
export interface PackSink { buf: Uint32Array; n: number; wide: boolean }

/**
 * Scope paths as small integers, for the frame-reference API: one id per distinct path, given in the order first seen,
 * so a token's whole scope list is one id and a walk up its parents.
 */
export interface ScopeTable {
	/** Ids given so far; every id is below it. */
	readonly size: number;
	/** The id of the path one scope shorter, or -1 for a path of one scope; throws HL_SCOPE_ID for an id not given. */
	parent(id: number): number;
	/** The path's last scope; throws HL_SCOPE_ID for an id not given. */
	scopeName(id: number): string;
}

/** tokenizeLine's tokens as ids: two numbers a token, its startIndex and the id of its scope list (-1 for none). */
export interface IdLine {
	readonly tokens: Int32Array;
	readonly endState: StateStack;
}

export interface IGrammar extends IGrammarCore {
	/** Like tokenizeLinePacked, also returning a record that retokenizeLineEdited can reuse. */
	tokenizeLineRecorded(lineText: string, prevState: StateStack | null): RecordedLine;
	/** Exactly equal to tokenizeLineRecorded(newLine, record.entering); reuses the record where that is provably exact. */
	retokenizeLineEdited(record: LineRecord, newLine: string, edit: LineEdit): RecordedLine;
	/** Null when the state cannot fast-forward. Derived from the compiled scanners of the state's rule. */
	fastForwardTriggers(state: StateStack): FastForward | null;
	/** tokenizeLine's tokens with each scope list as one id in `table`, in time and memory linear in the line's depth. */
	tokenizeLineIds(lineText: string, prevState: StateStack | null, table: ScopeTable): IdLine;
}

export interface IRawTheme {
	readonly name?: string;
	readonly settings: readonly { readonly scope?: string | readonly string[]; readonly settings: Record<string, unknown> }[];
}

export interface IOnigCaptureIndex { start: number; end: number; length: number }
export interface IOnigMatch { index: number; captureIndices: IOnigCaptureIndex[] }
export interface OnigScanner { findNextMatchSync(string: string | OnigString, startPosition: number, options: number): IOnigMatch | null; dispose?(): void }
export interface OnigString { readonly content: string; dispose?(): void }
export interface IOnigLib {
	createOnigScanner(sources: string[]): OnigScanner;
	createOnigString(str: string): OnigString;
}

export interface RegistryOptions {
	onigLib: Promise<IOnigLib>;
	theme?: IRawTheme;
	colorMap?: string[];
	/**
	 * Asked for the initial scope and for every scope its grammars include, as the release asks. A grammar arrives
	 * as parsed JSON (asset G); no plist or location parser is shipped. An included scope that is not supplied
	 * throws VTM_LEAN_EXTERNAL_GRAMMAR at the first tokenize. `supplyGrammars` builds this from a list.
	 */
	loadGrammar(scopeName: string): Promise<unknown | undefined | null>;
}

export interface IRegistry<G extends IGrammarCore = IGrammar> {
	loadGrammar(initialScopeName: string): Promise<G | null>;
	setTheme(theme: IRawTheme, colorMap?: string[]): void;
	getColorMap(): string[];
	dispose(): void;
}

/** Lines at least this long use the wide packed layout. */
export const WIDE_LINE_THRESHOLD = 1 << 24;
