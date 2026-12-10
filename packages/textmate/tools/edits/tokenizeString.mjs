import { readFileSync, writeFileSync } from "node:fs";
const f = process.argv[2];
let s = readFileSync(f, "utf8");
const rep = (a, b, n = 1) => { const k = s.split(a).length - 1; if (k !== n) throw new Error(`expected ${n} got ${k}: ${a.slice(0, 90)}`); s = s.split(a).join(b); };

rep("import { BeginEndRule, BeginWhileRule, CaptureRule, CompiledRule, endRuleId, MatchRule, Rule, RuleId, whileRuleId } from '../rule';",
`import { BeginEndRule, BeginWhileRule, CaptureRule, CompiledRule, endRuleId, MatchRule, Rule, RuleId, whileRuleId, HL_LAST } from '../rule';
import { HL_MATCH_RULE_NO_FRAME } from '../localDeps';`);

rep("class TokenizeStringResult {",
`/** Fork: set by Grammar._tokenize for the duration of a state-only line. */
export const HL_STATE_ONLY = { on: false };

/**
 * Fork: called at the top of every top-level scanNext iteration; returning true stops the line there
 * (stopped = true). Read and cleared on entry, so nested retokenize calls never see it.
 */
export const HL_ITER: { hook: ((linePos: number, stack: StateStackImpl, anchorPosition: number, isFirstLine: boolean) => boolean) | null; stopped: boolean } = { hook: null, stopped: false };

class TokenizeStringResult {`);

rep("\tcheckWhileConditions: boolean,\n\ttimeLimit: number\n): TokenizeStringResult {",
	"\tcheckWhileConditions: boolean,\n\ttimeLimit: number,\n\tinitialAnchorPosition: number = -1\n): TokenizeStringResult {\n\tconst hook = HL_ITER.hook;\n\tif (hook !== null) {\n\t\tHL_ITER.hook = null;\n\t\tHL_ITER.stopped = false;\n\t}");
rep("\tlet STOP = false;\n\tlet anchorPosition = -1;", "\tlet STOP = false;\n\tlet anchorPosition = initialAnchorPosition;");
rep("\tconst startTime = Date.now();\n\twhile (!STOP) {\n\t\tif (timeLimit !== 0) {\n\t\t\tconst elapsedTime = Date.now() - startTime;\n\t\t\tif (elapsedTime > timeLimit) {\n\t\t\t\treturn new TokenizeStringResult(stack, true);\n\t\t\t}\n\t\t}\n\t\tscanNext(); // potentially modifies linePos && anchorPosition",
	"\t// Fork: Date.now only with a time limit.\n\tconst startTime = timeLimit !== 0 ? Date.now() : 0;\n\twhile (!STOP) {\n\t\tif (timeLimit !== 0) {\n\t\t\tconst elapsedTime = Date.now() - startTime;\n\t\t\tif (elapsedTime > timeLimit) {\n\t\t\t\treturn new TokenizeStringResult(stack, true);\n\t\t\t}\n\t\t}\n\t\tif (hook !== null && hook(linePos, stack, anchorPosition, isFirstLine)) {\n\t\t\tHL_ITER.stopped = true;\n\t\t\treturn new TokenizeStringResult(stack, false);\n\t\t}\n\t\tscanNext(); // potentially modifies linePos && anchorPosition");
rep("\t\tconst captureIndices: IOnigCaptureIndex[] = r.captureIndices;\n\t\tconst matchedRuleId = r.ruleId;",
	"\t\tconst captureIndices: IOnigCaptureIndex[] = r.captureIndices;\n\t\tconst matchedRuleId = HL_LAST.ruleId as RuleId | typeof endRuleId;");

// match rules: no transient frame; IC for the name push
rep(`			const beforePush = stack;
			// push it on the stack rule
			const scopeName = _rule.getName(lineText.content, captureIndices);
			const nameScopesList = stack.contentNameScopesList!.pushAttributed(
				scopeName,
				grammar
			);
			stack = stack.push(`,
`			// Fork: a match rule whose captures never retokenize pushes and pops a frame nobody observes.
			if (_rule instanceof MatchRule && _rule.hlNoRetokenize && HL_MATCH_RULE_NO_FRAME) {
				if (!HL_STATE_ONLY.on) {
					const matchScopes = _rule.hlPushName(stack.contentNameScopesList!, lineText.content, captureIndices, grammar);
					handleCapturesHl(grammar, lineText, isFirstLine, null, matchScopes, lineTokens, lineFonts, _rule.captures, captureIndices);
					produceScopes(lineTokens, lineFonts, matchScopes, captureIndices[0].end);
				}
				if (!hasAdvanced) {
					stack = stack.safePop();
					produce(stack, lineLength);
					STOP = true;
					return;
				}
				if (captureIndices[0].end > linePos) {
					linePos = captureIndices[0].end;
					isFirstLine = false;
				}
				return;
			}

			const beforePush = stack;
			// push it on the stack rule
			const nameScopesList = _rule.hlPushName(stack.contentNameScopesList!, lineText.content, captureIndices, grammar);
			stack = stack.push(`);
rep(`				const contentName = pushedRule.getContentName(
					lineText.content,
					captureIndices
				);
				const contentNameScopesList = nameScopesList.pushAttributed(
					contentName,
					grammar
				);`,
	"\t\t\t\tconst contentNameScopesList = pushedRule.hlPushContentName(nameScopesList, lineText.content, captureIndices, grammar);", 2);

// matchRuleOrInjections: keep the rule-id slot right when injections exist
rep(`	const injectionResult = matchInjections(injections, grammar, lineText, isFirstLine, linePos, stack, anchorPosition);
	if (!injectionResult) {
		// No injections matched => early return
		return matchResult;
	}

	if (!matchResult) {
		// Only injections matched => early return
		return injectionResult;
	}`,
`	const mainRuleId = HL_LAST.ruleId;
	const injectionResult = matchInjections(injections, grammar, lineText, isFirstLine, linePos, stack, anchorPosition);
	HL_LAST.ruleId = mainRuleId;
	if (!injectionResult) {
		// No injections matched => early return
		return matchResult;
	}

	if (!matchResult) {
		// Only injections matched => early return
		HL_LAST.ruleId = injectionResult.ruleId;
		return injectionResult;
	}`);
rep("\t\t// injection won!\n\t\treturn injectionResult;", "\t\t// injection won!\n\t\tHL_LAST.ruleId = injectionResult.ruleId;\n\t\treturn injectionResult;");
rep("interface IMatchResult {\n\treadonly captureIndices: IOnigCaptureIndex[];\n\treadonly ruleId: RuleId | typeof endRuleId;\n}",
	"// Fork: the matched rule id travels in HL_LAST.ruleId.\ninterface IMatchResult {\n\treadonly captureIndices: IOnigCaptureIndex[];\n}");

// matchRule: no {ruleScanner, findOptions} object; per-frame scanner cache; raw result
rep("\tconst rule = stack.getRule(grammar);\n\tconst { ruleScanner, findOptions } = prepareRuleSearch(rule, grammar, stack.endRule, isFirstLine, linePos === anchorPosition);",
	"\tconst rule = stack.getRule(grammar);\n\t// Fork: no wrapper object per scan; the frame caches its compiled scanner.\n\tconst ruleScanner = UseOnigurumaFindOptions ? rule.compile(grammar, stack.endRule) : stack.hlScanner(rule, grammar, isFirstLine, linePos === anchorPosition);\n\tconst findOptions = UseOnigurumaFindOptions ? getFindOptions(isFirstLine, linePos === anchorPosition) : FindOption.None;");
rep("\tconst r = ruleScanner.findNextMatchSync(lineText, linePos, findOptions);\n\n\tif (DebugFlags.InDebugMode) {\n\t\tconst elapsedMillis",
	"\tconst r = ruleScanner.findNextMatchRaw(lineText, linePos, findOptions);\n\n\tif (DebugFlags.InDebugMode) {\n\t\tconst elapsedMillis");
rep("console.log(`matched rule id: ${r.ruleId} from", "console.log(`matched rule id: ${HL_LAST.ruleId} from");
rep("\t// Lean e3: CompiledRule already returns { ruleId, captureIndices }.\n\treturn r;", "\treturn r;");

// handleCaptures: closure-free and re-entrant
rep("function handleCaptures(grammar: Grammar, lineText: OnigString, isFirstLine: boolean, stack: StateStackImpl, lineTokens: LineTokens, lineFonts: LineFonts | null, captures: (CaptureRule | null)[], captureIndices: IOnigCaptureIndex[]): void {",
`function handleCaptures(grammar: Grammar, lineText: OnigString, isFirstLine: boolean, stack: StateStackImpl, lineTokens: LineTokens, lineFonts: LineFonts | null, captures: (CaptureRule | null)[], captureIndices: IOnigCaptureIndex[]): void {
	// Fork: captures never change the outer state (a retokenized capture runs on a discarded clone).
	if (captures.length === 0 || HL_STATE_ONLY.on) {
		return;
	}
	handleCapturesHl(grammar, lineText, isFirstLine, stack, stack.contentNameScopesList, lineTokens, lineFonts, captures, captureIndices);
}

function produceScopes(lineTokens: LineTokens, lineFonts: LineFonts | null, scopesList: AttributedScopeStack | null, endIndex: number): void {
	lineTokens.produceFromScopes(scopesList, endIndex);
	if (lineFonts !== null) {
		lineFonts.produceFromScopes(scopesList, endIndex);
	}
}

// Fork: one scope stack shared by every call; a nested retokenize call works above its caller's segment.
const HL_LS_SCOPES: (AttributedScopeStack | null)[] = [];
const HL_LS_END: number[] = [];
let HL_LS_TOP = 0;

/** handleCaptures without closures or per-call arrays. stack may be null only when no capture retokenizes. */
function handleCapturesHl(grammar: Grammar, lineText: OnigString, isFirstLine: boolean, stack: StateStackImpl | null, baseScopes: AttributedScopeStack | null, lineTokens: LineTokens, lineFonts: LineFonts | null, captures: (CaptureRule | null)[], captureIndices: IOnigCaptureIndex[]): void {
	if (captures.length === 0) {
		return;
	}
	const lineTextContent = lineText.content;
	const len = Math.min(captures.length, captureIndices.length);
	const maxEnd = captureIndices[0].end;
	const base = HL_LS_TOP;
	let top = base;

	for (let i = 0; i < len; i++) {
		const captureRule = captures[i];
		if (captureRule === null) {
			continue;
		}
		const captureIndex = captureIndices[i];
		if (captureIndex.length === 0) {
			continue;
		}
		if (captureIndex.start > maxEnd) {
			break;
		}
		while (top > base && HL_LS_END[top - 1] <= captureIndex.start) {
			produceScopes(lineTokens, lineFonts, HL_LS_SCOPES[top - 1], HL_LS_END[top - 1]);
			top--;
		}
		produceScopes(lineTokens, lineFonts, top > base ? HL_LS_SCOPES[top - 1] : baseScopes, captureIndex.start);

		if (captureRule.retokenizeCapturedWithRuleId) {
			const nameScopesList = captureRule.hlPushName(stack!.contentNameScopesList!, lineTextContent, captureIndices, grammar);
			const contentNameScopesList = captureRule.hlPushContentName(nameScopesList, lineTextContent, captureIndices, grammar);
			const stackClone = stack!.push(captureRule.retokenizeCapturedWithRuleId, captureIndex.start, -1, false, null, nameScopesList, contentNameScopesList);
			const onigSubStr = grammar.createOnigString(lineTextContent.substring(0, captureIndex.end));
			HL_LS_TOP = top;
			_tokenizeString(grammar, onigSubStr, (isFirstLine && captureIndex.start === 0), captureIndex.start, stackClone, lineTokens, lineFonts, false, /* no time limit */0);
			HL_LS_TOP = base;
			disposeOnigString(onigSubStr);
			continue;
		}

		if (captureRule.getName(lineTextContent, captureIndices) !== null) {
			HL_LS_SCOPES[top] = captureRule.hlPushName(top > base ? HL_LS_SCOPES[top - 1]! : baseScopes!, lineTextContent, captureIndices, grammar);
			HL_LS_END[top] = captureIndex.end;
			top++;
		}
	}

	while (top > base) {
		produceScopes(lineTokens, lineFonts, HL_LS_SCOPES[top - 1], HL_LS_END[top - 1]);
		top--;
	}
	HL_LS_TOP = base;
}

function handleCapturesOriginal(grammar: Grammar, lineText: OnigString, isFirstLine: boolean, stack: StateStackImpl, lineTokens: LineTokens, lineFonts: LineFonts | null, captures: (CaptureRule | null)[], captureIndices: IOnigCaptureIndex[]): void {`);
writeFileSync(f, s);
console.log("tokenizeString.ts ok");
{
	let t = readFileSync(f, "utf8");
	const a = t.indexOf("function handleCapturesOriginal(");
	const b = t.indexOf("export class LocalStackElement");
	if (a < 0 || b < 0 || b < a) throw new Error("original handleCaptures not found");
	t = t.slice(0, a) + t.slice(b);
	writeFileSync(f, t);
	console.log("removed original handleCaptures");
}
