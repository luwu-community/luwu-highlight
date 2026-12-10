/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { DebugFlags, UseOnigurumaFindOptions } from '../debug';
import type { LineTokens, StateStackImpl, LineFonts } from './grammar';
import { disposeOnigString, FindOption, IOnigCaptureIndex, OnigString } from '../onigLib';
import { BeginEndRule, BeginWhileRule, CaptureRule, CompiledRule, endRuleId, MatchRule, Rule, RuleId, whileRuleId, HL_LAST } from '../rule';
import { HL_MATCH_RULE_NO_FRAME } from '../localDeps';
import { performanceNow } from '../utils';
import type { AttributedScopeStack, Grammar, Injection } from './grammar';

/** Fork: set by Grammar._tokenize for the duration of a state-only line. */
export const HL_STATE_ONLY = { on: false };

/**
 * Fork: called at the top of every top-level scanNext iteration; returning true stops the line there
 * (stopped = true). Read and cleared on entry, so nested retokenize calls never see it.
 */
export const HL_ITER: { hook: ((linePos: number, stack: StateStackImpl, anchorPosition: number, isFirstLine: boolean) => boolean) | null; stopped: boolean } = { hook: null, stopped: false };

class TokenizeStringResult {
	constructor(
		public readonly stack: StateStackImpl,
		public readonly stoppedEarly: boolean
	) { }
}

/**
 * Tokenize a string
 * @param grammar
 * @param lineText
 * @param isFirstLine
 * @param linePos
 * @param stack
 * @param lineTokens
 * @param checkWhileConditions
 * @param timeLimit Use `0` to indicate no time limit
 * @returns the StackElement or StackElement.TIME_LIMIT_REACHED if the time limit has been reached
 */
 export function _tokenizeString(
	grammar: Grammar,
	lineText: OnigString,
	isFirstLine: boolean,
	linePos: number,
	stack: StateStackImpl,
	lineTokens: LineTokens,
	lineFonts: LineFonts | null,
	checkWhileConditions: boolean,
	timeLimit: number,
	initialAnchorPosition: number = -1
): TokenizeStringResult {
	const hook = HL_ITER.hook;
	if (hook !== null) {
		HL_ITER.hook = null;
		HL_ITER.stopped = false;
	}
	// Lean e1: font-free themes skip the per-token font pass (lineFonts is null).
	const produce = lineFonts === null
		? (stack: StateStackImpl, endIndex: number): void => {
			lineTokens.produce(stack, endIndex);
		}
		: (stack: StateStackImpl, endIndex: number): void => {
			lineTokens.produce(stack, endIndex);
			lineFonts!.produce(stack, endIndex);
		};
	const lineLength = lineText.content.length;

	let STOP = false;
	let anchorPosition = initialAnchorPosition;

	if (checkWhileConditions) {
		const whileCheckResult = _checkWhileConditions(
			grammar,
			lineText,
			isFirstLine,
			linePos,
			stack,
			lineTokens,
			lineFonts
		);
		stack = whileCheckResult.stack;
		linePos = whileCheckResult.linePos;
		isFirstLine = whileCheckResult.isFirstLine;
		anchorPosition = whileCheckResult.anchorPosition;
	}

	// Fork: Date.now only with a time limit.
	const startTime = timeLimit !== 0 ? Date.now() : 0;
	while (!STOP) {
		if (timeLimit !== 0) {
			const elapsedTime = Date.now() - startTime;
			if (elapsedTime > timeLimit) {
				return new TokenizeStringResult(stack, true);
			}
		}
		if (hook !== null && hook(linePos, stack, anchorPosition, isFirstLine)) {
			HL_ITER.stopped = true;
			return new TokenizeStringResult(stack, false);
		}
		scanNext(); // potentially modifies linePos && anchorPosition
	}

	return new TokenizeStringResult(stack, false);

	function scanNext(): void {
		if (DebugFlags.InDebugMode) {
			console.log("");
			console.log(
				`@@scanNext ${linePos}: |${lineText.content
					.substr(linePos)
					.replace(/\n$/, "\\n")}|`
			);
		}
		const r = matchRuleOrInjections(
			grammar,
			lineText,
			isFirstLine,
			linePos,
			stack,
			anchorPosition
		);

		if (!r) {
			if (DebugFlags.InDebugMode) {
				console.log("  no more matches.");
			}
			// No match
			produce(stack, lineLength);
			STOP = true;
			return;
		}

		const captureIndices: IOnigCaptureIndex[] = r.captureIndices;
		const matchedRuleId = HL_LAST.ruleId as RuleId | typeof endRuleId;

		const hasAdvanced =
			captureIndices && captureIndices.length > 0
				? captureIndices[0].end > linePos
				: false;

		if (matchedRuleId === endRuleId) {
			// We matched the `end` for this rule => pop it
			const poppedRule = <BeginEndRule>stack.getRule(grammar);

			if (DebugFlags.InDebugMode) {
				console.log(
					"  popping " +
						poppedRule.debugName +
						" - " +
						poppedRule.debugEndRegExp
				);
			}

			produce(stack, captureIndices[0].start);
			stack = stack.withContentNameScopesList(stack.nameScopesList!);
			handleCaptures(
				grammar,
				lineText,
				isFirstLine,
				stack,
				lineTokens,
				lineFonts,
				poppedRule.endCaptures,
				captureIndices
			);
			produce(stack, captureIndices[0].end);

			// pop
			const popped = stack;
			stack = stack.parent!;
			anchorPosition = popped.getAnchorPos();

			if (!hasAdvanced && popped.getEnterPos() === linePos) {
				// Grammar pushed & popped a rule without advancing
				if (DebugFlags.InDebugMode) {
					console.error(
						"[1] - Grammar is in an endless loop - Grammar pushed & popped a rule without advancing"
					);
				}

				// See https://github.com/Microsoft/vscode-textmate/issues/12
				// Let's assume this was a mistake by the grammar author and the intent was to continue in this state
				stack = popped;

				produce(stack, lineLength);
				STOP = true;
				return;
			}
		} else {
			// We matched a rule!
			const _rule = grammar.getRule(matchedRuleId);

			produce(stack, captureIndices[0].start);

			// Fork: a match rule whose captures never retokenize pushes and pops a frame nobody observes.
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
			stack = stack.push(
				matchedRuleId,
				linePos,
				anchorPosition,
				captureIndices[0].end === lineLength,
				null,
				nameScopesList,
				nameScopesList
			);

			if (_rule instanceof BeginEndRule) {
				const pushedRule = _rule;
				if (DebugFlags.InDebugMode) {
					console.log(
						"  pushing " +
							pushedRule.debugName +
							" - " +
							pushedRule.debugBeginRegExp
					);
				}

				handleCaptures(
					grammar,
					lineText,
					isFirstLine,
					stack,
					lineTokens,
					lineFonts,
					pushedRule.beginCaptures,
					captureIndices
				);
				produce(stack, captureIndices[0].end);
				anchorPosition = captureIndices[0].end;

				const contentNameScopesList = pushedRule.hlPushContentName(nameScopesList, lineText.content, captureIndices, grammar);
				stack = stack.withContentNameScopesList(contentNameScopesList);

				if (pushedRule.endHasBackReferences) {
					stack = stack.withEndRule(
						pushedRule.getEndWithResolvedBackReferences(
							lineText.content,
							captureIndices
						)
					);
				}

				if (!hasAdvanced && beforePush.hasSameRuleAs(stack)) {
					// Grammar pushed the same rule without advancing
					if (DebugFlags.InDebugMode) {
						console.error(
							"[2] - Grammar is in an endless loop - Grammar pushed the same rule without advancing"
						);
					}
					stack = stack.pop()!;
					produce(stack, lineLength);
					STOP = true;
					return;
				}
			} else if (_rule instanceof BeginWhileRule) {
				const pushedRule = <BeginWhileRule>_rule;
				if (DebugFlags.InDebugMode) {
					console.log("  pushing " + pushedRule.debugName);
				}

				handleCaptures(
					grammar,
					lineText,
					isFirstLine,
					stack,
					lineTokens,
					lineFonts,
					pushedRule.beginCaptures,
					captureIndices
				);
				produce(stack, captureIndices[0].end);
				anchorPosition = captureIndices[0].end;
				const contentNameScopesList = pushedRule.hlPushContentName(nameScopesList, lineText.content, captureIndices, grammar);
				stack = stack.withContentNameScopesList(contentNameScopesList);

				if (pushedRule.whileHasBackReferences) {
					stack = stack.withEndRule(
						pushedRule.getWhileWithResolvedBackReferences(
							lineText.content,
							captureIndices
						)
					);
				}

				if (!hasAdvanced && beforePush.hasSameRuleAs(stack)) {
					// Grammar pushed the same rule without advancing
					if (DebugFlags.InDebugMode) {
						console.error(
							"[3] - Grammar is in an endless loop - Grammar pushed the same rule without advancing"
						);
					}
					stack = stack.pop()!;
					produce(stack, lineLength);
					STOP = true;
					return;
				}
			} else {
				const matchingRule = <MatchRule>_rule;
				if (DebugFlags.InDebugMode) {
					console.log(
						"  matched " +
							matchingRule.debugName +
							" - " +
							matchingRule.debugMatchRegExp
					);
				}

				handleCaptures(
					grammar,
					lineText,
					isFirstLine,
					stack,
					lineTokens,
					lineFonts,
					matchingRule.captures,
					captureIndices
				);
				produce(stack, captureIndices[0].end);

				// pop rule immediately since it is a MatchRule
				stack = stack.pop()!;

				if (!hasAdvanced) {
					// Grammar is not advancing, nor is it pushing/popping
					if (DebugFlags.InDebugMode) {
						console.error(
							"[4] - Grammar is in an endless loop - Grammar is not advancing, nor is it pushing/popping"
						);
					}
					stack = stack.safePop();
					produce(stack, lineLength);
					STOP = true;
					return;
				}
			}
		}

		if (captureIndices[0].end > linePos) {
			// Advance stream
			linePos = captureIndices[0].end;
			isFirstLine = false;
		}
	}
}

/**
 * Walk the stack from bottom to top, and check each while condition in this order.
 * If any fails, cut off the entire stack above the failed while condition. While conditions
 * may also advance the linePosition.
 */
function _checkWhileConditions(grammar: Grammar, lineText: OnigString, isFirstLine: boolean, linePos: number, stack: StateStackImpl, lineTokens: LineTokens, lineFonts: LineFonts | null): IWhileCheckResult {
	// Lean e1: font-free themes skip the per-token font pass (lineFonts is null).
	const produce = lineFonts === null
		? (stack: StateStackImpl, endIndex: number): void => {
			lineTokens.produce(stack, endIndex);
		}
		: (stack: StateStackImpl, endIndex: number): void => {
			lineTokens.produce(stack, endIndex);
			lineFonts!.produce(stack, endIndex);
		};
	let anchorPosition = (stack.beginRuleCapturedEOL ? 0 : -1);

	interface IWhileStack {
		readonly stack: StateStackImpl;
		readonly rule: BeginWhileRule;
	}

	const whileRules: IWhileStack[] = [];
	for (let node: StateStackImpl | null = stack; node; node = node.pop()) {
		const nodeRule = node.getRule(grammar);
		if (nodeRule instanceof BeginWhileRule) {
			whileRules.push({
				rule: nodeRule,
				stack: node
			});
		}
	}

	for (let whileRule = whileRules.pop(); whileRule; whileRule = whileRules.pop()) {
		const { ruleScanner, findOptions } = prepareRuleWhileSearch(whileRule.rule, grammar, whileRule.stack.endRule, isFirstLine, linePos === anchorPosition);
		const r = ruleScanner.findNextMatchSync(lineText, linePos, findOptions);
		if (DebugFlags.InDebugMode) {
			console.log('  scanning for while rule');
			console.log(ruleScanner.toString());
		}

		if (r) {
			const matchedRuleId = r.ruleId;
			if (matchedRuleId !== whileRuleId) {
				// we shouldn't end up here
				stack = whileRule.stack.pop()!;
				break;
			}
			if (r.captureIndices && r.captureIndices.length) {
				produce(whileRule.stack, r.captureIndices[0].start);
				handleCaptures(grammar, lineText, isFirstLine, whileRule.stack, lineTokens, lineFonts, whileRule.rule.whileCaptures, r.captureIndices);
				produce(whileRule.stack, r.captureIndices[0].end);
				anchorPosition = r.captureIndices[0].end;
				if (r.captureIndices[0].end > linePos) {
					linePos = r.captureIndices[0].end;
					isFirstLine = false;
				}
			}
		} else {
			if (DebugFlags.InDebugMode) {
				console.log('  popping ' + whileRule.rule.debugName + ' - ' + whileRule.rule.debugWhileRegExp);
			}

			stack = whileRule.stack.pop()!;
			break;
		}
	}

	return { stack: stack, linePos: linePos, anchorPosition: anchorPosition, isFirstLine: isFirstLine };
}

interface IWhileCheckResult {
	readonly stack: StateStackImpl;
	readonly linePos: number;
	readonly anchorPosition: number;
	readonly isFirstLine: boolean;
}

function matchRuleOrInjections(grammar: Grammar, lineText: OnigString, isFirstLine: boolean, linePos: number, stack: StateStackImpl, anchorPosition: number): IMatchResult | null {
	// Look for normal grammar rule
	const matchResult = matchRule(grammar, lineText, isFirstLine, linePos, stack, anchorPosition);

	// Look for injected rules
	const injections = grammar.getInjections();
	if (injections.length === 0) {
		// No injections whatsoever => early return
		return matchResult;
	}

	const mainRuleId = HL_LAST.ruleId;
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
	}

	// Decide if `matchResult` or `injectionResult` should win
	const matchResultScore = matchResult.captureIndices[0].start;
	const injectionResultScore = injectionResult.captureIndices[0].start;

	if (injectionResultScore < matchResultScore || (injectionResult.priorityMatch && injectionResultScore === matchResultScore)) {
		// injection won!
		HL_LAST.ruleId = injectionResult.ruleId;
		return injectionResult;
	}
	return matchResult;
}

// Fork: the matched rule id travels in HL_LAST.ruleId.
interface IMatchResult {
	readonly captureIndices: IOnigCaptureIndex[];
}

function matchRule(grammar: Grammar, lineText: OnigString, isFirstLine: boolean, linePos: number, stack: StateStackImpl, anchorPosition: number): IMatchResult | null {
	const rule = stack.getRule(grammar);
	// Fork: no wrapper object per scan; the frame caches its compiled scanner.
	const ruleScanner = UseOnigurumaFindOptions ? rule.compile(grammar, stack.endRule) : stack.hlScanner(rule, grammar, isFirstLine, linePos === anchorPosition);
	const findOptions = UseOnigurumaFindOptions ? getFindOptions(isFirstLine, linePos === anchorPosition) : FindOption.None;

	let perfStart = 0;
	if (DebugFlags.InDebugMode) {
		perfStart = performanceNow();
	}

	const r = ruleScanner.findNextMatchRaw(lineText, linePos, findOptions);

	if (DebugFlags.InDebugMode) {
		const elapsedMillis = performanceNow() - perfStart;
		if (elapsedMillis > 5) {
			console.warn(`Rule ${rule.debugName} (${rule.id}) matching took ${elapsedMillis} against '${lineText}'`);
		}
		console.log(`  scanning for (linePos: ${linePos}, anchorPosition: ${anchorPosition})`);
		console.log(ruleScanner.toString());
		if (r) {
			console.log(`matched rule id: ${HL_LAST.ruleId} from ${r.captureIndices[0].start} to ${r.captureIndices[0].end}`);
		}
	}

	return r;
}

function matchInjections(injections: Injection[], grammar: Grammar, lineText: OnigString, isFirstLine: boolean, linePos: number, stack: StateStackImpl, anchorPosition: number): IMatchInjectionsResult | null {
	// The lower the better
	let bestMatchRating = Number.MAX_VALUE;
	let bestMatchCaptureIndices: IOnigCaptureIndex[] | null = null;
	let bestMatchRuleId: RuleId | typeof endRuleId;
	let bestMatchResultPriority: number = 0;

	const scopes = stack.contentNameScopesList!.getScopeNames();

	for (let i = 0, len = injections.length; i < len; i++) {
		const injection = injections[i];
		if (!injection.matcher(scopes)) {
			// injection selector doesn't match stack
			continue;
		}
		const rule = grammar.getRule(injection.ruleId);
		const { ruleScanner, findOptions } = prepareRuleSearch(rule, grammar, null, isFirstLine, linePos === anchorPosition);
		const matchResult = ruleScanner.findNextMatchSync(lineText, linePos, findOptions);
		if (!matchResult) {
			continue;
		}

		if (DebugFlags.InDebugMode) {
			console.log(`  matched injection: ${injection.debugSelector}`);
			console.log(ruleScanner.toString());
		}

		const matchRating = matchResult.captureIndices[0].start;
		if (matchRating >= bestMatchRating) {
			// Injections are sorted by priority, so the previous injection had a better or equal priority
			continue;
		}

		bestMatchRating = matchRating;
		bestMatchCaptureIndices = matchResult.captureIndices;
		bestMatchRuleId = matchResult.ruleId;
		bestMatchResultPriority = injection.priority;

		if (bestMatchRating === linePos) {
			// No more need to look at the rest of the injections.
			break;
		}
	}

	if (bestMatchCaptureIndices) {
		return {
			priorityMatch: bestMatchResultPriority === -1,
			captureIndices: bestMatchCaptureIndices,
			ruleId: bestMatchRuleId!
		};
	}

	return null;
}

interface IMatchInjectionsResult {
	readonly priorityMatch: boolean;
	readonly captureIndices: IOnigCaptureIndex[];
	readonly ruleId: RuleId | typeof endRuleId;
}

function prepareRuleSearch(rule: Rule, grammar: Grammar, endRegexSource: string | null, allowA: boolean, allowG: boolean): { ruleScanner: CompiledRule; findOptions: number; } {
	if (UseOnigurumaFindOptions) {
		const ruleScanner = rule.compile(grammar, endRegexSource);
		const findOptions = getFindOptions(allowA, allowG);
		return { ruleScanner, findOptions };
	}
	const ruleScanner = rule.compileAG(grammar, endRegexSource, allowA, allowG);
	return { ruleScanner, findOptions: FindOption.None };
}

function prepareRuleWhileSearch(rule: BeginWhileRule, grammar: Grammar, endRegexSource: string | null, allowA: boolean, allowG: boolean): { ruleScanner: CompiledRule<RuleId | typeof whileRuleId>; findOptions: number; } {
	if (UseOnigurumaFindOptions) {
		const ruleScanner = rule.compileWhile(grammar, endRegexSource);
		const findOptions = getFindOptions(allowA, allowG);
		return { ruleScanner, findOptions };
	}
	const ruleScanner = rule.compileWhileAG(grammar, endRegexSource, allowA, allowG);
	return { ruleScanner, findOptions: FindOption.None };
}

function getFindOptions(allowA: boolean, allowG: boolean): number {
	let options = FindOption.None;
	if (!allowA) {
		options |= FindOption.NotBeginString;
	}
	if (!allowG) {
		options |= FindOption.NotBeginPosition;
	}
	return options;
}

function handleCaptures(grammar: Grammar, lineText: OnigString, isFirstLine: boolean, stack: StateStackImpl, lineTokens: LineTokens, lineFonts: LineFonts | null, captures: (CaptureRule | null)[], captureIndices: IOnigCaptureIndex[]): void {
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

export class LocalStackElement {
	public readonly scopes: AttributedScopeStack;
	public readonly endPos: number;

	constructor(scopes: AttributedScopeStack, endPos: number) {
		this.scopes = scopes;
		this.endPos = endPos;
	}
}
