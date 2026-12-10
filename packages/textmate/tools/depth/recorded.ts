// The JSON grammars' nested lines as the oracle tokenizes them at depth 3, recorded as data, the cases the depth
// gates run, and what each gate's output must be at any depth, worked out from the recording in time linear in the line.
import { readFileSync } from "node:fs";
import { ROLE_NAMES, type IGrammar, type PackedLine } from "../../src/index.ts";
import { LUAURC_CORPUS } from "../../../../tools/shared/paths.ts";
import { LINE_BREAK, framesOf, type Frame } from "./support.ts";

/** The classifier the roles below were recorded under; a change to it needs a new recording. */
export const RECORDED_CLASSIFIER = "luwu-roles/3 (JSON quotes and comment marks)";

/** Where a token's scope list comes from: the frames open at it, then its own scopes. */
interface TokenScopes {
	/** Scopes of the frames the token opens, which stay open after it. */
	readonly opens?: readonly string[];
	/** The scope of the frame the token closes: the frames inside that one end before the token, and it ends after. */
	readonly closes?: string;
	/** The token's own scopes, inside the open frames'. */
	readonly own: readonly string[];
}
interface UnitRecord {
	/** The frames one unit opens, in order; absent for a unit only a closed line uses. */
	readonly frames?: readonly Frame[];
	/** Its tokens: offset in the unit, length, role name, and where its scopes come from. */
	readonly tokens: readonly (readonly [offset: number, length: number, role: string, scopes: TokenScopes])[];
}
export interface Recording {
	readonly root: Frame;
	readonly units: Readonly<Record<string, UnitRecord>>;
}

/**
 * Recorded from the oracle (vscode-textmate 9.3.2 on Oniguruma, its own toStateStackFrame and tokenizeLine) at depth
 * 3, where every unit's tokens were the same at each depth. The json and jsonc records differ only in the scope suffix.
 */
function recorded(suffix: string): Recording {
	const scope = (name: string) => `${name}.${suffix}`;
	const frame = (name: string): Frame => ({ name: [scope(name)], contentName: [], endRule: null });
	const array = frame("meta.structure.array");
	const dictionary = frame("meta.structure.dictionary");
	const value = frame("meta.structure.dictionary.value");
	const opens = (opened: Frame, own: string): TokenScopes => ({ opens: opened.name, own: [scope(own)] });
	const key = (...quote: string[]) => ({ own: [scope("string"), scope("support.type.property-name"), ...quote.map((q) => scope(`punctuation.support.type.property-name.${q}`))] });
	const P = "punctuation", T = "type";
	const arrayBegin = opens(array, "punctuation.definition.array.begin");
	const dictionaryBegin = opens(dictionary, "punctuation.definition.dictionary.begin");
	const separator = opens(value, "punctuation.separator.dictionary.key-value");
	return {
		root: { name: [`source.${suffix}`], contentName: [], endRule: null },
		units: {
			"[": { frames: [array], tokens: [[0, 1, P, arrayBegin]] },
			'{"a":': {
				frames: [dictionary, value],
				tokens: [[0, 1, P, dictionaryBegin], [1, 1, T, key("begin")], [2, 1, T, key()], [3, 1, T, key("end")], [4, 1, P, separator]],
			},
			'{"a":[': {
				frames: [dictionary, value, array],
				tokens: [[0, 1, P, dictionaryBegin], [1, 1, T, key("begin")], [2, 1, T, key()], [3, 1, T, key("end")], [4, 1, P, separator], [5, 1, P, arrayBegin]],
			},
			'[{"":': {
				frames: [array, dictionary, value],
				tokens: [[0, 1, P, arrayBegin], [1, 1, P, dictionaryBegin], [2, 1, T, key("begin")], [3, 1, T, key("end")], [4, 1, P, separator]],
			},
			"{": { tokens: [[0, 1, P, dictionaryBegin]] },
			"}": { tokens: [[0, 1, P, { closes: dictionary.name[0], own: [scope("punctuation.definition.dictionary.end")] }]] },
		},
	};
}
/** By main grammar scope, the root each recording opens with, so every target on a grammar shares its recording. */
const RECORDINGS: Readonly<Record<string, Recording>> = { "source.json": recorded("json"), "source.json.comments": recorded("json.comments") };

/** The grammars whose nested lines open no frame that adds a scope name: depth-memory's controls, with no recording. */
const NOT_RECORDED: readonly string[] = ["source.luwu", "source.luau", "source.luaurc", "source.luwu-playground"];

/** The recording of a target's main grammar, or null for one depth-memory covers alone; any other grammar throws. */
export function recordingFor(scope: string): Recording | null {
	if (NOT_RECORDED.includes(scope)) return null;
	const found = RECORDINGS[scope];
	if (found === undefined) throw new Error(`HL_DEPTH_TARGET: no recording for the grammar ${scope}`);
	return found;
}

export type Segment = readonly [unit: string, count: number];
export interface Case {
	readonly name: string;
	readonly brackets: number;
	readonly segments: readonly Segment[];
	/** "open": nothing closes, so the end state holds every frame; "closed": every bracket closes again. */
	readonly end: "open" | "closed";
	/** A corpus file whose one line must be exactly the segments. */
	readonly file?: string;
}

const synthetic = (brackets: number): Case[] => [
	{ name: `"[" x ${brackets}`, brackets, segments: [["[", brackets]], end: "open" },
	{ name: `"{" x ${brackets}`, brackets, segments: [['{"a":', brackets]], end: "open" },
	{
		name: `"{" and "[" mixed, ${brackets} brackets`,
		brackets,
		segments: [['{"a":[', Math.floor(brackets / 2)], ...(brackets % 2 === 1 ? [['{"a":', 1] as const] : [])],
		end: "open",
	},
];
const JSON_TEST_SUITE = `${LUAURC_CORPUS}/upstream/jsontestsuite-1ef36fa/test_parsing`;
/** Synthetic lines to 5001 brackets, then the three deep corpus files. */
export const CASES: readonly Case[] = [
	...[3, 64, 1000, 5001].flatMap(synthetic),
	{ name: "F11.luaurc", brackets: 5001, file: `${LUAURC_CORPUS}/synthetic/reader/F11.luaurc`, segments: [['{"a":', 5000], ["{", 1], ["}", 5001]], end: "closed" },
	{ name: "n_structure_100000_opening_arrays.json", brackets: 100000, file: `${JSON_TEST_SUITE}/n_structure_100000_opening_arrays.json`, segments: [["[", 100000]], end: "open" },
	{ name: "n_structure_open_array_object.json", brackets: 100000, file: `${JSON_TEST_SUITE}/n_structure_open_array_object.json`, segments: [['[{"":', 50000]], end: "open" },
];

/** The case's line; a corpus file must be exactly that one line. */
export function lineOf(c: Case): string {
	const line = c.segments.map(([unit, count]) => unit.repeat(count)).join("");
	if (c.file !== undefined) {
		const lines = readFileSync(c.file, "utf8").split(LINE_BREAK);
		if (lines[0] !== line || lines.slice(1).some((rest) => rest !== ""))
			throw new Error(`HL_DEPTH_CORPUS: ${c.name} is not one line of ${c.segments.map(([u, n]) => `${u} x ${n}`).join(", ")}`);
	}
	return line;
}

const unitOf = (recording: Recording, unit: string): UnitRecord => {
	const found = recording.units[unit];
	if (found === undefined) throw new Error(`HL_DEPTH_UNIT: no recording for the unit ${unit}`);
	return found;
};
const roleId = (name: string): number => {
	const id = ROLE_NAMES.indexOf(name as never);
	if (id < 0) throw new Error(`HL_DEPTH_ROLE: no role named ${name}`);
	return id;
};

/** The packed pairs the recorded tokens give, adjacent equal roles merged and the default role left out, as C2 packs them. */
function* expectedPairs(recording: Recording, c: Case): Generator<readonly [start: number, length: number, role: number]> {
	let start = 0, end = 0, role = 0, at = 0;
	for (const [unit, count] of c.segments) {
		const tokens = unitOf(recording, unit).tokens.map(([offset, length, name]) => [offset, length, roleId(name)] as const);
		for (let k = 0; k < count; k++, at += unit.length)
			for (const [offset, length, id] of tokens) {
				if (id === role && at + offset === end) { end += length; continue; }
				if (role !== 0 && end > start) yield [start, end - start, role];
				start = at + offset; end = start + length; role = id;
			}
	}
	if (role !== 0 && end > start) yield [start, end - start, role];
}

function* expectedFrames(recording: Recording, c: Case): Generator<Frame> {
	yield recording.root;
	if (c.end === "closed") return;
	for (const [unit, count] of c.segments) {
		const frames = unitOf(recording, unit).frames;
		if (frames === undefined) throw new Error(`HL_DEPTH_UNIT: the unit ${unit} has no recorded frames for an open line`);
		for (let k = 0; k < count; k++) yield* frames;
	}
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((s, i) => s === b[i]);
const sameFrame = (a: Frame, b: Frame) => sameList(a.name, b.name) && sameList(a.contentName, b.contentName) && a.endRule === b.endRule;

/** The first way the packed pairs differ from the recording, or null. */
export function rolesDiffer(recording: Recording, c: Case, packed: PackedLine): string | null {
	if (packed.wide) return "the line came back in the wide layout";
	const pairs = packed.pairs;
	let i = 0;
	for (const [start, length, role] of expectedPairs(recording, c)) {
		if (i + 1 >= pairs.length) return `the line has ${pairs.length / 2} spans, fewer than the recording gives`;
		const [gotStart, gotLength, gotRole] = [pairs[i]!, pairs[i + 1]! >>> 8, pairs[i + 1]! & 0xff];
		if (gotStart !== start || gotLength !== length || gotRole !== role)
			return `span ${i / 2} is ${ROLE_NAMES[gotRole]} at ${gotStart} for ${gotLength}, where the recording gives ${ROLE_NAMES[role]} at ${start} for ${length}`;
		i += 2;
	}
	return i === pairs.length ? null : `the line has ${pairs.length / 2} spans, more than the ${i / 2} the recording gives`;
}

/** The first way the end state's frames differ from the recording, or null. */
export function framesDiffer(recording: Recording, c: Case, grammar: IGrammar, packed: PackedLine): string | null {
	const frames = framesOf(grammar, packed.endState);
	let i = 0;
	for (const want of expectedFrames(recording, c)) {
		const got = frames[i];
		if (got === undefined) return `the end state has ${frames.length} frames, fewer than the recording gives`;
		if (!sameFrame(got, want)) return `frame ${i} is ${JSON.stringify(got)}, where the recording gives ${JSON.stringify(want)}`;
		i++;
	}
	return i === frames.length ? null : `the end state has ${frames.length} frames, more than the ${i} the recording gives`;
}

/** What the chain line reads of the frame-reference API: the builder's proposal (2026-11-15), until HL's docs carry it. */
export interface ScopeIds {
	/** The id of the path one scope shorter, or -1 for a path's first scope. */
	parent(id: number): number;
	/** The path's last scope. */
	scopeName(id: number): string;
}
export interface IdLine {
	/** Two numbers a token: its startIndex, then the id of its scope list. */
	readonly tokens: Int32Array;
}

/** One scope of the frames open at a token, and its path's id once a token has shown it (-1 until then). */
interface Level {
	readonly name: string;
	id: number;
}

/**
 * The first way the line's token ids differ from the recording, or null. Each token's id must walk up through its own
 * recorded scopes to the id of the frames open at it. A frame's id is learned from the first token inside it, and
 * every later token must reach that same id, so each token's scope list is checked one step at a time and never built.
 */
export function chainDiffers(recording: Recording, c: Case, line: IdLine, table: ScopeIds): string | null {
	const levels: Level[] = recording.root.name.map((name) => ({ name, id: -1 }));
	const tokens = line.tokens;
	let t = 0, at = 0;
	for (const [unit, count] of c.segments) {
		const recordedTokens = unitOf(recording, unit).tokens;
		for (let k = 0; k < count; k++, at += unit.length)
			for (const [offset, , , scopes] of recordedTokens) {
				const which = `token ${t / 2} (at ${at + offset})`;
				if (t + 1 >= tokens.length) return `the line has ${tokens.length / 2} tokens, fewer than the recording gives`;
				if (tokens[t] !== at + offset) return `${which} starts at ${tokens[t]}`;
				if (scopes.closes !== undefined) {
					while (levels.length > 1 && levels.at(-1)!.name !== scopes.closes) levels.pop();
					if (levels.at(-1)!.name !== scopes.closes) return `${which} closes ${scopes.closes}, which is not open`;
				}
				for (const name of scopes.opens ?? []) levels.push({ name, id: -1 });
				const wrong = walk(table, tokens[t + 1]!, scopes.own, levels);
				if (wrong !== null) return `${which}: ${wrong}`;
				if (scopes.closes !== undefined) levels.pop();
				t += 2;
			}
	}
	return t === tokens.length ? null : `the line has ${tokens.length / 2} tokens, more than the ${t / 2} the recording gives`;
}

/** Walks a token's id up through its own scopes, then through the open frames until one whose id is known. */
function walk(table: ScopeIds, id: number, own: readonly string[], levels: Level[]): string | null {
	const name = (at: number) => (at < 0 ? "nothing" : table.scopeName(at));
	let at = id;
	for (let i = own.length - 1; i >= 0; i--) {
		if (at < 0 || table.scopeName(at) !== own[i]) return `its own scope ${i} is ${name(at)}, where the recording gives ${own[i]}`;
		at = table.parent(at);
	}
	for (let i = levels.length - 1; i >= 0; i--) {
		const level = levels[i]!;
		if (level.id >= 0)
			return at === level.id ? null : `the frames open at it have id ${at}, where an earlier token in the same frames gave id ${level.id}`;
		if (at < 0 || table.scopeName(at) !== level.name) return `the scope of open frame ${i} is ${name(at)}, where the recording gives ${level.name}`;
		level.id = at;
		at = table.parent(at);
	}
	return at === -1 ? null : `its scope list goes on past the root scope, to id ${at}`;
}
