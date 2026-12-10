// Exactness at depth, a textmate gate on the json and jsonc targets, with no oracle at run time (decided by the
// coordinator, 2026-11-15). On a line of nested brackets, every token keeps the role the oracle gives the same token at
// depth 3, and the line's end state is the root frame, then, unit by unit, the frames the oracle opens at depth 3:
// each token's scopes are the token's before it plus the same frame. Frames are compared one by one through
// support's framesOf, never as a token's whole scope list, so the cost stays linear in the depth. A frame is its scope
// segments and end rule; a rule id is the compiled grammar's index, which neither the oracle nor the spec gives.
// The cases are recorded.ts's: synthetic lines to 5001 brackets, and the three deep corpus files, each in a process of
// its own. A line whose tokenizing adds more than HEAP_BUDGET to the heap is held back and fails as held back: the
// memory hazard the depth-memory gate names.
// Usage: bun tools/depth/exact.ts   Prints one JSON line; exit 1 on any failure.
import { fileURLToPath } from "node:url";
import { ROLE_CLASSIFIER_VERSION, type IGrammar, type PackedLine } from "../../src/index.ts";
import { TARGET } from "../../../../tools/shared/targets.ts";
import { CASES, RECORDED_CLASSIFIER, framesDiffer, lineOf, recordingFor, rolesDiffer } from "./recorded.ts";
import { freshGrammar, runCases, settledHeap } from "./support.ts";

const HEAP_BUDGET = 2 ** 30;
const SLICE_MS = 20;

const out = { gate: "depth-exact", target: TARGET.name, runtime: `bun ${Bun.version}`, started: new Date().toISOString() };
const recording = recordingFor(TARGET.scope);
if (recording === null) {
	console.log(JSON.stringify({ ...out, skipped: "this target's grammars open no named frame per bracket; depth-memory covers it" }));
	process.exit(0);
}

/** The line tokenized in slices, or the heap it had added since startHeap when that passed HEAP_BUDGET. */
function tokenize(grammar: IGrammar, line: string, startHeap: number): PackedLine | { readonly heldBackAt: number } {
	const job = grammar.tokenizeLineSliced(line, null);
	for (;;) {
		if (job.step(performance.now() + SLICE_MS)) return job.result();
		const added = process.memoryUsage().heapUsed - startHeap;
		if (added > HEAP_BUDGET) {
			job.cancel();
			return { heldBackAt: added };
		}
	}
}

const mib = (bytes: number) => `${Math.round(bytes / 2 ** 20)} MiB`;
const caseName = (i: number) => `${CASES[i]!.name} (${CASES[i]!.brackets} deep)`;
const { rows, failures } = await runCases(fileURLToPath(import.meta.url), CASES.length, caseName, async (i) => {
	const c = CASES[i]!;
	const line = lineOf(c);
	const grammar = await freshGrammar();
	const startHeap = settledHeap();
	const t0 = performance.now();
	const packed = tokenize(grammar, line, startHeap);
	const ms = Math.round(performance.now() - t0);
	const row = { case: c.name, brackets: c.brackets, ms };
	if ("heldBackAt" in packed)
		return {
			row: { ...row, heldBackAt: mib(packed.heldBackAt) },
			failure: `${caseName(i)}: held back, the line had added ${mib(packed.heldBackAt)} to the heap after ${ms} ms of tokenizing, past the ${mib(HEAP_BUDGET)} budget`,
		};
	const wrong = rolesDiffer(recording, c, packed) ?? framesDiffer(recording, c, grammar, packed);
	return {
		row: { ...row, ok: wrong === null, added: mib(process.memoryUsage().heapUsed - startHeap) },
		...(wrong === null ? {} : { failure: `${caseName(i)}: ${wrong}` }),
	};
});
if (ROLE_CLASSIFIER_VERSION !== RECORDED_CLASSIFIER)
	failures.unshift(`the roles were recorded under the classifier "${RECORDED_CLASSIFIER}", and it is now "${ROLE_CLASSIFIER_VERSION}": record them again`);
console.log(JSON.stringify({ ...out, rows, ...(failures.length > 0 ? { failures } : {}) }));
process.exit(failures.length > 0 ? 1 : 0);
