// Memory at depth, a textmate gate on the target LUWU_HL_TARGET names. The rule (decided by the coordinator,
// 2026-11-15): "Retained memory after tokenizing a line grows at most linearly with its nesting depth: each open
// begin/end rule costs a constant amount, whatever the depth."
// For each nested shape of the target's grammar family and each API the page tokenizes with, the heap a line keeps
// (tokenizeLinePacked's packed line, tokenizeLineStateOnly's state, or tokenizeLineRecorded's record, which the engine
// keeps for a line under edit) is measured at SHALLOW and at DEEP brackets on a
// fresh grammar, after forced full collections, the median of REPEATS runs: a run whose baseline still held what a later
// collection freed reads low (jsonc's "[" through tokenizeLineStateOnly read 56 KiB at 250 once, where every other run
// read 239), so neither the least nor the most run stands for the line.
// The heap kept at DEEP may be its share of SHALLOW's, times MARGIN, plus NOISE: no more.
// tokenizeLine's tokens carry each one's whole scope list by contract, so its result is dropped before the heap settles,
// and what counts is the heap the grammar keeps after the line: the rule's third path (the coordinator, 2026-11-15).
// Each measure is read after the stack has unwound, so no stale slot of it holds a dropped result.
// On the first three APIs the red comes from json and jsonc only: their grammars open a frame per bracket that adds a
// scope name. The configuration grammars' brackets, and Luwu's and Luau's "{" and "(", open frames that add no scope
// name, so those targets are their controls. The record's rows are the other way round: the recorder records every iteration of
// a grammar it can use, Luwu's and Luau's among them, and none of json's and jsonc's, whose \G it cannot.
// Usage: bun tools/depth/memory.ts   Prints one JSON line; exit 1 on any failure.
import type { IGrammar } from "../../src/index.ts";
import { TARGET } from "../../../../tools/shared/targets.ts";
import { freshGrammar, nested, nestedShapes, type Shape, settledHeap } from "./support.ts";

const SHALLOW = 250;
const DEEP = 1000;
const REPEATS = 5;
const MARGIN = 1.25;
const NOISE = 256 * 1024;
/** Brackets tokenized first on each fresh grammar, so the rules it compiles on first use are in the baseline. */
const WARM = 4;

const shapes = nestedShapes();

/**
 * The paths the page may tokenize a line through, and what each measure keeps reachable beside the grammar: the packed
 * line or the state, as on the page; nothing of tokenizeLine's result.
 */
const APIS = {
	tokenizeLinePacked: { run: (grammar: IGrammar, line: string): unknown => grammar.tokenizeLinePacked(line, null), keep: true, what: "the heap a line keeps" },
	tokenizeLineStateOnly: { run: (grammar: IGrammar, line: string): unknown => grammar.tokenizeLineStateOnly(line, null), keep: true, what: "the heap a line keeps" },
	"tokenizeLine, its result dropped": { run: (grammar: IGrammar, line: string): unknown => grammar.tokenizeLine(line, null), keep: false, what: "the heap the grammar keeps after a line" },
	tokenizeLineRecorded: { run: (grammar: IGrammar, line: string): unknown => grammar.tokenizeLineRecorded(line, null), keep: true, what: "the heap a line's record keeps" },
} as const;
type Api = keyof typeof APIS;

/** One turn of the event loop, after which the frames that ran a line are gone from the stack. */
const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Runs the line through `api`, and gives what the measure keeps of its result: all of it, or nothing. */
function runLine(api: Api, grammar: IGrammar, line: string): unknown {
	const result = APIS[api].run(grammar, line);
	return APIS[api].keep ? result : null;
}

/** The grammar and what a measured line returned, both reachable while the heap settles, as on the page. */
let kept: readonly [IGrammar, unknown] | null = null;

/** The heap each of REPEATS fresh grammars kept for a line of `brackets` through `api`, in the order run. */
async function retained(shape: Shape, brackets: number, api: Api): Promise<number[]> {
	const runs: number[] = [];
	for (let run = 0; run < REPEATS; run++) {
		const grammar = await freshGrammar();
		runLine(api, grammar, nested(shape, WARM));
		const line = nested(shape, brackets);
		await turn();
		const before = settledHeap();
		kept = [grammar, runLine(api, grammar, line)];
		await turn();
		runs.push(settledHeap() - before);
		if (APIS[api].keep && kept[1] === null) throw new Error("HL_DEPTH_KEPT: the line's result was not kept");
		kept = null;
	}
	return runs;
}

/** The middle run, REPEATS being odd. */
const median = (runs: readonly number[]): number => [...runs].sort((a, b) => a - b)[(runs.length - 1) / 2]!;

const kib = (bytes: number) => Math.round(bytes / 1024);
const mib = (bytes: number) => `${(bytes / 2 ** 20).toFixed(1)} MiB`;
const rows: unknown[] = [];
const failures: string[] = [];
for (const shape of shapes)
	for (const api of Object.keys(APIS) as Api[]) {
		const shallowRuns = await retained(shape, SHALLOW, api);
		const deepRuns = await retained(shape, DEEP, api);
		const shallow = median(shallowRuns);
		const deep = median(deepRuns);
		const allowed = (DEEP / SHALLOW) * Math.max(shallow, 0) * MARGIN + NOISE;
		rows.push({
			shape: shape.name,
			api,
			shallowKiB: kib(shallow),
			deepKiB: kib(deep),
			allowedKiB: kib(allowed),
			shallowRunsKiB: shallowRuns.map(kib),
			deepRunsKiB: deepRuns.map(kib),
		});
		if (deep > allowed)
			failures.push(
				`${shape.name} through ${api}: ${APIS[api].what} grows faster than its depth, ${mib(shallow)} at ${SHALLOW} brackets and ` +
					`${mib(deep)} at ${DEEP}, ${(deep / Math.max(shallow, 1)).toFixed(1)}x for ${DEEP / SHALLOW}x the depth: a bracket costs ` +
					`${Math.round(shallow / SHALLOW)} bytes at ${SHALLOW} deep and ${Math.round(deep / DEEP)} at ${DEEP}, where each open rule may cost a constant amount whatever the depth`,
			);
	}
console.log(JSON.stringify({ gate: "depth-memory", target: TARGET.name, runtime: `bun ${Bun.version}`, shallow: SHALLOW, deep: DEEP, rows, ...(failures.length > 0 ? { failures } : {}) }));
process.exit(failures.length > 0 ? 1 : 0);
