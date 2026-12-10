// The parts of tools/exactness.ts, on the target LUWU_HL_TARGET names. Oracle: release vscode-textmate 9.3.2 with
// pinned onig.wasm and the (?WDS) prefix, grammars from parseRawGrammar (tools/shared/oracle.ts).
import { readFileSync } from "node:fs";

import { createSealedJsProviderFactory as landedFactory } from "@luwu/highlight-provider/landed/provider.ts";

import { supplyGrammars } from "../../textmate/src/supply.ts";
import { verifySealedMatcherArtifact, isEngineInitFailure, decodeAsset, type AssetG } from "../src/artifact.ts";
import { createBoundedExecutor } from "../src/bounded/index.ts";
import { buildComplexTypeBoundaryIndex, compileComplexType } from "../src/bounded/complexTypeBoundaryIndex.ts";
import { createComplexTypeScopeEnd } from "../src/bounded/complexTypeScopeEnd.ts";
import type { BoundedWork } from "../src/bounded/shared.ts";
import { nativeStartFor } from "../src/combined.ts";
import { UNFROZEN_CAPTURES } from "../src/features.ts";
import { createSealedJsProviderFactory, loadAssetGrammars, providerGrammars } from "../src/index.ts";
import { createSealedJsProviderFactoryForTesting } from "../src/provider.testing.ts";
import { createMatchSubject } from "../src/subject.ts";
import { toTextMateOnigLib } from "../src/textMateAdapter.ts";
import { replay } from "./bench/pure.ts";
import { loadTrace } from "./bench/trace.ts";
export { loadTrace };
import { splitLines } from "../../../tools/shared/corpus.ts";
import { TM, onigLib, oracleGrammar as loadOracleGrammar, releaseGrammars, tokenHash } from "../../../tools/shared/oracle.ts";
import { SEALED_PLAN } from "../../../tools/shared/paths.ts";
import { TARGET, type LeftOut } from "../../../tools/shared/targets.ts";
import { withoutUnreadFields } from "./assetG/unread.ts";

const PIN = TARGET.pin();
type Mode = "guarded" | "native";
type Result = { ok: boolean } & Record<string, unknown>;

/** A corpus set of the target as lines per document. */
export function corpus(name: string): string[][] {
  return TARGET.corpus(name).map((f) => splitLines(f.text));
}

// ---------- engines ----------
const assetBytes = () => TARGET.assetBytes();
let oracleGrammar: any = null;
export async function loadOracle() {
  oracleGrammar = await loadOracleGrammar();
}
async function grammarFor(raws: readonly unknown[], lib: any) {
  const registry = new TM.Registry({ onigLib: Promise.resolve(lib), loadGrammar: supplyGrammars(raws) });
  const grammar = await registry.loadGrammar(TARGET.scope);
  if (grammar === null) throw new Error("GRAMMAR");
  return grammar;
}
export async function providerFor(mode: Mode): Promise<any> {
  return createSealedJsProviderFactoryForTesting({ guardMode: mode }, PIN).create({ artifactBytes: assetBytes() });
}
/** Release vscode-textmate on this provider, with the grammars the provider verified in asset G. */
async function jsGrammar(mode: Mode) {
  const provider = await providerFor(mode);
  return grammarFor(providerGrammars(provider), toTextMateOnigLib(provider));
}

// ---------- hashing and the full state projection ----------
function fnv(h: number, s: string) { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h; }
function fnv2(s: string): [number, number] {
  let a = 2166136261, b = 0x2c9277b5;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619) >>> 0; b = Math.imul(b ^ c, 0x01000193) >>> 0; b = (b ^ (b >>> 13)) >>> 0; }
  return [a, b];
}
function chain(a: any): unknown[] {
  const out: unknown[] = [];
  for (let x = a; x; x = x.parent) out.push([x.scopePath?.scopeName, x.tokenAttributes]);
  return out;
}
/** Every field of 9.3.2's StateStackImpl, both scope lists in full, per frame. */
export function project(s: any): string {
  const frames: unknown[] = [];
  for (let e = s; e; e = e.parent) {
    frames.push([e.ruleId, e.endRule, e.depth, e.beginRuleCapturedEOL, e._enterPos, e._anchorPos,
      chain(e.nameScopesList), chain(e.contentNameScopesList), e.contentNameScopesList === e.nameScopesList]);
  }
  return JSON.stringify(frames);
}
interface LineDigests { a: Uint32Array; b: Uint32Array; hash: string; lines: number }
function pass(grammar: any, docs: string[][]): LineDigests {
  let lines = 0;
  for (const d of docs) lines += d.length;
  const a = new Uint32Array(lines), b = new Uint32Array(lines);
  let h = 2166136261, k = 0;
  for (const doc of docs) {
    let stack = TM.INITIAL;
    for (const line of doc) {
      const r = grammar.tokenizeLine(line, stack, 0);
      for (const t of r.tokens) h = fnv(h, `${t.startIndex}:${t.scopes.join(" ")};`);
      h = fnv(h, "\n");
      const eq = stack === TM.INITIAL ? "i" : `${r.ruleStack.equals(stack) ? 1 : 0}${stack.equals(r.ruleStack) ? 1 : 0}`;
      [a[k], b[k]] = fnv2(`${JSON.stringify(r.tokens)}|${project(r.ruleStack)}|${eq}`);
      stack = r.ruleStack;
      k += 1;
    }
  }
  return { a, b, hash: h.toString(16), lines };
}
const oracleCache = new Map<string, LineDigests>();

/** The token hash of the oracle on a corpus set. */
export function oracleTokenHash(name: string): string {
  return tokenHash(oracleGrammar, TM.INITIAL, TARGET.corpus(name)).hash;
}

/** Tokens and full-projection states of every line against the oracle, and the oracle's hash against the recorded one. */
export async function checkCorpus(name: string, mode: Mode): Promise<Result> {
  const docs = corpus(name);
  const expected = TARGET.expected(name).hash;
  let oracle = oracleCache.get(name);
  if (oracle === undefined) oracleCache.set(name, oracle = pass(oracleGrammar, docs));
  const js = pass(await jsGrammar(mode), docs);
  let stateMismatches = 0, first: number | null = null;
  for (let i = 0; i < js.lines; i++) if (js.a[i] !== oracle.a[i] || js.b[i] !== oracle.b[i]) { stateMismatches++; first ??= i; }
  return {
    ok: stateMismatches === 0 && js.hash === oracle.hash && oracle.hash === expected,
    lines: js.lines, tokenHash: js.hash, oracleHash: oracle.hash, expected, stateMismatches, firstMismatchLine: first,
  };
}

export async function checkReplay(name: string, mode: Mode): Promise<Result> {
  const trace = loadTrace(name);
  const provider = await providerFor(mode);
  const engine = { createScanner: (s: string[]) => provider.createOnigScanner(s), createString: (s: string) => provider.createOnigString(s) };
  const first = replay(trace, engine, true);
  const second = replay(trace, engine, true);
  return { ok: first.mismatches === 0 && second.mismatches === 0, calls: first.calls, firstPass: first.mismatches, secondPass: second.mismatches, firstMismatch: first.firstMismatch ?? second.firstMismatch };
}

/** Every returned capture is mutated after the check, each call is repeated, and no capture object is handed out twice. */
export async function checkMutation(name: string): Promise<Result> {
  const trace = loadTrace(name);
  let mismatches = 0, shared = 0, repeats = 0, rejected = 0;
  for (const mode of ["guarded", "native"] as const) {
    const provider = await providerFor(mode);
    const scanners = trace.scanners.map((s) => provider.createOnigScanner(s));
    const seen = new WeakSet<object>();
    let current = -1, str: any = null;
    const { calls, results } = trace;
    const verify = (r: any, offset: number) => {
      let o = offset;
      const idx = results[o++]!;
      if (idx === -1) return r === null;
      if (r === null || r.index !== idx || r.captureIndices.length !== results[o]) return false;
      const n = results[o++]!;
      for (let k = 0; k < n; k++) {
        const c = r.captureIndices[k];
        if ((c.start | 0) !== results[o++] || (c.end | 0) !== results[o++] || c.length !== c.end - c.start) return false;
      }
      return true;
    };
    const mutate = (r: any) => {
      if (r === null) return;
      if (seen.has(r.captureIndices)) shared++;
      seen.add(r.captureIndices);
      try {
        for (const c of r.captureIndices) { if (seen.has(c)) shared++; seen.add(c); c.start += 1; c.end += 3; c.length = -7; }
        r.captureIndices.push({ start: 0, end: 0, length: 0 });
      } catch (error) {
        // The landed freeze (UNFROZEN_CAPTURES off) rejects writes to memoized results.
        if (UNFROZEN_CAPTURES || !(error instanceof TypeError)) throw error;
        rejected++;
      }
    };
    for (let i = 0; i < calls.length; i += 4) {
      const line = calls[i + 1]!;
      if (line !== current) { str?.dispose(); str = provider.createOnigString(trace.lines[line]!); current = line; }
      const scanner = scanners[calls[i]!]!;
      const r = scanner.findNextMatchSync(str, calls[i + 2]!, 0);
      if (!verify(r, calls[i + 3]!)) mismatches++;
      mutate(r);
      const again = scanner.findNextMatchSync(str, calls[i + 2]!, 0);
      repeats++;
      if (!verify(again, calls[i + 3]!)) mismatches++;
      mutate(again);
    }
    str?.dispose();
    for (const s of scanners) s.dispose();
  }
  // Unfrozen: every result owns fresh captures. Landed freeze: shared memo results are frozen, so only wrong results fail.
  return { ok: mismatches === 0 && (shared === 0 || !UNFROZEN_CAPTURES), unfrozen: UNFROZEN_CAPTURES, callsChecked: repeats * 2, mismatches, sharedObjects: shared, rejectedWrites: rejected };
}

// ---------- long-line shapes ----------
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const names = (n: number, prefix = "v") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
export function t5Shapes(): Record<string, (n: number) => string> {
  const rand = mulberry32(5);
  const words = "local x = y + f(a, b) -- c \"s\" 'q' [[l]] { k = v } :: T | U & V -> () .. ... type export class public private const self nil true 0x1F 1e5 😀 é".split(" ");
  return {
    callArgs: (n) => `local t = f(${names(n, "a").join(", ")})`,
    typeUnion: (n) => `type T = ${"A | ".repeat(n)}A`,
    typeTable: (n) => `local x: { ${Array.from({ length: n }, (_, i) => `k${i}: number`).join(", ")} } = nil`,
    castChain: (n) => `local x = y ${":: T ".repeat(n)}`,
    localNames: (n) => `local ${names(n).join(", ")}`,
    forNames: (n) => `for ${names(n).join(", ")} in pairs(t) do end`,
    classFields: (n) => `class C ${Array.from({ length: n }, (_, i) => `f${i}: number`).join(" ")} end`,
    spaces: (n) => `local x ${" ".repeat(n)}`,
    typeSpaces: (n) => `local x: T${" ".repeat(n)}`,
    comment: (n) => `x = 1 -- ${"word ".repeat(n)}`,
    longString: (n) => `x = "${"a\\n".repeat(n)}"`,
    longBracket: (n) => `x = [==[${"] ]=] ".repeat(n)}]==]`,
    // Luwu forms: the sources its grammar adds bounded families for.
    constNames: (n) => `const ${names(n).join(", ")}`,
    destructure: (n) => `const .{${names(n).join(", ")}} = t`,
    destructureSpaced: (n) => `local .${" ".repeat(n)}{ a, b ${" ".repeat(n)}} = t`,
    paramDefaults: (n) => `function f(${names(n, "p").map((p, i) => `${p} = ${i}`).join(", ")}) end`,
    primaryConstructor: (n) => `class C(${names(n, "p").map((p) => `public ${p}: number = 0`).join(", ")}) end`,
    implementsList: (n) => `class C implements ${names(n, "T").join(", ")}`,
    needsSpaces: (n) => `${" ".repeat(n)}needs ${" ".repeat(n)}T`,
    docLinks: (n) => `--- ${"[text](https://example.com/a) ".repeat(n)}`,
    docLinkOpen: (n) => `--- ${"[".repeat(n)}x](y`,
    attributeList: (n) => `@[${names(n, "a").join(", ")}] function f() end`,
    attributeArguments: (n) => `@[deprecated { ${names(n, "k").map((k) => `${k} = 1`).join(", ")} }, native] local x = 1`,
    finalFields: (n) => `trait T ${names(n, "f").map((f) => `final ${f}: number`).join(" ")} end`,
    publicFinal: (n) => `class C ${names(n, "f").map((f) => `public final const ${f}: number = 0`).join(" ")} end`,
    declareSpaces: (n) => `${" ".repeat(n)}declare ${" ".repeat(n)}x${" ".repeat(n)}: number`,
    declareFunctionSpaces: (n) => `${" ".repeat(n)}declare ${" ".repeat(n)}function f(): number`,
    random: (n) => { let s = ""; while (s.length < n * 4) s += words[Math.floor(rand() * words.length)] + " "; return s; },
    ...TARGET.lines.shapes,
  };
}
// Oniguruma is quadratic on several of these lines, so its answer is computed once for both lookbehind modes.
const longLineOracle = new Map<string, { line: string; tokens: string; state: string }>();
export async function checkLongLines(mode: Mode, max: number): Promise<Result> {
  const js = await jsGrammar(mode);
  const rows: unknown[] = [];
  const leftOut: LeftOut[] = [];
  let bad = 0;
  for (const [shape, make] of Object.entries(t5Shapes())) {
    for (let n = 1000; n <= max; n *= 2) {
      let want = longLineOracle.get(`${shape} ${n}`);
      if (want === undefined) {
        const line = make(n);
        const past = TARGET.leaveOut(`${shape} at n = ${n}`, line);
        if (past !== null) { leftOut.push(past); continue; }
        const a = oracleGrammar.tokenizeLine(line, TM.INITIAL, 0);
        longLineOracle.set(`${shape} ${n}`, want = { line, tokens: JSON.stringify(a.tokens), state: project(a.ruleStack) });
      }
      const b = js.tokenizeLine(want.line, TM.INITIAL, 0);
      if (want.tokens !== JSON.stringify(b.tokens) || want.state !== project(b.ruleStack)) { bad++; rows.push({ shape, n, length: want.line.length }); }
    }
  }
  return { ok: bad === 0, maxN: max, shapes: Object.keys(t5Shapes()).length, failing: rows, leftOut };
}

// ---------- bounded plans of the target's asset ----------
async function boundedPlans() {
  const verified = await verifySealedMatcherArtifact(assetBytes(), PIN);
  const asset = JSON.parse(new TextDecoder().decode(assetBytes())) as AssetG;
  return decodeAsset(asset, PIN).plans.flatMap((plan) => (plan.variantSpec === null ? [] : [{ ...verified.planForSource(plan.scannerSource)!, variantSpec: plan.variantSpec }]));
}
/** The bounded families the asset declares a spec for: a check of a family the asset never declares has nothing to check. */
function declaredFamilies(): Set<string> {
  const asset = JSON.parse(new TextDecoder().decode(assetBytes())) as AssetG;
  return new Set((asset.v ?? PIN.variants ?? []).map((spec) => spec.family));
}
/** Oniguruma's match start for one source from every start of an input, -1 for none. */
function oracleStarts(scanner: any, lib: any, input: string): Int32Array {
  const starts = new Int32Array(input.length + 1);
  const string = lib.createOnigString(input);
  for (let s = 0; s <= input.length; s++) starts[s] = scanner.findNextMatchSync(string, s, 0)?.captureIndices[0].start ?? -1;
  string.dispose();
  return starts;
}

// ---------- the lazy complex-type table against Oniguruma, in every query order ----------
export async function checkLazyTable(): Promise<Result> {
  const lib = await onigLib();
  const inputs: string[] = [];
  const add = (s: string) => inputs.push(s);
  for (const line of new Set(loadTrace("conformance").lines)) add(line);
  for (const [i, line] of [...new Set(loadTrace("full").lines)].entries()) if (i % 5 === 0) add(line);
  const shapes = t5Shapes();
  for (const make of Object.values(shapes)) { add(make(1000)); add(make(2000)); }
  const decision = ["", " ", "\t", "\n", ")", ",", "}", "]", "&", "|", ";", "*", "+", "%", "^", "/", "~", "=", "-", ">", "`", ".", "..", "...", "@", "type", "export", "export ", "declare ", "extern ", "and", "elseif", "private", "public", "trait", "x", "x.y", "_a1", "(", "[", ":", "+=", "..=", "==", "Ā", "😀"];
  const rand = mulberry32(11);
  for (let i = 0; i < 20000; i++) {
    let s = "";
    const n = Math.floor(rand() * 10);
    for (let k = 0; k < n; k++) s += decision[Math.floor(rand() * decision.length)];
    add(s);
  }
  for (const a of decision) for (const b of decision) for (const c of ["", " ", "\n", "x", ")", "type", "end"]) { add(a + b + c); add(`\n${a}${b}${c}\n`); }
  const FAMILY = "luwu-complex-type-scope-end-v2";
  const declared = declaredFamilies().has(FAMILY);
  const complex = (await boundedPlans()).flatMap((plan) => (plan.variantSpec.family === FAMILY ? [{ plan, spec: plan.variantSpec }] : []));
  let tables = 0, queries = 0, mismatches = 0, boundViolations = 0, observedCalls = 0, maxPerUnit = 0;
  let first: string | null = null;
  for (const { plan, spec } of complex) {
    const scanner = lib.createOnigScanner([plan.scannerSource]);
    const compiled = compileComplexType(spec);
    for (const [index, input] of inputs.entries()) {
      const want = oracleStarts(scanner, lib, input);
      const n = input.length;
      const orders: number[][] = [
        Array.from({ length: n + 1 }, (_, i) => i),
        Array.from({ length: n + 1 }, (_, i) => n - i),
      ];
      const shuffled = orders[0]!.slice();
      for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!]; }
      orders.push(shuffled);
      const sparse = orders[0]!.filter(() => rand() < 0.2);
      orders.push([...sparse, ...orders[0]!]);
      for (const order of orders) {
        const lazy = buildComplexTypeBoundaryIndex(input, compiled);
        tables++;
        for (const s of order) {
          queries++;
          if (lazy.successorAt(nativeStartFor(input, s), undefined) !== want[s]) { mismatches++; first ??= `variant ${plan.variant} ${JSON.stringify(input.slice(0, 60))} start ${s}`; }
        }
      }
      // Work bound of the observed executor (the family declares 128n + 256 per call), queries ascending as a scanner makes them.
      if (index % 7 !== 0) continue;
      let last: BoundedWork | null = null;
      const executor = createComplexTypeScopeEnd(spec, plan.variant, (work) => { last = work; });
      const subject = createMatchSubject(input);
      for (let s = 0; s <= input.length; s += 1 + Math.floor(rand() * 3)) {
        executor.match(subject, s);
        observedCalls++;
        const w = last as BoundedWork | null;
        if (w === null || w.total > 128 * input.length + 256) boundViolations++;
        if (w !== null && input.length > 0) maxPerUnit = Math.max(maxPerUnit, w.total / input.length);
      }
    }
    scanner.dispose();
  }
  return { ok: mismatches === 0 && boundViolations === 0 && (complex.length > 0) === declared, declared, variants: complex.length, inputs: inputs.length, tables, queries, mismatches, first, observedCalls, boundViolations, maxWorkPerUnit: +maxPerUnit.toFixed(2) };
}

// ---------- every bounded variant of the asset against Oniguruma, on corpus lines ----------
export async function checkBounded(): Promise<Result> {
  const lib = await onigLib();
  const plans = await boundedPlans();
  const lines = [...new Set(loadTrace("conformance").lines)];
  for (const make of Object.values(t5Shapes())) lines.push(make(300));
  let calls = 0, mismatches = 0;
  let first: string | null = null;
  const families: Record<string, number> = {};
  for (const plan of plans) {
    families[plan.variantSpec.family] = (families[plan.variantSpec.family] ?? 0) + 1;
    const scanner = lib.createOnigScanner([plan.scannerSource]);
    const ours = createBoundedExecutor(plan);
    for (const line of lines) {
      const string = lib.createOnigString(line), subject = createMatchSubject(line);
      for (let s = 0; s <= line.length; s++) {
        calls++;
        const x = JSON.stringify(scanner.findNextMatchSync(string, s, 0)?.captureIndices ?? null);
        const y = JSON.stringify(ours.match(subject, s)?.captureIndices ?? null);
        if (x !== y) { mismatches++; first ??= `variant ${plan.variant} ${JSON.stringify(line.slice(0, 50))} @${s}: ${x} vs ${y}`; }
      }
      string.dispose();
    }
    scanner.dispose();
  }
  const declared = declaredFamilies().size;
  return { ok: mismatches === 0 && (plans.length > 0) === (declared > 0), declared, variants: plans.length, families, lines: lines.length, calls, mismatches, first };
}

// ---------- the 8-bit line copy (JavaScriptCore; width observed with bun:jsc) ----------
export async function checkEightBitCopy(): Promise<Result> {
  const jsc: any = await import(/* bundlers: Bun only */ "bun:" + "jsc");
  const lines: string[] = loadTrace("conformance").lines;
  // Deliver every line 16-bit, as text sliced from a document holding one unit above 0xff.
  const host = "Ā" + lines.join("");
  let at = 1;
  const wide = lines.map((l) => { const s = host.slice(at, at + l.length); at += l.length; return s; });
  const provider = await providerFor("guarded");
  const flat = /x/g;
  let unequal = 0, eightBit = 0, latin1 = 0, wideIn = 0;
  for (const line of wide) {
    const owned = provider.createOnigString(line);
    const copy: string = owned.content;
    flat.lastIndex = 0;
    flat.test(copy);
    if (copy !== line) unequal++;
    if (/[^\u0000-ÿ]/.test(line)) { owned.dispose(); continue; }
    latin1++;
    if (/16Bit:\(1\)/.test(jsc.jscDescribe(line)) || !/8Bit:\(1\)/.test(jsc.jscDescribe(line))) wideIn++;
    if (/8Bit:\(1\)/.test(jsc.jscDescribe(copy))) eightBit++;
    owned.dispose();
  }
  provider.dispose();
  return { ok: unequal === 0 && eightBit === latin1, lines: wide.length, latin1Lines: latin1, deliveredNot8Bit: wideIn, storedEightBit: eightBit, unequal };
}

// ---------- asset, identity, grammar export and failure classification ----------
async function rejection(f: () => Promise<unknown>): Promise<{ code: string; engineInit: boolean } | null> {
  try { await f(); return null; } catch (error) { return { code: String((error as Error)?.message ?? error), engineInit: isEngineInitFailure(error) }; }
}
/** The first rule of a raw grammar with a match or begin source, and that field: altering any one source alters the key list. */
function firstSource(grammar: any): [rule: any, field: "match" | "begin"] {
  const rules: any[] = [...(grammar.patterns ?? []), ...Object.values(grammar.repository ?? {})];
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (typeof rule?.match === "string") return [rule, "match"];
    if (typeof rule?.begin === "string") return [rule, "begin"];
    rules.push(...(rule?.patterns ?? []));
  }
  throw new Error("HL_NO_SOURCE: the grammar has no match or begin");
}
/** Runs f with JSON.parse altering every parsed asset G, to stand in for an environment that reads it differently. */
async function withAlteredAsset<T>(alter: (asset: any) => void, f: () => Promise<T>): Promise<T> {
  const nativeParse = JSON.parse;
  (JSON as any).parse = (text: string, reviver?: any) => {
    const value = nativeParse(text, reviver);
    if (value && typeof value === "object" && value.g && value.k) alter(value);
    return value;
  };
  try { return await f(); } finally { (JSON as any).parse = nativeParse; }
}
export async function checkAsset(): Promise<Result> {
  const bytes = assetBytes();
  const factory = () => createSealedJsProviderFactory(PIN);
  const results: Record<string, unknown> = {};
  let ok = true;
  const expect = (name: string, cond: boolean, detail: unknown) => { results[name] = { ok: cond, detail }; if (!cond) ok = false; };
  const canonical = (value: unknown): string => JSON.stringify(value, (_k, v) =>
    v !== null && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v);

  const provider = await factory().create({ artifactBytes: bytes });
  const identity = provider.identity as any;
  expect("identity names the pinned artifact",
    identity.artifact.artifactSha256 === PIN.artifact.sha256 && identity.artifact.payloadSha256 === PIN.artifact.payloadSha256 &&
    identity.artifactByteLength === PIN.artifact.byteLength && identity.artifact.sourceGrammarSha256 === PIN.identity[2], identity);
  // A target that reproduces the sealed plan keeps the reference provider's identity.
  if (TARGET.reproducesSealedPlan()) {
    const landed = await landedFactory().create({ artifactBytes: new Uint8Array(readFileSync(SEALED_PLAN)) });
    expect("identity equals the reference provider's", JSON.stringify(identity) === JSON.stringify(landed.identity), landed.identity);
    landed.dispose();
  }
  const shipped = TARGET.omitUnreadFields ? releaseGrammars().map(withoutUnreadFields) : releaseGrammars();
  const raws = canonical(shipped);
  expect(`providerGrammars equals parseRawGrammar${TARGET.omitUnreadFields ? ", unread fields omitted" : ""}`, canonical(providerGrammars(provider)) === raws, null);
  expect("providerGrammars deep-frozen", providerGrammars(provider).every((g: any) => Object.isFrozen(g) && Object.isFrozen(g.repository)), null);
  expect(`loadAssetGrammars equals parseRawGrammar${TARGET.omitUnreadFields ? ", unread fields omitted" : ""}`, canonical(await loadAssetGrammars(bytes, PIN)) === raws, null);

  const short = await rejection(() => factory().create({ artifactBytes: bytes.slice(0, bytes.length - 1) }));
  expect("wrong size terminal", short?.code === "S3_ARTIFACT_SIZE" && !short.engineInit, short);
  const tampered = bytes.slice();
  tampered[tampered.length >> 1]! ^= 1;
  const hash = await rejection(() => factory().create({ artifactBytes: tampered }));
  expect("tampered byte terminal", hash?.code === "S3_ARTIFACT_HASH" && !hash.engineInit, hash);
  const grammarHash = await rejection(() => loadAssetGrammars(tampered, PIN));
  expect("loadAssetGrammars tampered terminal", grammarHash?.code === "S3_ARTIFACT_HASH" && !grammarHash.engineInit, grammarHash);

  // An engine that cannot compile one pattern: engine-init, so the selector restarts with Oniguruma.
  const NativeRegExp = globalThis.RegExp;
  const plans = decodeAsset(JSON.parse(new TextDecoder().decode(bytes)), PIN).plans;
  const victim = plans[plans.length >> 1]!.pattern;
  (globalThis as any).RegExp = function (this: unknown, source: string, flags?: string) {
    if (source === victim && flags === "dgv") throw new SyntaxError("simulated engine");
    return new NativeRegExp(source, flags);
  };
  let compile: Awaited<ReturnType<typeof rejection>>;
  try { compile = await rejection(() => factory().create({ artifactBytes: bytes })); }
  finally { (globalThis as any).RegExp = NativeRegExp; }
  expect("compile failure engine-init", compile?.code === "S3_ARTIFACT_PLAN" && compile.engineInit, compile);

  // A parse that alters one grammar source: the key-list binding fails at init (engine-init), not mid-document.
  const keys = await withAlteredAsset((asset) => { const [rule, field] = firstSource(asset.g); rule[field] += "x"; }, () => rejection(() => factory().create({ artifactBytes: bytes })));
  expect("key binding engine-init", keys?.code === "S3_ARTIFACT_KEYS" && keys.engineInit, keys);
  // An asset whose build found no exact form for a key: the provider declines at init, and the grammars stay readable.
  const fallback = await withAlteredAsset((asset) => { asset.p[0] = 1; }, async () => ({
    create: await rejection(() => factory().create({ artifactBytes: bytes })),
    grammars: (await loadAssetGrammars(bytes, PIN)).length,
  }));
  expect("fallback entry engine-init", fallback.create?.code === "S3_ARTIFACT_FALLBACK" && fallback.create.engineInit && fallback.grammars === TARGET.grammarPaths.length, fallback);
  // A bounded entry without its spec cannot be served; an asset with no bounded entry gets one.
  const noSpec = await withAlteredAsset((asset) => {
    delete asset.v;
    const at = asset.p.findIndex((entry: unknown) => entry !== null && entry !== 1);
    if (!Array.isArray(asset.p[at])) asset.p[at] = [asset.p[at], 0];
  }, () => rejection(() => createSealedJsProviderFactory({ ...PIN, variants: [] }).create({ artifactBytes: bytes })));
  expect("bounded entry without a spec engine-init", noSpec?.code === "S3_ARTIFACT_SHAPE" && noSpec.engineInit, noSpec);

  let unknown: string | null = null;
  try { provider.createOnigScanner(["(?<nothing>x)"]); } catch (error) { unknown = (error as Error).message; }
  expect("unknown source", unknown === "S3_UNKNOWN_SCANNER_SOURCE", unknown);
  provider.dispose();
  let disposed: string | null = null;
  try { providerGrammars(provider); } catch (error) { disposed = (error as Error).message; }
  expect("providerGrammars after dispose", disposed === "S3_PROVIDER_DISPOSED", disposed);
  return { ok, target: TARGET.name, assetBytes: bytes.length, checks: results };
}
