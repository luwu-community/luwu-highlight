// Unit checks of the engine's document order and its per-request switches, on TM's grammar of the target:
// a document with a viewport goes first in background work, one with an empty viewport after every other, and the
// guess switch folded into an edit or a viewport request acts like a guess request. Also: a document opened at its
// end settles only once the lines above, first sent as states only, have their spans (the paint cache needs them).
//   bun test/units.ts
import { SpanStore } from "../src/client.ts";
import { DocumentEngine } from "../src/engine.ts";
import type { EngineReply } from "../src/protocol.ts";
import { engineGrammar } from "./env.ts";

const failures: string[] = [];
const check = (cond: boolean, what: string) => { if (!cond) failures.push(what); };

const grammar = await engineGrammar("tm");
const replies: EngineReply[] = [];
const engine = new DocumentEngine(grammar, { sink: r => replies.push(r), postTask: null, visibleBudgetMs: 1e9 });
const text = Array.from({ length: 400 }, (_, i) => `local v${i} = ${i} -- line ${i}`).join("\n");
const order = () => [...engine.documentOrder];

engine.handle({ t: "open", docId: 1, version: 0, text, vpFrom: 0, vpTo: 40 });
engine.handle({ t: "open", docId: 2, version: 0, text, vpFrom: 0, vpTo: 40 });
check(order().join() === "2,1", `the latest document with a viewport goes first: ${order()}`);
engine.handle({ t: "open", docId: 3, version: 0, text, vpFrom: 0, vpTo: 0 });
check(order().join() === "2,1,3", `a document nobody looks at goes last: ${order()}`);
engine.handle({ t: "viewport", docId: 1, version: 0, vpFrom: 10, vpTo: 50 });
check(order().join() === "1,2,3", `a viewport request moves its document first: ${order()}`);
engine.handle({ t: "edit", docId: 2, version: 1, changes: [{ from: 0, oldTo: 1, lines: ["local edited = true"] }], vpFrom: 0, vpTo: 0 });
check(order().join() === "1,3,2", `an edit that empties the viewport moves its document last: ${order()}`);
const before = replies.length;
engine.handle({ t: "open", docId: 4, version: 0, text, vpFrom: 0, vpTo: 0 });
check(!replies.slice(before).some(r => r.t === "batch" && r.docId === 4 && r.kind === "visible"), "a document with an empty viewport got a visible batch");

// Guess folded into edit and viewport: provisional batches stop and resume as with a guess request.
const far = { vpFrom: 300, vpTo: 340 };
const provisionalAfter = (run: () => void): boolean => {
  const mark = replies.length;
  run();
  return replies.slice(mark).some(r => r.t === "batch" && r.docId === 5 && r.kind === "provisional");
};
engine.handle({ t: "open", docId: 5, version: 0, text, vpFrom: 0, vpTo: 1, guess: true });
check(provisionalAfter(() => engine.handle({ t: "viewport", docId: 5, version: 0, ...far })), "control: a far viewport with guess on gives a provisional batch");
engine.handle({ t: "open", docId: 5, version: 0, text, vpFrom: 0, vpTo: 1, guess: true });
check(!provisionalAfter(() => engine.handle({ t: "viewport", docId: 5, version: 0, ...far, guess: false })), "guess false on a viewport request still gave a provisional batch");
engine.handle({ t: "open", docId: 5, version: 0, text, vpFrom: 0, vpTo: 1, guess: true });
check(!provisionalAfter(() => engine.handle({ t: "edit", docId: 5, version: 1, changes: [{ from: 0, oldTo: 1, lines: ["local first = 1"] }], ...far, guess: false })), "guess false on an edit request still gave a provisional batch");
engine.handle({ t: "open", docId: 5, version: 0, text, vpFrom: 0, vpTo: 1, guess: false });
check(provisionalAfter(() => engine.handle({ t: "viewport", docId: 5, version: 0, ...far, guess: true })), "guess true on a viewport request gave no provisional batch");

// Opened at its end with page states wanted: the lines above go first as states only, then get spans before settled.
{
  const lines = 2000, store = new SpanStore(lines, 0);
  let statesOnly = 0, weakAtSettled = -1;
  const bottom = new DocumentEngine(grammar, {
    sink: (r) => {
      if (r.t === "batch") { if (r.statesOnly) statesOnly += r.lineCount; store.applyBatch(r); }
      else if (r.t === "settled") { store.settle(r.version); weakAtSettled = store.weakLines(); }
    },
    postTask: null,
  });
  const long = Array.from({ length: lines }, (_, i) => (i % 25 === 0 ? "--[[ a" : i % 25 === 1 ? "b ]]" : `local v${i} = "s${i}" -- c`)).join("\n");
  bottom.handle({ t: "open", docId: 1, version: 0, text: long, vpFrom: lines - 40, vpTo: lines, wantStates: true });
  for (let i = 0; i < 10_000 && bottom.runSlice(performance.now() + 20); i++);
  check(statesOnly > 0, "control: a document opened at its end sent no states-only lines");
  check(weakAtSettled === 0, `a document opened at its end settled with ${weakAtSettled} lines lacking spans`);
}

if (failures.length > 0) { for (const f of failures) console.log(`FAIL ${f}`); console.log(`ENGINE UNITS FAILED (${failures.length})`); process.exit(1); }
console.log("ENGINE UNITS OK");
