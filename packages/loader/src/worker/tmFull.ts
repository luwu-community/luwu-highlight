// Lazy chunk: TM's full interpreter (S3 recorded and edited tokenize, N1 fast-forward triggers) for a grammar the
// worker built with TM's `core` entry, loaded after first paint. It mirrors packages/textmate/src/index.ts's
// HlGrammar. tools/build.ts resolves every vendor import of incremental.ts and triggers.ts to the entry's own
// module instances (src/worker/generated/tmVendor.ts, read from globalThis.__hlTmVendor), so the classes,
// interned states and interpreter hooks are the entry's, never a second copy.
import type { FastForward, LineEdit, LineRecord, RecordedLine, StateStack } from "@luwu/highlight-textmate/api";
import { editLine, LineRecordImpl, recordLine } from "@luwu/highlight-textmate/incremental";
import { fastForwardTriggers } from "@luwu/highlight-textmate/triggers";
// ENG's warm-up text rides here too: the entry's engine reads it from globalThis.__hlWarmText (tools/build.ts).
export { warmText } from "@luwu/highlight-engine/warmText";

type Grammar = Parameters<typeof recordLine>[0];
type Sink = Parameters<typeof recordLine>[3];

export interface FullMethods {
  tokenizeLineRecorded(line: string, state: StateStack | null): RecordedLine;
  retokenizeLineEdited(record: LineRecord, newLine: string, edit: LineEdit): RecordedLine;
  fastForwardTriggers(state: StateStack): FastForward | null;
}

/** The full C3 methods for a core grammar object (TM's HlGrammarCore, whose vendor grammar is `_g`). */
export function upgradeGrammar(grammar: object): FullMethods {
  const g = (grammar as { _g: Grammar })._g;
  const sink: Sink = { buf: new Uint32Array(4096), n: 0, wide: false };
  const take = () => { const pairs = sink.buf.slice(0, sink.n); const wide = sink.wide; sink.n = 0; return { pairs, wide }; };
  return {
    tokenizeLineRecorded(line, state) {
      sink.n = 0;
      const record = recordLine(g, line, state, sink);
      return { ...take(), endState: record.endState, record };
    },
    retokenizeLineEdited(record, newLine, edit) {
      if (!(record instanceof LineRecordImpl) || record.grammar !== g) throw new Error("HL_FOREIGN_RECORD");
      sink.n = 0;
      const next = editLine(record, newLine, edit, sink);
      return { ...take(), endState: next.endState, record: next };
    },
    fastForwardTriggers: state => fastForwardTriggers(g, state as Parameters<typeof fastForwardTriggers>[1]),
  };
}
