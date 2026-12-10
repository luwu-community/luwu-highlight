// N1 fast-forward triggers, derived mechanically from the scanner sources vscode-textmate compiles for a
// state's rule (RC2 hazard H1: a hand table keyed by rule fingerprints could silently break on a grammar
// change). A line with none of the trigger code units makes that scanner find no match anywhere in
// line + "\n", so tokenizeLine returns one token with the state's content scopes and the same state object.
import type { FastForward } from "./api";
import { HL_FAST_FORWARD } from "./features";
import { firstChars, MAX_CP } from "./reach";
import { BeginWhileRule } from "../vendor/vscode-textmate/src/rule";
import { StateStackImpl } from "../vendor/vscode-textmate/src/grammar/grammar";
import type { Grammar } from "../vendor/vscode-textmate/src/grammar/grammar";

/** Trigger sets larger than this are not worth a fast path; the state reports null instead. */
const MAX_TRIGGERS = 512;

const cache = new WeakMap<StateStackImpl, FastForward | null>();

export function fastForwardTriggers(grammar: Grammar, state: StateStackImpl): FastForward | null {
	if (!HL_FAST_FORWARD) return null;
	let r = cache.get(state);
	if (r === undefined) {
		r = derive(grammar, state);
		cache.set(state, r);
	}
	return r;
}

function derive(grammar: Grammar, state: StateStackImpl): FastForward | null {
	// INITIAL means "first line", where \A can match: never fast-forwarded.
	if (state === StateStackImpl.NULL) return null;
	// Safe before the first tokenize: hlEnter compiles the whole rule graph on demand (a no-op once compiled).
	grammar.hlEnter(null);
	// Injections are matched on top of the rule's own scanner.
	if (grammar.getInjections().length !== 0) return null;
	// A while rule anywhere in the stack is re-checked at every line start.
	for (let f: StateStackImpl | null = state; f; f = f.parent) {
		const r = grammar.getRule(ruleIdOf(f));
		// A rule id this grammar doesn't know (a foreign state) fails closed.
		if (r === undefined || r instanceof BeginWhileRule) return null;
	}
	const rule: any = grammar.getRule(ruleIdOf(state));
	if (typeof rule._getCachedCompiledPatterns !== "function") return null;
	// The pattern list compileAG resolves for (rule, endRule); \A and \G count as matching anywhere.
	const list = rule._getCachedCompiledPatterns(grammar, state.endRule);
	const sources: string[] = list._items.map((i: { source: string }) => i.source);
	const units = new Set<number>();
	for (const src of sources) {
		const ranges = firstChars(src);
		if (ranges === null) return null;
		for (let i = 0; i < ranges.length; i += 2) {
			if (!addUnits(units, ranges[i]!, ranges[i + 1]!)) return null;
		}
	}
	// Every line ends with the "\n" vscode-textmate appends, so a newline trigger never skips anything.
	if (units.has(10)) return null;
	const scopes = state.contentNameScopesList;
	const role = scopes === null ? 0 : scopes.hlRole();
	const triggers: ReadonlySet<number> = units;
	let cls = "";
	for (const u of [...units].sort((a, b) => a - b)) cls += "\\u" + u.toString(16).padStart(4, "0");
	const re = new RegExp(`[${cls}]`);
	return Object.freeze({ triggers, role, lineHasTrigger: (line: string) => re.test(line) });
}

/** Adds the UTF-16 code units that start code points lo..hi; false when the set grows too large. */
function addUnits(out: Set<number>, lo: number, hi: number): boolean {
	if (hi > MAX_CP) hi = MAX_CP;
	const bmpHi = Math.min(hi, 0xffff);
	if (lo <= bmpHi) {
		if (bmpHi - lo + 1 + out.size > MAX_TRIGGERS) return false;
		for (let c = lo; c <= bmpHi; c++) out.add(c);
	}
	if (hi > 0xffff) {
		const a = 0xd800 + ((Math.max(lo, 0x10000) - 0x10000) >> 10), b = 0xd800 + ((hi - 0x10000) >> 10);
		if (b - a + 1 + out.size > MAX_TRIGGERS) return false;
		for (let c = a; c <= b; c++) out.add(c);
	}
	return true;
}

function ruleIdOf(s: StateStackImpl): any {
	return s.hlRuleId;
}
