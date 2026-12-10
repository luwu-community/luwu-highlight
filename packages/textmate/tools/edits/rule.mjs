import { readFileSync, writeFileSync } from "node:fs";
const f = process.argv[2];
let s = readFileSync(f, "utf8");
const rep = (a, b, n = 1) => { const k = s.split(a).length - 1; if (k !== n) throw new Error(`expected ${n} got ${k}: ${a.slice(0, 80)}`); s = s.split(a).join(b); };
// IC: one-entry (parent, internKey) -> child cache per rule for constant names
rep("\tpublic getName(lineText: string | null, captureIndices: IOnigCaptureIndex[] | null): string | null {\n\t\tif (!this._nameIsCapturing",
`\t// Fork: one-entry push caches, valid only for the same parent node and the grammar's current intern key.
\tprivate _icNameParent: unknown = undefined;
\tprivate _icNameKey: unknown = undefined;
\tprivate _icNameChild: unknown = undefined;
\tprivate _icContentParent: unknown = undefined;
\tprivate _icContentKey: unknown = undefined;
\tprivate _icContentChild: unknown = undefined;

\t/** parent.pushAttributed(this.getName(lineText, captureIndices), grammar), cached when the name is constant. */
\tpublic hlPushName<S extends HlScopeNode<S, G>, G extends { internKey: object }>(parent: S, lineText: string, captureIndices: IOnigCaptureIndex[], grammar: G): S {
\t\tif (this._nameIsCapturing || !HL_SCOPE_PUSH_CACHE) {
\t\t\treturn parent.pushAttributed(this.getName(lineText, captureIndices), grammar);
\t\t}
\t\tif (parent === this._icNameParent && grammar.internKey === this._icNameKey) {
\t\t\treturn this._icNameChild as S;
\t\t}
\t\tconst child = parent.pushAttributed(this._name, grammar);
\t\tthis._icNameParent = parent;
\t\tthis._icNameKey = grammar.internKey;
\t\tthis._icNameChild = child;
\t\treturn child;
\t}

\tpublic hlPushContentName<S extends HlScopeNode<S, G>, G extends { internKey: object }>(parent: S, lineText: string, captureIndices: IOnigCaptureIndex[], grammar: G): S {
\t\tif (this._contentNameIsCapturing || !HL_SCOPE_PUSH_CACHE) {
\t\t\treturn parent.pushAttributed(this.getContentName(lineText, captureIndices), grammar);
\t\t}
\t\tif (parent === this._icContentParent && grammar.internKey === this._icContentKey) {
\t\t\treturn this._icContentChild as S;
\t\t}
\t\tconst child = parent.pushAttributed(this._contentName, grammar);
\t\tthis._icContentParent = parent;
\t\tthis._icContentKey = grammar.internKey;
\t\tthis._icContentChild = child;
\t\treturn child;
\t}

\tpublic getName(lineText: string | null, captureIndices: IOnigCaptureIndex[] | null): string | null {\n\t\tif (!this._nameIsCapturing`);
rep("import { IncludeReferenceKind, parseInclude } from './grammar/grammarDependencies';\n",
`import { IncludeReferenceKind, parseInclude } from './grammar/grammarDependencies';
import { HL_SCOPE_PUSH_CACHE } from './localDeps';

/** Fork: the structural part of AttributedScopeStack that the push caches need. */
export interface HlScopeNode<S, G> {
	pushAttributed(scopePath: string | null, grammar: G): S;
}
`);
// MatchRule: precomputed flag, true when no capture retokenizes
rep("\tconstructor($location: ILocation | undefined, id: RuleId, name: string | undefined, match: string, captures: (CaptureRule | null)[]) {\n\t\tsuper($location, id, name, null);\n\t\tthis._match = new RegExpSource(match, this.id);\n\t\tthis.captures = captures;\n\t\tthis._cachedCompiledPatterns = null;\n\t}",
"\t// Fork: no capture retokenizes, so the transient match frame is never observed.\n\tpublic readonly hlNoRetokenize: boolean;\n\n\tconstructor($location: ILocation | undefined, id: RuleId, name: string | undefined, match: string, captures: (CaptureRule | null)[]) {\n\t\tsuper($location, id, name, null);\n\t\tthis._match = new RegExpSource(match, this.id);\n\t\tthis.captures = captures;\n\t\tthis._cachedCompiledPatterns = null;\n\t\tthis.hlNoRetokenize = !captures.some(c => c !== null && !!c.retokenizeCapturedWithRuleId);\n\t}");
// CompiledRule: raw result plus rule-id slot; one funnel for every scanner call (scan log for S3 read bounds)
rep("export class CompiledRule<TRuleId = RuleId | typeof endRuleId> {\n\tprivate readonly scanner: OnigScanner;\n\n\tconstructor(onigLib: IOnigLib, private readonly regExps: string[], private readonly rules: TRuleId[]) {",
`/** Fork: rule id of the last raw match, read by the caller right after the call. */
export const HL_LAST: { ruleId: RuleId | typeof endRuleId | typeof whileRuleId } = { ruleId: endRuleId };

/** Fork: optional observer of every scanner call (intra-line incremental read bounds). */
export const HL_SCAN: { log: ((rule: CompiledRule<any>, string: string | OnigString, startPosition: number, result: IOnigMatch | null) => void) | null } = { log: null };

export class CompiledRule<TRuleId = RuleId | typeof endRuleId> {
\tprivate readonly scanner: OnigScanner;
\t/** Fork: lazily built read-bound data owned by src/incremental.ts. */
\tpublic hlReach: unknown = undefined;

\tconstructor(onigLib: IOnigLib, public readonly regExps: string[], private readonly rules: TRuleId[]) {`);
rep("\tfindNextMatchSync(\n\t\tstring: string | OnigString,\n\t\tstartPosition: number,\n\t\toptions: OrMask<FindOption>\n\t): IFindNextMatchResult<TRuleId> | null {\n\t\tconst result = this.scanner.findNextMatchSync(string, startPosition, options);\n\t\tif (!result) {",
`\t/** Fork: the engine's own result; the matched rule id goes to HL_LAST. */
\tfindNextMatchRaw(string: string | OnigString, startPosition: number, options: OrMask<FindOption>): IOnigMatch | null {
\t\tconst result = this.scanner.findNextMatchSync(string, startPosition, options);
\t\tconst log = HL_SCAN.log;
\t\tif (log !== null) {
\t\t\tlog(this, string, startPosition, result);
\t\t}
\t\tif (result) {
\t\t\tHL_LAST.ruleId = this.rules[result.index] as any;
\t\t}
\t\treturn result;
\t}

\tfindNextMatchSync(
\t\tstring: string | OnigString,
\t\tstartPosition: number,
\t\toptions: OrMask<FindOption>
\t): IFindNextMatchResult<TRuleId> | null {
\t\tconst result = this.findNextMatchRaw(string, startPosition, options);
\t\tif (!result) {`);
writeFileSync(f, s);
console.log("rule.ts ok");
