// packages/textmate: vscode-textmate 9.3.2 (vendored, MIT) with the fork's interpreter edits, the C1 role
// classifier, C2 packed output and the C3 grammar API. Only what the Luwu path uses is exported.
// src/core.ts is the same interpreter without intra-line incremental lexing and fast-forward.
import type { Grammar, StateStackImpl } from "../vendor/vscode-textmate/src/grammar/grammar";
import type { FastForward, IdLine, IGrammar, LineEdit, LineRecord, RecordedLine, RegistryOptions, ScopeTable as ScopeTableShape, StateStack } from "./api";
import { HlGrammarCore, RegistryBase, SINK, takeSink } from "./grammar";
import { editLine, LineRecordImpl, recordLine } from "./incremental";
import { ScopeTableImpl } from "./scopeTable";
import { fastForwardTriggers } from "./triggers";

export type * from "./api";
export { WIDE_LINE_THRESHOLD } from "./api";
export { ROLE_CLASSIFIER_VERSION, ROLE_NAMES, classify } from "./roles";
export { HL_FEATURES } from "./features";
export { INITIAL } from "./grammar";
export { supplyGrammars } from "./supply";

class HlGrammar extends HlGrammarCore implements IGrammar {
	tokenizeLineRecorded(lineText: string, prevState: StateStack | null): RecordedLine {
		SINK.n = 0;
		const record = recordLine(this._g, lineText, prevState, SINK);
		const { pairs, wide } = takeSink();
		return { pairs, wide, endState: record.endState, record };
	}

	retokenizeLineEdited(record: LineRecord, newLine: string, edit: LineEdit): RecordedLine {
		if (!(record instanceof LineRecordImpl) || record.grammar !== this._g) throw new Error("HL_FOREIGN_RECORD");
		SINK.n = 0;
		const next = editLine(record, newLine, edit, SINK);
		const { pairs, wide } = takeSink();
		return { pairs, wide, endState: next.endState, record: next };
	}

	fastForwardTriggers(state: StateStack): FastForward | null {
		return fastForwardTriggers(this._g, state as unknown as StateStackImpl);
	}

	tokenizeLineIds(lineText: string, prevState: StateStack | null, table: ScopeTableShape): IdLine {
		if (!(table instanceof ScopeTableImpl)) throw new Error("HL_FOREIGN_TABLE: tokenizeLineIds takes a table made by new ScopeTable()");
		const r = this._g.tokenizeLineScopeIds(lineText, prevState as unknown as StateStackImpl | null, (scopes) => (scopes === null ? -1 : table.idOf(scopes.scopePath)));
		return { tokens: r.ids, endState: r.endState as unknown as StateStack };
	}
}

/** A table of scope paths for tokenizeLineIds; a caller keeps one per run, so equal paths keep one id. */
export const ScopeTable: new () => ScopeTableShape = ScopeTableImpl;
export type ScopeTable = ScopeTableShape;

export class Registry extends RegistryBase<IGrammar> {
	constructor(options: RegistryOptions) {
		super(options, (g: Grammar) => new HlGrammar(g));
	}
}
