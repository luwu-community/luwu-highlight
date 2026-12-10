// PageGrammar over TM's C3 grammar, through ENG's adapter: TM hash-conses states and its deserializeState
// returns the receiving realm's own state, so the page engine's convergence check is a state identity check.
import { pageGrammarFromEngine, type PageGrammar } from "@luwu/highlight-engine/page";
import { adaptTextmateGrammar } from "@luwu/highlight-engine/textmateAdapter";

/** The slice of TM's IGrammar the page engine uses. */
export interface TmPageGrammarLike {
  tokenizeLinePacked(line: string, state: never): { pairs: Uint32Array; endState: object; wide?: boolean };
  tokenizeLineStateOnly(line: string, state: never): object;
  stateId(state: never): number;
  deserializeState(data: unknown): object;
  serializeState(state: never): unknown;
  readonly roleClassifierVersion: string;
}

export function pageGrammarFromTm(g: TmPageGrammarLike, INITIAL: object): PageGrammar {
  return pageGrammarFromEngine(adaptTextmateGrammar(g, INITIAL));
}
