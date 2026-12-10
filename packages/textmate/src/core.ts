// The minimal entry: the same interpreter, packed output, state-only mode and hash-consed states as
// index.ts, without intra-line incremental lexing, fast-forward or the read-bound analysis (reach.ts).
import type { Grammar } from "../vendor/vscode-textmate/src/grammar/grammar";
import type { IGrammarCore, RegistryOptions } from "./api";
import { HlGrammarCore, RegistryBase } from "./grammar";

export type * from "./api";
export { WIDE_LINE_THRESHOLD } from "./api";
export { ROLE_CLASSIFIER_VERSION, ROLE_NAMES, classify } from "./roles";
export { HL_FEATURES } from "./features";
export { INITIAL } from "./grammar";
export { supplyGrammars } from "./supply";

export class Registry extends RegistryBase<IGrammarCore> {
	constructor(options: RegistryOptions) {
		super(options, (g: Grammar) => new HlGrammarCore(g));
	}
}
