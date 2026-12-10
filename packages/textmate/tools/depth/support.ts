// What the depth gates share: a fresh grammar on the target's asset G, the nested shapes of the target's grammar family,
// the heap a full collection leaves, a state's frames as one sequence, read in one place, and a runner that gives each
// case a process of its own.
import { spawnSync } from "node:child_process";
import { createSealedJsProviderFactory } from "@luwu/highlight-provider";
import { toTextMateOnigLib } from "@luwu/highlight-provider/textmate-adapter";
import { Registry, supplyGrammars, type IGrammar, type StateStack } from "../../src/index.ts";
import { TARGET } from "../../../../tools/shared/targets.ts";

/** The target's grammar on its asset G's scanner, in a registry of its own, so it keeps nothing of an earlier line. */
export async function freshGrammar(): Promise<IGrammar> {
	const provider = await createSealedJsProviderFactory(TARGET.pin()).create({ artifactBytes: TARGET.assetBytes() });
	const registry = new Registry({
		onigLib: Promise.resolve(toTextMateOnigLib(provider as never) as never),
		loadGrammar: supplyGrammars(TARGET.grammarTexts().map((text) => JSON.parse(text))),
	});
	const grammar = await registry.loadGrammar(TARGET.scope);
	if (grammar === null) throw new Error(`HL_DEPTH_GRAMMAR: the ${TARGET.name} target's grammar ${TARGET.scope} did not load`);
	return grammar;
}

/** A nested line: what comes before, and the unit it repeats with the brackets each unit opens. */
export interface Shape {
	readonly name: string;
	readonly before: string;
	readonly unit: string;
	readonly brackets: number;
}
const JSON_SHAPES: readonly Shape[] = [
	{ name: '"["', before: "", unit: "[", brackets: 1 },
	{ name: '"{"', before: "", unit: '{"a":', brackets: 1 },
	{ name: '"{" and "[" mixed', before: "", unit: '{"a":[', brackets: 2 },
];
const LUAU_SHAPES: readonly Shape[] = [
	{ name: '"{"', before: "local t = ", unit: "{", brackets: 1 },
	{ name: '"("', before: "local t = ", unit: "(", brackets: 1 },
	{ name: '"{" and "(" mixed', before: "local t = ", unit: "{(", brackets: 2 },
];
/** By main grammar scope, so every target on a grammar, a build's own target among them, has its shapes. */
const SHAPES: Readonly<Record<string, readonly Shape[]>> = {
	"source.json": JSON_SHAPES,
	"source.json.comments": JSON_SHAPES,
	"source.luaurc": JSON_SHAPES,
	"source.luwu-playground": JSON_SHAPES,
	"source.luwu": LUAU_SHAPES,
	"source.luau": LUAU_SHAPES,
};

/** The nested shapes of the target's grammar family. */
export function nestedShapes(): readonly Shape[] {
	const shapes = SHAPES[TARGET.scope];
	if (shapes === undefined) throw new Error(`HL_DEPTH_TARGET: no nested shapes for ${TARGET.scope}, the target ${TARGET.name}'s grammar`);
	return shapes;
}

/** The shape's line with `brackets` open, a whole number of its units. */
export function nested(shape: Shape, brackets: number): string {
	if (brackets % shape.brackets !== 0) throw new Error(`HL_DEPTH_SHAPE: ${brackets} brackets is no whole number of ${shape.unit}`);
	return shape.before + shape.unit.repeat(brackets / shape.brackets);
}

/** Bytes on the JavaScript heap after two forced full collections, so only what is still reachable counts. */
export function settledHeap(): number {
	Bun.gc(true);
	Bun.gc(true);
	return process.memoryUsage().heapUsed;
}

/** One frame of a state: the scopes it adds to its parent's, as name and as content name, and its end rule. */
export interface Frame {
	readonly name: readonly string[];
	readonly contentName: readonly string[];
	readonly endRule: string | null;
}

/**
 * A state's frames, root first, from the public serializeState. The one reader of the serialized shape: if that shape
 * changes (a run of equal frames held as one frame and a count, say), this expands it to the same sequence, in time
 * linear in the frames.
 */
export function framesOf(grammar: IGrammar, state: StateStack): Frame[] {
	const data = grammar.serializeState(state);
	if (data === null) return [];
	if (!Array.isArray(data)) throw new Error(`HL_DEPTH_FRAMES: serializeState gave ${typeof data}, not a list of frames`);
	return data.map(readFrame);
}

const scopeNames = (list: unknown, at: string): string[] => {
	if (!Array.isArray(list)) throw new Error(`HL_DEPTH_FRAMES: a frame's ${at} is ${typeof list}, not a list`);
	return list.flatMap((entry: { scopeNames?: unknown }) => {
		const names = entry?.scopeNames;
		if (!Array.isArray(names) || !names.every((name) => typeof name === "string"))
			throw new Error(`HL_DEPTH_FRAMES: a frame's ${at} entry has no list of scope names`);
		return names as string[];
	});
};

function readFrame(raw: { nameScopesList?: unknown; contentNameScopesList?: unknown; endRule?: unknown }): Frame {
	const { endRule } = raw;
	if (endRule !== null && typeof endRule !== "string") throw new Error(`HL_DEPTH_FRAMES: a frame's endRule is ${typeof endRule}`);
	return { name: scopeNames(raw.nameScopesList, "nameScopesList"), contentName: scopeNames(raw.contentNameScopesList, "contentNameScopesList"), endRule };
}

export const LINE_BREAK = /\r?\n/;

/** What one case gives the runner: its row, and why it fails when it does. */
export interface CaseResult {
	readonly row: Record<string, unknown>;
	readonly failure?: string;
}

const CASE_FLAG = "--case";

/**
 * Runs `count` cases, each in a process of its own, so no heap a case leaves behind counts in the next; each row goes
 * to stderr as its case ends. Started with --case i, `script` is that process: it runs case i, prints its result and
 * exits. A case whose process ends with no result fails, as a run with no result is not a pass.
 */
export async function runCases(
	script: string,
	count: number,
	name: (i: number) => string,
	runOne: (i: number) => Promise<CaseResult>,
): Promise<{ readonly rows: unknown[]; readonly failures: string[] }> {
	const at = process.argv.indexOf(CASE_FLAG);
	if (at >= 0) {
		const i = Number(process.argv[at + 1]);
		if (!Number.isInteger(i) || i < 0 || i >= count) throw new Error(`HL_DEPTH_CASE: no case ${process.argv[at + 1]}`);
		console.log(JSON.stringify(await runOne(i)));
		process.exit(0);
	}
	const rows: unknown[] = [];
	const failures: string[] = [];
	for (let i = 0; i < count; i++) {
		const child = spawnSync(process.execPath, [script, CASE_FLAG, String(i)], { env: process.env, encoding: "utf8", maxBuffer: 2 ** 24 });
		let result: CaseResult | null;
		try {
			result = JSON.parse(child.stdout.trim().split(LINE_BREAK).at(-1) ?? "") as CaseResult;
		} catch {
			result = null;
		}
		if (child.status !== 0 || result === null) {
			const ended = `${child.status}${child.signal ? ` (${child.signal})` : ""}`;
			const why = `${name(i)}: its process ended with status ${ended} and no result: ${child.stderr.trim().split(LINE_BREAK).slice(-3).join(" | ")}`;
			failures.push(why);
			rows.push({ case: name(i), status: child.status });
			console.error(why);
			continue;
		}
		if (result.failure !== undefined) failures.push(result.failure);
		rows.push(result.row);
		console.error(JSON.stringify(result.row));
	}
	return { rows, failures };
}
