// Exactness check for packages/textmate, on the target LUWU_HL_TARGET names. Run with Bun 1.4.0:
//   bun tools/check.ts <mode> [args]       (tools/run-check.sh runs every mode and writes gates/)
// Modes:
//   tokens <corpus>    token hash: candidate tokenizeLine (the provider on asset G, and Oniguruma) and tokenizeLine2
//                      with the synthetic theme, against the pristine release with (?WDS) Oniguruma
//   state <corpus>     lockstep per-line parity against release+Oniguruma: full state projection (positions included)
//                      and tokens for tokenizeLine (onig, js); packed pairs and projection for tokenizeLinePacked,
//                      tokenizeLineStateOnly and tokenizeLineRecorded (js); identity of equal end states
//   longline           T5 shapes at 1k/4k/16k/64k/max: tokens, projection and pairs for every API (js)
//   edits              retokenizeLineEdited replayed over edit scripts (random edits on T5 shapes and corpus lines,
//                      chained typing on the two longest corpus lines, K1/K2-style typing, RC2's relocation witness);
//                      every step against release+Oniguruma and against the candidate's own full tokenize
//   ff                 fastForwardTriggers fuzz: trigger-free lines in every fast-forwardable state are one token with
//                      an unchanged (===) state, for both engines; also checks which states fast-forward
//   guards             theme changes mid-document, a font theme, grammars with different embedded languages,
//                      BA fail-closed throws, a pattern in extended mode declined by the pattern reader
//   included          the grammars a grammar includes: the loader is asked for the same scopes in the same order
//                      as the release's, for the full and the core entry; a scope it does not supply throws at the
//                      first tokenize; an unknown initial scope resolves to null
//   mutation           frozen shared scopes arrays
// Prints one JSON line; exit 1 on any failure. Never reads the held-out corpora.
import { readFileSync } from "node:fs";
import { createSealedJsProviderFactory } from "@luwu/highlight-provider";
import { toTextMateOnigLib } from "@luwu/highlight-provider/textmate-adapter";
import { createSealedJsProviderFactory as landedFactory } from "@luwu/highlight-provider/landed/index.ts";
import * as HL from "../src/index.ts";
import * as Core from "../src/core.ts";
import { classify } from "../src/roles.ts";
import { HL_INCREMENTAL_STATS, HL_RECORD_CHECK, grammarFacts } from "../src/incremental.ts";
import { compile, firstChars } from "../src/reach.ts";
import { supplyGrammars } from "../src/supply.ts";
import { splitLines } from "../../../tools/shared/corpus.ts";
import { nested, nestedShapes } from "./depth/support.ts";
import { TM as rel, onigLib as loadOnigLib, releaseGrammar, releaseGrammars } from "../../../tools/shared/oracle.ts";
import { SEALED_PLAN } from "../../../tools/shared/paths.ts";
import { TARGET, targetOfScope, type LeftOut } from "../../../tools/shared/targets.ts";

const [mode, arg1] = process.argv.slice(2);
if (!mode) throw new Error("usage: bun tools/check.ts <mode> [args]");
const out: any = { mode, arg: arg1 ?? null, target: TARGET.name, runtime: `bun ${(globalThis as any).Bun?.version}`, started: new Date().toISOString() };
let failed = false;
const fail = (msg: string) => { failed = true; (out.failures ??= []).push(msg); };

// ---------- corpora (the target's sets; never the held-out ones) ----------
const corpus = (name: string): string[][] => TARGET.corpus(name).map(f => splitLines(f.text));

// ---------- engines and grammars ----------
const ONIG_LIB: any = await loadOnigLib();
const onigLib = (): any => ONIG_LIB;
/** The provider on the target's asset G: the scanner provider the stack ships. */
async function jsLib() {
	const provider = await createSealedJsProviderFactory(TARGET.pin()).create({ artifactBytes: TARGET.assetBytes() });
	return toTextMateOnigLib(provider as never) as any;
}
/** The target's grammars as parsed JSON, main first; a fresh copy per call. */
const rawGrammars = (): any[] => TARGET.grammarTexts().map(text => JSON.parse(text));
const SYNTHETIC = { name: "a2-synthetic", settings: [{ settings: { foreground: "#000001", background: "#ffffff" } },
	...["comment", "string", "constant.numeric", "constant.language", "keyword", "keyword.operator", "storage", "entity.name.function", "entity.name.type", "support.function", "support.type", "variable.parameter", "variable.other", "punctuation", "meta.function-call"]
		.map((scope, i) => ({ scope, settings: { foreground: `#0000${(i + 2).toString(16).padStart(2, "0")}` } }))] };
const FONTS = { name: "b3-fonts", settings: [...SYNTHETIC.settings,
	{ scope: "comment", settings: { fontFamily: "Serif", fontSize: 1.1, fontStyle: "italic" } },
	{ scope: "string", settings: { lineHeight: 2 } },
	{ scope: "entity.name.function", settings: { fontFamily: "Mono", fontSize: 1.3, lineHeight: 3 } }] };
const THEMES: Record<string, any> = { none: null, synthetic: SYNTHETIC, fonts: FONTS };
const relGrammar = (theme: any = null) => releaseGrammar(onigLib(), TARGET, theme);
async function candGrammar(lib: any, theme: any = null) {
	const registry = new HL.Registry({ onigLib: Promise.resolve(lib), loadGrammar: supplyGrammars(rawGrammars()) });
	if (theme) registry.setTheme(theme);
	const grammar: any = await registry.loadGrammar(TARGET.scope);
	return { registry, grammar, inner: grammar._g };
}

// ---------- reference packing (C1 + C2 on the release's tokens) ----------
function refPack(tokens: { startIndex: number; endIndex: number; scopes: string[] }[], lineLength: number): number[] {
	const out: number[] = [];
	let curRole = 0, curStart = 0, curEnd = 0;
	const emit = () => { if (curRole !== 0 && curEnd > curStart) out.push(curStart, ((curEnd - curStart) << 8 | curRole) >>> 0); };
	for (const t of tokens) {
		const role = classify(t.scopes), end = Math.min(t.endIndex, lineLength);
		if (end <= t.startIndex) continue;
		if (role === curRole && t.startIndex === curEnd) { curEnd = end; continue; }
		emit();
		curRole = role; curStart = t.startIndex; curEnd = end;
	}
	emit();
	return out;
}
const pairsKey = (p: Uint32Array | number[]) => Array.from(p).join(",");

// ---------- hashing and projection (B3 gates.ts) ----------
function fnv(h: number, s: string) { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h; }
function fnvN(h: number, n: number) { h ^= n & 0xffff; h = Math.imul(h, 16777619) >>> 0; h ^= n >>> 16; return Math.imul(h, 16777619) >>> 0; }
function hashPass(INITIAL: any, grammar: any, docs: string[][], api: 1 | 2) {
	let h = 2166136261, tokens = 0;
	for (const lines of docs) {
		let stack = INITIAL;
		for (const line of lines) {
			if (api === 1) {
				const r = grammar.tokenizeLine(line, stack, 0); stack = r.ruleStack; tokens += r.tokens.length;
				for (const t of r.tokens) h = fnv(h, `${t.startIndex}:${t.scopes.join(" ")};`);
			} else {
				const r = grammar.tokenizeLine2(line, stack, 0); stack = r.ruleStack; tokens += r.tokens.length >> 1;
				const a = r.tokens; for (let i = 0; i < a.length; i++) h = fnvN(h, a[i]);
			}
			h = fnv(h, "\n");
		}
	}
	return { hash: h.toString(16), tokens };
}
function chain(a: any) {
	const r: any[] = [];
	for (let x = a; x; x = x.parent) {
		const fa = x.fontAttributes, sa = x.styleAttributes;
		r.push([x.scopePath.scopeName, x.tokenAttributes, fa ? [fa.fontFamily, fa.fontSize, fa.lineHeight] : null,
			sa ? [sa.fontStyle, sa.foregroundId, sa.backgroundId, sa.fontFamily, sa.fontSize, sa.lineHeight] : null]);
	}
	return r;
}
function chainHasIdentity(a: any, target: any) { for (let x = a; x; x = x.parent) if (x === target) return true; return false; }
function project(s: any, positions = true) {
	const frames: any[] = [];
	for (let e = s; e; e = e.parent) {
		frames.push([e.ruleId, e.endRule, e.depth, e.beginRuleCapturedEOL, positions ? e._enterPos : 0, positions ? e._anchorPos : 0,
			chain(e.nameScopesList), chain(e.contentNameScopesList), e.contentNameScopesList === e.nameScopesList,
			e.parent ? chainHasIdentity(e.nameScopesList, e.parent.contentNameScopesList) : null, e.toStateStackFrame()]);
	}
	return JSON.stringify(frames);
}

// ---------- shapes (bench/scoreboard/cli/shapes.ts generators, copied) ----------
const repU = (unit: string, n: number) => { let s = ""; while (s.length < n) s += unit; return s; };
let longestCache: string | null = null;
function longestLines(k: number): string[] {
	const all: string[] = [];
	for (const d of corpus("long")) for (const l of d) if (l.length > 2000) all.push(l);
	all.sort((a, b) => b.length - a.length);
	return all.slice(0, k);
}
function shapeLine(name: string): string {
	const N = 70_000;
	switch (name) {
		case "stinky": return (longestCache ??= longestLines(1)[0]!);
		case "hex-escapes": {
			// A packed data table as one string literal of \xNN escapes, about 214k units.
			let a = 21 >>> 0;
			const next = () => { a = (Math.imul(a, 1103515245) + 12345) >>> 0; return (a >>> 16) & 0xff; };
			let s = '\t"';
			for (let i = 0; i < 53_450; i++) s += "\\x" + next().toString(16).padStart(2, "0");
			return s + '",';
		}
		case "comment": return "-- " + repU("the quick brown fox jumps over the lazy dog 12345 ", N);
		case "string": return 'local s = "' + repU("hello world foo bar baz qux ", N) + '"';
		case "numtable": return "local t = {" + repU("1, 2.5, 0x1F, 3e10, -7, ", N) + "}";
		case "member": return "x = " + repU("a.b.c:d(e).f[g].h:i() + ", N) + "0";
		case "types": return "type T = " + repU("{ field: number, other: string?, fn: (a: number) -> boolean } | ", N) + "nil";
		case "nonascii": return "local s = " + repU('"h\u00e9llo w\u00f6rld \u{1F600} \u00e7a" .. ', N) + '""';
		case "interp": return "local s = `" + repU("text {a.b} more {c(d)} ", N) + "`";
		case "typeUnion": return `type T = ${"A | ".repeat(64000)}A`;
		case "castChain": return `local x = y ${":: T ".repeat(64000)}`;
		case "localNames": return `local ${Array.from({ length: 64000 }, (_, i) => `v${i}`).join(", ")}`;
		case "forNames": return `for ${Array.from({ length: 64000 }, (_, i) => `v${i}`).join(", ")} in pairs(t) do end`;
		case "random": {
			let a = 5 >>> 0;
			const rand = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
			const words = "local x = y + f(a, b) -- c \"s\" 'q' [[l]] { k = v } :: T | U & V -> () .. ... type export class public private const self nil true 0x1F 1e5 \u{1F600} é".split(" ");
			let s = ""; while (s.length < 64000 * 4) s += words[Math.floor(rand() * words.length)] + " "; return s;
		}
		default: {
			// The target grammar's own shapes, as long as the longest Luau ones.
			const make = TARGET.lines.shapes[name];
			if (make === undefined) throw new Error(`unknown shape ${name}`);
			return cut(make(N), 280_000);
		}
	}
}
const T5_SHAPES = ["typeUnion", "castChain", "random", "types", "localNames", "member", "numtable", "nonascii", "string", "comment", "interp", "forNames", "stinky", "hex-escapes", ...Object.keys(TARGET.lines.shapes)];
/** Any non-root state from a map of states (for building a foreign copy), or null when there is none. */
const s0 = (m: Map<number, any>) => { for (const v of m.values()) if (v.parent) return v; return null; };
const cut = (s: string, n: number) => { let p = s.slice(0, n); const c = p.charCodeAt(p.length - 1); if (c >= 0xd800 && c <= 0xdbff) p = p.slice(0, -1); return p; };
const shapeLengths = (line: string) => [...new Set([...[1000, 4000, 16000, 64000].filter(n => n < line.length), line.length])];
/** Built lines past the target's depth bound, each printed by TARGET.leaveOut and listed in this run's output. */
const leftOut: LeftOut[] = [];
out.leftOut = leftOut;
/** Whether a built line is left out of the oracle comparisons, recording it when it is. */
const pastDepth = (shape: string, line: string) => { const past = TARGET.leaveOut(`${shape} at ${line.length} units`, line); if (past !== null) leftOut.push(past); return past !== null; };

/** Records check each iteration this shallow against its frames: deeper, a check per iteration would cost the depth again. */
const VERIFY_DEPTH = 512;
/** Brackets open in the edits mode's deep lines: the JSON targets' oracle bound, past the verified depth. */
const DEEP_EDIT = 1000;

// ---------- modes ----------
if (mode === "tokens") {
	const docs = corpus(arg1!);
	out.lines = docs.reduce((n, d) => n + d.length, 0);
	const o1 = hashPass(rel.INITIAL, (await relGrammar()).grammar, docs, 1);
	const cj = hashPass(HL.INITIAL, (await candGrammar(await jsLib())).grammar, docs, 1);
	const co = hashPass(HL.INITIAL, (await candGrammar(onigLib())).grammar, docs, 1);
	const o2 = hashPass(rel.INITIAL, (await relGrammar(SYNTHETIC)).grammar, docs, 2);
	const c2 = hashPass(HL.INITIAL, (await candGrammar(await jsLib(), SYNTHETIC)).inner, docs, 2);
	const expected = TARGET.pinnedSets.includes(arg1!) ? TARGET.expected(arg1!).hash : null;
	out.tokenizeLine = { oracle: o1, candidateJs: cj, candidateOnig: co, expected };
	out.tokenizeLine2Synthetic = { oracle: o2, candidateJs: c2 };
	if (o1.hash !== cj.hash || o1.hash !== co.hash) fail("tokenizeLine hash");
	if (expected !== null && o1.hash !== expected) fail("oracle hash differs from the pinned value");
	if (o2.hash !== c2.hash) fail("tokenizeLine2 hash");
} else if (mode === "state") {
	HL_RECORD_CHECK.verifyDepth = VERIFY_DEPTH;
	const docs = corpus(arg1!);
	const ref = (await relGrammar()).grammar;
	const co = (await candGrammar(onigLib())).grammar;
	const cj = (await candGrammar(await jsLib())).grammar;
	const mism: Record<string, number> = { lineState: 0, lineTokens: 0, onigState: 0, onigTokens: 0, packedPairs: 0, packedState: 0, stateOnly: 0, recordedPairs: 0, recordedState: 0, identity: 0, equals: 0 };
	let first: string | null = null, lines = 0, maxDepth = 0;
	const distinct = new Set<number>();
	for (let d = 0; d < docs.length; d++) {
		let sr: any = rel.INITIAL, s1: any = HL.INITIAL, s2: any = HL.INITIAL, sp: any = HL.INITIAL, ss: any = HL.INITIAL, sc: any = HL.INITIAL;
		for (let li = 0; li < docs[d]!.length; li++) {
			const line = docs[d]![li]!;
			const note = (what: string) => { mism[what]!++; first ??= `${what} doc ${d} line ${li}`; };
			const a = ref.tokenizeLine(line, sr, 0);
			const pa = project(a.ruleStack), ta = JSON.stringify(a.tokens), rp = pairsKey(refPack(a.tokens, line.length));
			const b = co.tokenizeLine(line, s1, 0);
			if (project(b.ruleStack) !== pa) note("onigState");
			if (JSON.stringify(b.tokens) !== ta) note("onigTokens");
			const c = cj.tokenizeLine(line, s2, 0);
			if (project(c.ruleStack) !== pa) note("lineState");
			if (JSON.stringify(c.tokens) !== ta) note("lineTokens");
			const p = cj.tokenizeLinePacked(line, sp);
			if (project(p.endState) !== pa) note("packedState");
			if (pairsKey(p.pairs) !== rp || p.wide) note("packedPairs");
			const so = cj.tokenizeLineStateOnly(line, ss);
			if (project(so) !== pa) note("stateOnly");
			const rc = cj.tokenizeLineRecorded(line, sc);
			if (project(rc.endState) !== pa) note("recordedState");
			if (pairsKey(rc.pairs) !== rp) note("recordedPairs");
			// One registry: every API must land on the same canonical state object.
			if (p.endState !== c.ruleStack || so !== c.ruleStack || rc.endState !== c.ruleStack) note("identity");
			if (li > 0 && a.ruleStack.equals(sr) !== c.ruleStack.equals(s2)) note("equals");
			distinct.add(cj.stateId(c.ruleStack));
			sr = a.ruleStack; s1 = b.ruleStack; s2 = c.ruleStack; sp = p.endState; ss = so; sc = rc.endState;
			maxDepth = Math.max(maxDepth, a.ruleStack.depth);
			lines++;
		}
	}
	out.lines = lines; out.maxDepth = maxDepth; out.distinctEndStateIds = distinct.size; out.mismatches = mism; out.first = first;
	if (Object.values(mism).some(n => n > 0)) fail("state parity");
} else if (mode === "longline") {
	const ref = (await relGrammar()).grammar;
	const cj = (await candGrammar(await jsLib())).grammar;
	const prelude = "local _ = 0";
	out.rows = [];
	for (const name of T5_SHAPES) {
		const full = shapeLine(name);
		if (!full) { out.rows.push({ shape: name, skipped: "source file missing" }); continue; }
		for (const n of shapeLengths(full)) {
			const line = cut(full, n);
			if (pastDepth(name, line)) { out.rows.push({ shape: name, length: line.length, leftOut: true }); continue; }
			for (const asSecond of [false, true]) {
				const er = asSecond ? ref.tokenizeLine(prelude, rel.INITIAL, 0).ruleStack : rel.INITIAL;
				const ec = asSecond ? cj.tokenizeLine(prelude, HL.INITIAL, 0).ruleStack : HL.INITIAL;
				const a = ref.tokenizeLine(line, er, 0);
				const pa = project(a.ruleStack), rp = pairsKey(refPack(a.tokens, line.length));
				const c = cj.tokenizeLine(line, ec, 0);
				const tokOk = JSON.stringify(c.tokens) === JSON.stringify(a.tokens) && project(c.ruleStack) === pa;
				const p = cj.tokenizeLinePacked(line, ec);
				const packOk = pairsKey(p.pairs) === rp && project(p.endState) === pa;
				const so = cj.tokenizeLineStateOnly(line, ec);
				const soOk = project(so) === pa;
				const rc = cj.tokenizeLineRecorded(line, ec);
				const recOk = pairsKey(rc.pairs) === rp && project(rc.endState) === pa;
				const ok = tokOk && packOk && soOk && recOk;
				out.rows.push({ shape: name, length: line.length, secondLine: asSecond, tokens: a.tokens.length, pairs: p.pairs.length >> 1, ok, tokOk, packOk, soOk, recOk });
				if (!ok) fail(`longline ${name} ${line.length} ${asSecond ? "second" : "first"}`);
			}
		}
	}
	// C2 wide layout: lines of 2^24 code units or more come back as [start, length, role] triples, never truncated.
	out.wide = [];
	for (const [label, line] of [["comment", TARGET.lines.comment("x".repeat((1 << 24) + 5))], ["string", TARGET.lines.string("y".repeat((1 << 24) + 5))]] as const) {
		const a = ref.tokenizeLine(line, rel.INITIAL, 0);
		const want: number[] = [];
		let cr = 0, cs = 0, ce = 0;
		const emit = () => { if (cr !== 0 && ce > cs) want.push(cs, ce - cs, cr); };
		for (const t of a.tokens) { const role = classify(t.scopes), end = Math.min(t.endIndex, line.length); if (end <= t.startIndex) continue; if (role === cr && t.startIndex === ce) { ce = end; continue; } emit(); cr = role; cs = t.startIndex; ce = end; }
		emit();
		const p = cj.tokenizeLinePacked(line, HL.INITIAL);
		const ok = p.wide && pairsKey(p.pairs) === pairsKey(want) && project(p.endState) === project(a.ruleStack);
		out.wide.push({ label, length: line.length, wide: p.wide, triples: p.pairs.length / 3, ok });
		if (!ok) fail(`wide ${label}`);
	}
} else if (mode === "edits") {
	HL_RECORD_CHECK.verifyDepth = VERIFY_DEPTH;
	const ref = (await relGrammar()).grammar;
	const engines = arg1 === "onig" ? ["onig"] : arg1 === "js" ? ["js"] : ["js", "onig"];
	out.engines = engines;
	const INSERTS = ["x", " ", "\"", "'", "`", "--", "[[", "]]", "[=[", "{", "}", "(", ")", "--[[", "\\", "0", ".", ":", "<", ">", "|", "e", "_", "=", ",", "\u00e9", "\u{1F600}", "]=]", "\n".slice(1) + "]==]"];
	let seed = 12345 >>> 0;
	const rnd = () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
	const hi = (s: string, i: number) => { const c = s.charCodeAt(i); return c >= 0xd800 && c <= 0xdbff; };
	const safe = (line: string, x: number, del: number) => !(x > 0 && hi(line, x - 1)) && !(del > 0 && hi(line, x + del - 1));
	const res: any = { checks: 0, mismatches: 0, identityMismatches: 0, resumedAtStart: 0, converged: 0, first: null as any, cases: [] as any[] };
	for (const engine of engines) {
		const cj = (await candGrammar(engine === "js" ? await jsLib() : onigLib())).grammar;
		cj.tokenizeLine("x", HL.INITIAL);
		out.grammarFacts = grammarFacts(cj._g);
		const check = (label: string, line: string, er: any, ec: any, got: any) => {
			const a = ref.tokenizeLine(line, er, 0);
			const okPairs = pairsKey(got.pairs) === pairsKey(refPack(a.tokens, line.length));
			const okState = project(got.endState, false) === project(a.ruleStack, false);
			const own = cj.tokenizeLineRecorded(line, ec);
			const okIdentity = own.endState === got.endState && pairsKey(own.pairs) === pairsKey(got.pairs);
			res.checks++;
			if (HL_INCREMENTAL_STATS.resumeIter < 0) res.resumedAtStart++;
			if (HL_INCREMENTAL_STATS.convIter >= 0) res.converged++;
			if (!okPairs || !okState) { res.mismatches++; res.first ??= { engine, label, okPairs, okState, len: line.length }; }
			if (!okIdentity) { res.identityMismatches++; res.first ??= { engine, label, okIdentity, len: line.length }; }
		};
		const prelR = ref.tokenizeLine("local _ = 0", rel.INITIAL, 0).ruleStack, prelC = cj.tokenizeLine("local _ = 0", HL.INITIAL, 0).ruleStack;
		// 1. Random single edits, each from the original record.
		const randomEdits = (label: string, line: string, er: any, ec: any, count: number) => {
			const rec = cj.tokenizeLineRecorded(line, ec).record;
			for (let e = 0; e < count; e++) {
				const u = rnd();
				const ins = INSERTS[Math.floor(rnd() * INSERTS.length)]!;
				let x: number, del: number, text: string;
				if (u < 0.08) { x = line.length; del = 0; text = ins; }
				else if (u < 0.12) { x = 0; del = 0; text = ins; }
				else { x = Math.floor(rnd() * line.length); del = u < 0.35 ? Math.min(line.length - x, 1 + Math.floor(rnd() * 3)) : (rnd() < 0.2 ? 1 : 0); text = u < 0.35 ? "" : ins; }
				if (!safe(line, x, del)) continue;
				const nl = line.slice(0, x) + text + line.slice(x + del);
				check(`${label} random ${e}`, nl, er, ec, cj.retokenizeLineEdited(rec, nl, { start: x, oldEnd: x + del, newEnd: x + text.length }));
			}
		};
		// 2. Chained typing: one record carried across every step (I4a).
		const typing = (label: string, line: string, er: any, ec: any, steps: number, snippet: string, startCaret: number) => {
			let cur = line, rec = cj.tokenizeLineRecorded(line, ec).record, caret = startCaret;
			for (let i = 0; i < steps; i++) {
				const u = rnd();
				let x: number, del: number, text: string;
				if (u < 0.75) { x = caret; del = 0; text = snippet[i % snippet.length]!; }
				else if (u < 0.9 && caret > 0) { x = caret - 1; del = 1; text = ""; }
				else { caret = Math.floor(rnd() * cur.length); x = caret; del = 0; text = INSERTS[Math.floor(rnd() * INSERTS.length)]!; }
				if (!safe(cur, x, del)) continue;
				const nl = cur.slice(0, x) + text + cur.slice(x + del);
				const r = cj.retokenizeLineEdited(rec, nl, { start: x, oldEnd: x + del, newEnd: x + text.length });
				check(`${label} typing ${i}`, nl, er, ec, r);
				cur = nl; rec = r.record; caret = x + text.length;
			}
		};
		// 3. A scripted key sequence carried on one record (K1 and K2 shapes at line level).
		const keys = (label: string, line: string, er: any, ec: any, edits: { x: number; del: number; text: string }[]) => {
			let cur = line, rec = cj.tokenizeLineRecorded(line, ec).record;
			for (const [i, e] of edits.entries()) {
				const nl = cur.slice(0, e.x) + e.text + cur.slice(e.x + e.del);
				const r = cj.retokenizeLineEdited(rec, nl, { start: e.x, oldEnd: e.x + e.del, newEnd: e.x + e.text.length });
				check(`${label} key ${i}`, nl, er, ec, r);
				cur = nl; rec = r.record;
			}
		};
		const c0 = res.checks;
		for (const name of T5_SHAPES) {
			const full = shapeLine(name); if (!full) continue;
			const line = cut(full, 16000);
			if (pastDepth(name, line)) continue;
			randomEdits(`${name}@16k`, line, prelR, prelC, engine === "js" ? 30 : 40);
			if (name !== "string" && name !== "comment") typing(`${name}@16k`, line, prelR, prelC, 60, ' local q = f(a, "s") .. `t{u}` -- c', rnd() < 0.5 ? line.length : line.length >> 1);
		}
		// The two longest corpus lines, full length, chained typing (S3's real-line run).
		for (const [i, line] of longestLines(2).entries()) {
			randomEdits(`longest${i}`, line, prelR, prelC, 20);
			typing(`longest${i}`, line, prelR, prelC, 160, ' local q = f(a, "s") .. `t{u}` -- c', line.length >> 1);
			typing(`longest${i}-end`, line, prelR, prelC, 80, " x = [==[ y ]==] --[[ z ]] ", line.length);
		}
		// Corpus lines with their real entering states (both stacks carried in lockstep).
		{
			const docs = [...corpus("conformance"), ...corpus("full").filter((_, i) => i % 7 === 0)];
			const sample: { line: string; er: any; ec: any }[] = [];
			for (const d of docs) {
				let er: any = rel.INITIAL, ec: any = HL.INITIAL;
				for (const [li, l] of d.entries()) {
					if (l.length > 0 && (li * 2654435761 >>> 0) % 23 === 0) sample.push({ line: l, er, ec });
					er = ref.tokenizeLine(l, er, 0).ruleStack; ec = cj.tokenizeLine(l, ec, 0).ruleStack;
				}
			}
			for (const s of sample.slice(0, engine === "js" ? 1500 : 1000)) randomEdits("corpus", s.line, s.er, s.ec, 2);
			// K1 shape: type K1_TEXT into an empty line; K2 shape: type --[[ / [[ / backtick at column 0 and delete each.
			const K1 = "local scoreboardValue = alpha + beta * gamma - delta / 42 ; ";
			for (const s of sample.slice(0, 60)) {
				keys("K1", "", s.er, s.ec, [...K1].map((ch, i) => ({ x: i, del: 0, text: ch })));
				const k2: { x: number; del: number; text: string }[] = [];
				for (const t of ["--[[", "[[", "`"]) { for (let i = 0; i < t.length; i++) k2.push({ x: i, del: 0, text: t[i]! }); for (let i = t.length; i > 0; i--) k2.push({ x: i - 1, del: 1, text: "" }); }
				keys("K2", s.line, s.er, s.ec, k2);
			}
		}
		// RC2's relocation witness: a chained delete, then one inserted character anywhere in a template.
		for (const S of [4, 8, 12]) for (const tpl of ["local x: number = 1", "local t = { a = 1 }", "f(\"s\", 'q')"]) {
			const base = `y=1; ${"a".repeat(40)};${" ".repeat(S)}${tpl}`;
			for (const d of [1, 4, 8, 12]) {
				const rec0 = cj.tokenizeLineRecorded(base, prelC).record;
				const l1 = base.slice(0, 6) + base.slice(6 + d);
				const r1 = cj.retokenizeLineEdited(rec0, l1, { start: 6, oldEnd: 6 + d, newEnd: 6 });
				check(`witness S${S} d${d}`, l1, prelR, prelC, r1);
				const t0 = l1.length - tpl.length;
				for (let p = t0; p <= l1.length; p++) for (const ch of [" ", "x", "=", "\""]) {
					const l2 = l1.slice(0, p) + ch + l1.slice(p);
					check(`witness S${S} d${d} ins ${p}`, l2, prelR, prelC, cj.retokenizeLineEdited(r1.record, l2, { start: p, oldEnd: p, newEnd: p + 1 }));
				}
			}
		}
		// Deep lines: each nested shape of the grammar family, typed into at the middle, where every key edits inside the
		// open brackets, and the record carried from key to key.
		for (const shape of nestedShapes()) {
			const line = nested(shape, DEEP_EDIT - (DEEP_EDIT % shape.brackets));
			if (pastDepth(`${shape.name} x ${DEEP_EDIT}`, line)) continue;
			randomEdits(`deep ${shape.name}`, line, prelR, prelC, 10);
			typing(`deep ${shape.name}`, line, prelR, prelC, 40, ' "k": [1, {"v": true}], ', line.length >> 1);
		}
		// A record past its byte bound keeps no iterations, and its edits retokenize the whole line, exactly.
		{
			const bound = HL_RECORD_CHECK.maxBytes;
			const line = longestLines(1)[0] ?? cut(shapeLine(T5_SHAPES[0]!), 16000);
			HL_RECORD_CHECK.maxBytes = 4096;
			try {
				if (cj.tokenizeLineRecorded(line, prelC).record.iters !== null) fail("a record past its byte bound kept its iterations");
				randomEdits("past the bound", line, prelR, prelC, 10);
			} finally {
				HL_RECORD_CHECK.maxBytes = bound;
			}
		}
		res.cases.push({ engine, checks: res.checks - c0 });
	}
	res.pendingEdgeOnlyRejections = HL_INCREMENTAL_STATS.pendingEdgeOnly;
	out.results = res;
	if (res.mismatches || res.identityMismatches) fail("edit replay");
} else if (mode === "ff") {
	const res: any = { engines: {} };
	for (const engine of ["onig", "js"]) {
		const { grammar: cj } = await candGrammar(engine === "js" ? await jsLib() : onigLib());
		// Entering states: every distinct end state of the conformance and full corpora, plus synthetic ones.
		const states = new Map<number, any>();
		const add = (s: any) => { states.set(cj.stateId(s), s); };
		for (const d of [...corpus("conformance"), ...corpus("full")]) { let s: any = HL.INITIAL; for (const l of d) { s = cj.tokenizeLine(l, s, 0).ruleStack; add(s); } }
		for (const seed of TARGET.lines.openers) { let s: any = HL.INITIAL; for (const l of seed.split("\n")) { s = cj.tokenizeLine(l, s, 0).ruleStack; add(s); } }
		let ffStates = 0, checks = 0, failures = 0, firstFail: any = null;
		const kinds: Record<string, number> = {};
		const alphabet: number[] = [];
		for (let c = 0x20; c < 0x7f; c++) alphabet.push(c);
		alphabet.push(9, 11, 12, 13, 0, 0xa0, 0x2028, 0x2029, 0xfeff, 0x301, 0xd83d, 0xde00, 0x660, 0xff11, 0x212a, 0x17f, 0xe9);
		let seed = 777 >>> 0;
		const rnd = () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		for (const s of states.values()) {
			const ff = cj.fastForwardTriggers(s);
			if (ff === null) continue;
			ffStates++;
			const key = s.contentNameScopesList.getScopeNames().slice(-1)[0] + " | " + [...ff.triggers].map((c: number) => String.fromCharCode(c)).join("");
			kinds[key] = (kinds[key] ?? 0) + 1;
			const allowed = alphabet.filter(c => !ff.triggers.has(c));
			const near = ["]=]", "]==", "``", "param", " param", "}", "$", "--", "[[", "a]", "]"].filter(w => ![...w].some(ch => ff.triggers.has(ch.charCodeAt(0))));
			for (let i = 0; i < 1200; i++) {
				const len = Math.floor(rnd() * 48);
				let line = "";
				while (line.length < len) line += rnd() < 0.15 && near.length ? near[Math.floor(rnd() * near.length)]! : String.fromCharCode(allowed[Math.floor(rnd() * allowed.length)]!);
				if (ff.lineHasTrigger(line)) { failures++; firstFail ??= { reason: "lineHasTrigger true on a trigger-free line", line }; continue; }
				const r = cj.tokenizeLine(line, s, 0);
				const scopes = s.contentNameScopesList.getScopeNames().join(" ");
				const ok = r.tokens.length === 1 && r.tokens[0].startIndex === 0 && r.tokens[0].scopes.join(" ") === scopes && r.ruleStack === s;
				const p = cj.tokenizeLinePacked(line, s);
				const want = ff.role !== 0 && line.length > 0 ? `0,${(line.length << 8 | ff.role) >>> 0}` : "";
				const okPacked = pairsKey(p.pairs) === want && p.endState === s;
				checks++;
				if (!ok || !okPacked) { failures++; firstFail ??= { state: cj.stateId(s), line, tokens: r.tokens.length, same: r.ruleStack === s, okPacked }; }
			}
			// Every trigger must be able to matter or be a superset: a line of only that trigger is checked to run normally.
			for (const t of ff.triggers) if (!ff.lineHasTrigger(String.fromCharCode(t))) { failures++; firstFail ??= { reason: "lineHasTrigger false on a trigger", t }; }
		}
		// Before any tokenize: a fresh grammar must compile on demand and give the same sets for the same states.
		const fresh = (await candGrammar(engine === "js" ? await jsLib() : onigLib())).grammar;
		let freshSame = 0, freshDiff = 0;
		for (const s of states.values()) {
			const a = cj.fastForwardTriggers(s), b = fresh.fastForwardTriggers(s);
			const key = (x: any) => (x === null ? "null" : `${x.role}|${[...x.triggers].sort((p: number, q: number) => p - q).join(",")}`);
			if (key(a) === key(b)) freshSame++; else { freshDiff++; firstFail ??= { reason: "fresh grammar differs", state: cj.stateId(s) }; }
		}
		// A target with no openers has no state but the root, and is held to that.
		const nonRoot = s0(states);
		const rootOnly = TARGET.lines.openers.length === 0;
		if (rootOnly ? nonRoot !== null : nonRoot === null) fail(rootOnly ? `ff ${engine}: a state other than the root, and no openers for it` : `ff ${engine}: no state but the root`);
		// A foreign state whose rule id this grammar lacks fails closed.
		const probe = rootOnly ? states.values().next().value : nonRoot;
		const foreignNull = probe != null && fresh.fastForwardTriggers(Object.create(Object.getPrototypeOf(probe), { ...Object.getOwnPropertyDescriptors(probe), ruleId: { value: 999999 } })) === null;
		if (freshDiff || !foreignNull) failures++;
		res.engines[engine] = { statesSeen: states.size, fastForwardable: ffStates, checks, failures, firstFail, kinds, beforeFirstTokenize: { same: freshSame, differ: freshDiff, foreignStateNull: foreignNull } };
		if (failures) fail(`ff ${engine}`);
		if (ffStates === 0) fail(`ff ${engine}: no fast-forwardable state found`);
	}
	out.results = res;
} else if (mode === "guards") {
	const docs = corpus("conformance");
	const results: any = {};
	for (const [from, to] of [["synthetic", "fonts"], ["fonts", "synthetic"], ["none", "synthetic"]] as const) {
		const r = await relGrammar(THEMES[from]), c = await candGrammar(await jsLib(), THEMES[from]);
		let mismatches = 0, lines = 0;
		for (const doc of docs.slice(0, 20)) {
			let sr: any = rel.INITIAL, sc: any = HL.INITIAL, sp: any = HL.INITIAL;
			const half = doc.length >> 1;
			doc.forEach((line, li) => {
				if (li === half) { r.registry.setTheme(THEMES[to] ?? { settings: [] }); c.registry.setTheme(THEMES[to] ?? { settings: [] }); }
				const a = r.grammar.tokenizeLine2(line, sr, 0), b = c.inner.tokenizeLine2(line, sc, 0);
				const at = r.grammar.tokenizeLine(line, sr, 0), p = c.grammar.tokenizeLinePacked(line, sp);
				sr = a.ruleStack; sc = b.ruleStack; sp = p.endState;
				const key = (x: any) => `${Array.from(x.tokens).join(",")}|${JSON.stringify(x.fonts)}|${project(x.ruleStack)}`;
				if (key(a) !== key(b) || pairsKey(p.pairs) !== pairsKey(refPack(at.tokens, line.length)) || project(p.endState) !== project(a.ruleStack)) mismatches++;
				lines++;
			});
			r.registry.setTheme(THEMES[from] ?? { settings: [] }); c.registry.setTheme(THEMES[from] ?? { settings: [] });
		}
		results[`themeChange ${from}->${to}`] = { lines, mismatches };
		if (mismatches) fail(`theme change ${from}->${to}`);
	}
	{
		const a = (await relGrammar(FONTS)).grammar, b = (await candGrammar(await jsLib(), FONTS)).inner;
		let h1 = 2166136261, h2 = 2166136261, fonts = 0;
		for (const doc of docs) {
			let sa: any = rel.INITIAL, sb: any = HL.INITIAL;
			for (const line of doc) {
				const x = a.tokenizeLine2(line, sa, 0), y = b.tokenizeLine2(line, sb, 0);
				h1 = fnv(h1, `${Array.from(x.tokens)}|${JSON.stringify(x.fonts)}`); h2 = fnv(h2, `${Array.from(y.tokens)}|${JSON.stringify(y.fonts)}`);
				fonts += x.fonts.length; sa = x.ruleStack; sb = y.ruleStack;
			}
		}
		results.fontTheme = { release: h1.toString(16), candidate: h2.toString(16), fonts };
		if (h1 !== h2 || fonts === 0) fail("font theme");
	}
	{
		// States alternated between two grammars that differ in embedded-language metadata (lean Registry: addGrammar).
		// addGrammar loads no dependencies in either registry, so the included grammars are added first.
		const configured = async (reg: any, raws: any[]) => { reg.setTheme(SYNTHETIC); for (const raw of raws.slice(1)) await reg.addGrammar(raw); return reg.addGrammar(raws[0], [], 7, { string: 9, comment: 11 }); };
		const relCfg = async () => configured(new rel.Registry({ onigLib: Promise.resolve(onigLib()), loadGrammar: async () => null }), releaseGrammars());
		const candCfg = async () => configured((new HL.Registry({ onigLib: Promise.resolve(await jsLib()), loadGrammar: async () => null }) as any)._r, rawGrammars());
		const relA = (await relGrammar(SYNTHETIC)).grammar, candA = (await candGrammar(await jsLib(), SYNTHETIC)).inner;
		const relB: any = await relCfg(), candB: any = await candCfg();
		let mismatches = 0, lines = 0;
		for (const doc of docs.slice(0, 20)) {
			let sr: any = rel.INITIAL, sc: any = HL.INITIAL;
			doc.forEach((line, li) => {
				const a = (li % 2 ? relB : relA).tokenizeLine2(line, sr, 0), b = (li % 2 ? candB : candA).tokenizeLine2(line, sc, 0);
				sr = a.ruleStack; sc = b.ruleStack;
				if (`${Array.from(a.tokens)}|${project(a.ruleStack)}` !== `${Array.from(b.tokens)}|${project(b.ruleStack)}`) mismatches++;
				lines++;
			});
		}
		results.alternatingGrammars = { lines, mismatches };
		if (mismatches) fail("alternating grammars");
	}
	{
		// BA fail-closed controls: each must throw instead of tokenizing differently.
		const expectThrow = async (label: string, code: string, f: () => Promise<unknown>) => {
			try { await f(); results[label] = "no throw"; fail(`BA control ${label}`); }
			catch (e: any) { results[label] = String(e?.message ?? e); if (!String(e?.message).includes(code)) fail(`BA control ${label}: ${e?.message}`); }
		};
		const others = () => rawGrammars().slice(1);
		const main = () => rawGrammars()[0];
		await expectThrow("getInjections option", "VTM_LEAN_INJECTIONS", async () => new HL.Registry({ onigLib: Promise.resolve(onigLib()), loadGrammar: async () => main(), getInjections: () => [] } as any));
		await expectThrow("grammar with injections", "VTM_LEAN_SELECTORS", async () => {
			const g = main(); g.injections = { [`L:${TARGET.scope}`]: { patterns: [{ match: "zzz", name: "invalid.test" }] } };
			const reg = new HL.Registry({ onigLib: Promise.resolve(onigLib()), loadGrammar: supplyGrammars([g, ...others()]) });
			(await reg.loadGrammar(g.scopeName))!.tokenizeLine("x", HL.INITIAL);
		});
		await expectThrow("external include", "VTM_LEAN_EXTERNAL_GRAMMAR", async () => {
			const g = main(); g.patterns = [{ include: "source.other" }, ...g.patterns];
			const reg = new HL.Registry({ onigLib: Promise.resolve(onigLib()), loadGrammar: supplyGrammars([g, ...others()]) });
			(await reg.loadGrammar(g.scopeName))!.tokenizeLine("x", HL.INITIAL);
		});
	}
	{
		// The pattern reader has no extended mode, so a pattern that turns it on must be declined, not read with its blanks as text
		const declined = (source: string) => compile(source).unbounded !== null && firstChars(source) === null;
		const extended = ["(?x) -? [0-9]+", "(?x: [0-9] )", "(?ix)a b", "(?x)\\\\ (?: u [0-9a-f]{4} )"];
		const kept = ["(?i)ab", "(?i:ab)", "(?-x)ab", "(?i-x:ab)"];
		results.extendedMode = {
			declined: extended.filter(declined),
			kept: kept.filter((source) => compile(source).unbounded === null),
		};
		if (results.extendedMode.declined.length !== extended.length) fail("extended mode read as plain text");
		if (results.extendedMode.kept.length !== kept.length) fail("a pattern without extended mode declined");
	}
	out.results = results;
} else if (mode === "edits240") {
	// Chained typing on the two longest corpus lines (240,177 and 243,004 units) with the provider on asset G (its
	// JavaScriptCore 8-bit copy made OnigString.content a non-identical equal string, which made recording quadratic
	// before 2026-10-03 16:50) and, for a target whose asset reproduces its sealed plan, with the reference provider. Every step is checked
	// against release+Oniguruma and the candidate's own full tokenize. Deterministic linearity guards per record:
	// read-bound DFA steps at most 8 per code unit, and no scanner call on another string than the line.
	const landed = TARGET.reproducesSealedPlan() ? toTextMateOnigLib(await landedFactory().create({ artifactBytes: new Uint8Array(readFileSync(SEALED_PLAN)) })) : null;
	const { REACH_WORK } = await import("../src/reach.ts");
	const { HL_RECORD_STATS } = await import("../src/incremental.ts");
	const ref = (await relGrammar()).grammar;
	const prelR = ref.tokenizeLine("local _ = 0", rel.INITIAL, 0).ruleStack;
	const res: any = { engines: {} };
	for (const engine of landed === null ? ["prov"] : ["prov", "landed"]) {
		const cj = (await candGrammar(engine === "prov" ? await jsLib() : landed)).grammar;
		const prelC = cj.tokenizeLine("local _ = 0", HL.INITIAL, 0).ruleStack;
		let seed = 4242 >>> 0;
		const rnd = () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		const row: any = { checks: 0, mismatches: 0, maxStepsPerUnit: 0, otherStringCalls: 0, first: null, recordVsPlainUnscored: [] as any[] };
		for (const [i, line] of longestLines(2).entries()) {
			REACH_WORK.steps = 0; HL_RECORD_STATS.otherStringCalls = 0;
			let t = performance.now(); let rec = cj.tokenizeLineRecorded(line, prelC).record; const recMs = performance.now() - t;
			t = performance.now(); cj.tokenizeLinePacked(line, prelC); const plainMs = performance.now() - t;
			row.maxStepsPerUnit = Math.max(row.maxStepsPerUnit, REACH_WORK.steps / line.length);
			row.otherStringCalls += HL_RECORD_STATS.otherStringCalls;
			row.recordVsPlainUnscored.push({ length: line.length, recordMs: +recMs.toFixed(1), plainMs: +plainMs.toFixed(1) });
			let cur = line, caret = line.length >> 1;
			const snippet = ' local q = f(a, "s") .. `t{u}` -- c [==[ z ]==]';
			for (let k = 0; k < 120; k++) {
				const u = rnd();
				let x: number, del: number, text: string;
				if (u < 0.75) { x = caret; del = 0; text = snippet[k % snippet.length]!; }
				else if (u < 0.9 && caret > 0) { x = caret - 1; del = 1; text = ""; }
				else { caret = Math.floor(rnd() * cur.length); x = caret; del = 0; text = "x"; }
				const c1 = cur.charCodeAt(x - 1), c2 = cur.charCodeAt(x + del - 1);
				if ((x > 0 && c1 >= 0xd800 && c1 <= 0xdbff) || (del > 0 && c2 >= 0xd800 && c2 <= 0xdbff)) continue;
				const nl = cur.slice(0, x) + text + cur.slice(x + del);
				const r = cj.retokenizeLineEdited(rec, nl, { start: x, oldEnd: x + del, newEnd: x + text.length });
				const a = ref.tokenizeLine(nl, prelR, 0);
				const own = cj.tokenizeLinePacked(nl, prelC);
				const ok = pairsKey(r.pairs) === pairsKey(refPack(a.tokens, nl.length)) && project(r.endState, false) === project(a.ruleStack, false) && r.endState === own.endState && pairsKey(own.pairs) === pairsKey(r.pairs);
				row.checks++;
				if (!ok) { row.mismatches++; row.first ??= { line: i, step: k, x }; }
				cur = nl; rec = r.record; caret = x + text.length;
			}
		}
		res.engines[engine] = row;
		if (row.mismatches) fail(`edits240 ${engine}`);
		if (row.maxStepsPerUnit > 8) fail(`edits240 ${engine}: read-bound work ${row.maxStepsPerUnit.toFixed(2)} steps per unit`);
		if (row.otherStringCalls) fail(`edits240 ${engine}: ${row.otherStringCalls} scanner calls not recognized as the recorded line`);
	}
	out.results = res;
} else if (mode === "sliced") {
	// tokenizeLineSliced in tiny slices (step(0) stops every 32 iterations), interleaved with other tokenization in
	// the same grammar (another sliced job, packed and object tokenizeLine calls) between steps.
	const ref = (await relGrammar()).grammar;
	const cj = (await candGrammar(await jsLib())).grammar;
	const prelR = ref.tokenizeLine("local _ = 0", rel.INITIAL, 0).ruleStack, prelC = cj.tokenizeLine("local _ = 0", HL.INITIAL, 0).ruleStack;
	const noise = corpus("conformance").flat().filter(l => l.length > 0).slice(0, 4000);
	let noiseAt = 0;
	const disturb = () => { let s: any = HL.INITIAL; for (let k = 0; k < 3; k++) { const l = noise[noiseAt++ % noise.length]!; s = (k & 1 ? cj.tokenizeLinePacked(l, s).endState : cj.tokenizeLine(l, s, 0).ruleStack); } };
	const cases: { label: string; line: string; er: any; ec: any }[] = [];
	for (const name of T5_SHAPES) { const full = shapeLine(name); if (!full) continue; for (const n of [16000, 64000]) { const line = cut(full, n); if (!pastDepth(name, line)) cases.push({ label: `${name}@${n}`, line, er: prelR, ec: prelC }); } }
	for (const [i, l] of longestLines(2).entries()) cases.push({ label: `longest${i}`, line: l, er: prelR, ec: prelC });
	{
		const docs = corpus("conformance");
		for (const d of docs.slice(0, 12)) { let er: any = rel.INITIAL, ec: any = HL.INITIAL; for (const [li, l] of d.entries()) { if (li % 9 === 0 && l.length > 0) cases.push({ label: `corpus ${li}`, line: l, er, ec }); er = ref.tokenizeLine(l, er, 0).ruleStack; ec = cj.tokenizeLine(l, ec, 0).ruleStack; } }
		cases.push({ label: "first line", line: "#!/usr/bin/env luau -- shebang", er: rel.INITIAL, ec: HL.INITIAL });
	}
	let mismatches = 0, slicesTotal = 0, first: any = null;
	const rows: any[] = [];
	for (const c of cases) {
		const a = ref.tokenizeLine(c.line, c.er, 0);
		const want = pairsKey(refPack(a.tokens, c.line.length)), wantState = project(a.ruleStack, false);
		const own = cj.tokenizeLinePacked(c.line, c.ec);
		// Two jobs at once: the second runs a different line between the first one's steps.
		const job = cj.tokenizeLineSliced(c.line, c.ec);
		const other = cj.tokenizeLineSliced(noise[(noiseAt * 7) % noise.length]!, HL.INITIAL);
		let slices = 0;
		while (!job.step(0)) { slices++; disturb(); other.step(0); if (slices > 1e6) throw new Error("no progress"); }
		other.cancel();
		const r = job.result();
		const ok = pairsKey(r.pairs) === want && project(r.endState, false) === wantState && r.endState === own.endState && pairsKey(own.pairs) === want;
		slicesTotal += slices + 1;
		if (!ok) { mismatches++; first ??= { label: c.label, len: c.line.length, slices }; }
		if (c.line.length >= 16000) rows.push({ label: c.label, length: c.line.length, slices: slices + 1, ok });
	}
	// Real deadlines: 0.5 ms budgets on the 64k shapes.
	let deadlineRuns = 0;
	for (const c of cases.filter(x => x.line.length >= 64000)) {
		const job = cj.tokenizeLineSliced(c.line, c.ec);
		while (!job.step(performance.now() + 0.5)) disturb();
		const a = ref.tokenizeLine(c.line, c.er, 0);
		if (pairsKey(job.result().pairs) !== pairsKey(refPack(a.tokens, c.line.length))) { mismatches++; first ??= { label: `${c.label} deadline` }; }
		deadlineRuns++;
	}
	out.results = { cases: cases.length, slicesTotal, deadlineRuns, mismatches, first, rows };
	if (mismatches) fail("sliced");
} else if (mode === "codec") {
	// serializeState / deserializeState: round trip in one registry, across registries (another realm), and the
	// value-equal fallback under a different theme.
	const docs = [...corpus("conformance"), ...corpus("full")];
	const A = (await candGrammar(await jsLib())).grammar, B = (await candGrammar(onigLib())).grammar, C = (await candGrammar(await jsLib(), SYNTHETIC)).grammar;
	let lines = 0, sameRealm = 0, crossRealm = 0, fallback = 0, cloneFail = 0, first: any = null;
	const seen = new Set<number>();
	for (const d of docs) {
		let sa: any = HL.INITIAL, sb: any = HL.INITIAL;
		for (const l of d) {
			sa = A.tokenizeLine(l, sa, 0).ruleStack; sb = B.tokenizeLine(l, sb, 0).ruleStack;
			lines++;
			const data = A.serializeState(sa);
			const cloned = structuredClone(data);
			if (JSON.stringify(cloned) !== JSON.stringify(data)) cloneFail++;
			if (A.deserializeState(cloned) !== sa) { sameRealm++; first ??= { what: "same realm", line: l }; }
			if (B.deserializeState(cloned) !== sb) { crossRealm++; first ??= { what: "cross realm", line: l }; }
			if (!seen.has(A.stateId(sa))) {
				seen.add(A.stateId(sa));
				const c = C.deserializeState(cloned);
				if (JSON.stringify(C.serializeState(c)) !== JSON.stringify(data)) { fallback++; first ??= { what: "fallback", line: l }; }
			}
		}
	}
	const initialOk = A.serializeState(HL.INITIAL) === null && A.deserializeState(null) === HL.INITIAL;
	out.results = { lines, distinctStates: seen.size, sameRealmNotIdentical: sameRealm, crossRealmNotIdentical: crossRealm, fallbackNotValueEqual: fallback, cloneFail, initialOk, first };
	if (sameRealm || crossRealm || fallback || cloneFail || !initialOk) fail("codec");
} else if (mode === "included") {
	// The main grammar never asks for another root, so the closure checks leave the other roots out.
	const roots = TARGET.roots.slice(1);
	const known = TARGET.grammarTexts().map(text => JSON.parse(text).scopeName as string).filter(scope => !roots.includes(scope));
	const recording = (raws: any[], calls: string[]) => { const supply = supplyGrammars(raws); return (scope: string) => { calls.push(scope); return supply(scope); }; };
	const results: any = {};
	const relCalls: string[] = [];
	await new rel.Registry({ onigLib: Promise.resolve(onigLib()), loadGrammar: recording(releaseGrammars(), relCalls) }).loadGrammar(TARGET.scope);
	for (const [name, mod] of [["full", HL], ["core", Core]] as const) {
		const r: any = (results[name] = {});
		const calls: string[] = [];
		const grammar: any = await new mod.Registry({ onigLib: Promise.resolve(onigLib()), loadGrammar: recording(rawGrammars(), calls) }).loadGrammar(TARGET.scope);
		r.requests = { release: relCalls, candidate: calls };
		if (relCalls.join() !== calls.join() || [...new Set(calls)].sort().join() !== [...known].sort().join()) fail(`${name}: loader requests`);
		// The entry tokenizes the target's own corpus to the recorded hash with every grammar loaded this way.
		r.hash = hashPass(mod.INITIAL, grammar, corpus("conformance"), 1).hash;
		if (r.hash !== TARGET.expected("conformance").hash) fail(`${name}: hash ${r.hash}`);
		// Each other root, served by this asset's grammars and plans, tokenizes its own target's corpus to that target's hash.
		r.roots = {};
		for (const scope of roots) {
			const own = targetOfScope(scope);
			const g: any = await new mod.Registry({ onigLib: Promise.resolve(await jsLib()), loadGrammar: supplyGrammars(rawGrammars()) }).loadGrammar(scope);
			const hash = hashPass(mod.INITIAL, g, own.corpus("conformance").map(f => splitLines(f.text)), 1).hash;
			r.roots[scope] = hash;
			if (hash !== own.expected("conformance").hash) fail(`${name}: root ${scope} hash ${hash}`);
		}
		r.closed = {};
		for (const missing of known.slice(1)) {
			const supplied = rawGrammars().filter(g => g.scopeName !== missing);
			try {
				const g: any = await new mod.Registry({ onigLib: Promise.resolve(onigLib()), loadGrammar: supplyGrammars(supplied) }).loadGrammar(TARGET.scope);
				g.tokenizeLine("x", mod.INITIAL);
				r.closed[missing] = "no throw"; fail(`${name}: ${missing} missing, no throw`);
			} catch (e: any) { r.closed[missing] = String(e?.message ?? e); if (!String(e?.message).includes("VTM_LEAN_EXTERNAL_GRAMMAR")) fail(`${name}: ${missing} missing: ${e?.message}`); }
		}
		const unknownCalls: string[] = [];
		const unknown = await new mod.Registry({ onigLib: Promise.resolve(onigLib()), loadGrammar: recording(rawGrammars(), unknownCalls) }).loadGrammar("source.nothing");
		r.unknown = { result: unknown, calls: unknownCalls };
		if (unknown !== null || unknownCalls.join() !== "source.nothing") fail(`${name}: unknown initial scope`);
	}
	// What failing closed protects against: without an included grammar the release skips the include and tokenizes on.
	// The corpus need not reach an include (Luau's conformance has no luwu fence), so each included grammar also gets
	// a witness: the fenced block comment both pair grammars embed it through.
	if (known.length > 1) {
		const full = (await relGrammar()).grammar;
		const skip: any = await new rel.Registry({ onigLib: Promise.resolve(onigLib()), loadGrammar: supplyGrammars(releaseGrammars().slice(0, 1)) }).loadGrammar(TARGET.scope);
		const differing = (docs: readonly (readonly string[])[]) => {
			let n = 0;
			for (const lines of docs) {
				let a: any = rel.INITIAL, b: any = rel.INITIAL;
				for (const line of lines) {
					const x = full.tokenizeLine(line, a, 0), y = skip.tokenizeLine(line, b, 0);
					if (JSON.stringify(x.tokens) !== JSON.stringify(y.tokens)) n++;
					a = x.ruleStack; b = y.ruleStack;
				}
			}
			return n;
		};
		const witness: Record<string, number> = {};
		for (const scope of known.slice(1)) witness[scope] = differing([["--[[", "```" + scope.replace(/^source\./, ""), "local value = 1", "```", "]]"]]);
		results.releaseSkipDifferingLines = { corpus: differing(corpus("conformance")), witness };
		for (const [scope, n] of Object.entries(witness)) if (n === 0) fail(`release skip control: no ${scope} witness line differs`);
	}
	out.results = results;
} else if (mode === "mutation") {
	const docs = corpus("conformance");
	const { grammar } = await candGrammar(await jsLib());
	const oracle = (await relGrammar()).grammar;
	let attempts = 0, threw = 0, silent = 0, laterLineMismatches = 0, lines = 0;
	for (const doc of docs) {
		let st: any = HL.INITIAL, so: any = rel.INITIAL;
		for (const line of doc) {
			const r = grammar.tokenizeLine(line, st, 0); st = r.ruleStack;
			const o = oracle.tokenizeLine(line, so, 0); so = o.ruleStack;
			if (JSON.stringify(r.tokens) !== JSON.stringify(o.tokens)) laterLineMismatches++;
			lines++;
			for (const t of r.tokens) for (const m of [(a: string[]) => a.push("x"), (a: string[]) => { a[0] = "x"; }, (a: string[]) => { a.length = 0; }, (a: string[]) => a.splice(0, 1)]) {
				attempts++; const snap = t.scopes.join(" ");
				try { m(t.scopes as string[]); if (t.scopes.join(" ") !== snap) silent++; } catch (e) { if (e instanceof TypeError) threw++; else throw e; }
			}
		}
	}
	out.results = { lines, attempts, threwTypeError: threw, changedSilently: silent, laterLineMismatches };
	if (silent || laterLineMismatches) fail("scopes mutation");
} else throw new Error(`mode ${mode}`);

out.ok = !failed; out.ended = new Date().toISOString();
console.log(JSON.stringify(out));
process.exit(failed ? 1 : 0);
