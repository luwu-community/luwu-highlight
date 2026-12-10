// Exactness at depth, token by token, a textmate gate on the json and jsonc targets (decided by the coordinator,
// 2026-11-15). On a nested line, each token's scope list is the frames open at it plus its own scopes, as recorded from
// the oracle at depth 3. tokenizeLineIds gives each list as one id in a ScopeTable, and recorded.ts's chainDiffers
// walks ids and parents as integers, never building a list, so the cost stays linear in the depth. depth-exact checks
// each token's role and the line's end state; this gate checks each token's whole scope list, which tokenizeLine can
// give only as one list per token, each as long as the depth. The API's shape is the builder's proposal (2026-11-15)
// until HL's docs carry it, and the gate fails until it is built. It asks only that tokens inside the same open frames
// reach the same id for them, not how ids are kept or numbered.
// The cases are recorded.ts's, each in a process of its own. No sliced form of tokenizeLineIds exists, so no heap
// budget holds a case back: a case that runs out of memory ends its own process and fails with no result.
// Usage: bun tools/depth/chain.ts   Prints one JSON line; exit 1 on any failure.
import { fileURLToPath } from "node:url";
import * as textmate from "../../src/index.ts";
import { TARGET } from "../../../../tools/shared/targets.ts";
import { CASES, chainDiffers, lineOf, recordingFor, type IdLine, type ScopeIds } from "./recorded.ts";
import { freshGrammar, runCases } from "./support.ts";

const out = { gate: "depth-chain", target: TARGET.name, runtime: `bun ${Bun.version}`, started: new Date().toISOString() };
const recording = recordingFor(TARGET.scope);
if (recording === null) {
	console.log(JSON.stringify({ ...out, skipped: "this target's grammars open no named frame per bracket; depth-memory covers it" }));
	process.exit(0);
}

/** A grammar with the frame-reference API, which the builder proposed and has not built yet. */
interface WithIds {
	tokenizeLineIds?(lineText: string, prevState: null, table: ScopeIds): IdLine;
}
const ScopeTable = (textmate as unknown as { readonly ScopeTable?: new () => ScopeIds }).ScopeTable;
const hasIds = typeof ((await freshGrammar()) as WithIds).tokenizeLineIds === "function";
if (ScopeTable === undefined || !hasIds) {
	const missing = [
		...(ScopeTable === undefined ? ["packages/textmate exports no ScopeTable"] : []),
		...(hasIds ? [] : ["its grammars have no tokenizeLineIds"]),
	];
	console.log(JSON.stringify({ ...out, failures: [`not built: ${missing.join(", and ")} (the frame-reference API the builder proposed, 2026-11-15)`] }));
	process.exit(1);
}

const caseName = (i: number) => `${CASES[i]!.name} (${CASES[i]!.brackets} deep)`;
const { rows, failures } = await runCases(fileURLToPath(import.meta.url), CASES.length, caseName, async (i) => {
	const c = CASES[i]!;
	const line = lineOf(c);
	const grammar = (await freshGrammar()) as WithIds;
	const table = new ScopeTable();
	const t0 = performance.now();
	const ids = grammar.tokenizeLineIds!(line, null, table);
	const ms = Math.round(performance.now() - t0);
	const wrong = chainDiffers(recording, c, ids, table);
	return {
		row: { case: c.name, brackets: c.brackets, ms, ok: wrong === null },
		...(wrong === null ? {} : { failure: `${caseName(i)}: ${wrong}` }),
	};
});
console.log(JSON.stringify({ ...out, rows, ...(failures.length > 0 ? { failures } : {}) }));
process.exit(failures.length > 0 ? 1 : 0);
