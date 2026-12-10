/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { DebugFlags } from '../debug';
import { HL_FRAME_SCANNER_CACHE } from '../localDeps';
import { EncodedTokenAttributes, FontAttribute, OptionalStandardTokenType, StandardTokenType, toOptionalTokenType } from '../encodedTokenAttributes';
import { IEmbeddedLanguagesMap, IGrammar, IToken, ITokenizeLineResult, ITokenizeLineResult2, ITokenTypeMap, StateStack, IFontInfo } from '../main';
import type { Matcher } from '../matcher';
// BA lean: selectors (injections, tokenTypes, bracket selectors) fail closed.
function createMatchers(_s: string, _m: unknown): { matcher: Matcher<string[]>; priority: -1 | 0 | 1 }[] { throw new Error('VTM_LEAN_SELECTORS'); }
import { disposeOnigString, IOnigLib, OnigScanner, OnigString } from '../onigLib';
import { IRawGrammar, IRawRepository, IRawRule } from '../rawGrammar';
import { ruleIdFromNumber, IRuleFactoryHelper, IRuleRegistry, Rule, RuleFactory, RuleId, ruleIdToNumber, CompiledRule, BeginEndRule } from '../rule';
import { FontStyle, ScopeName, ScopePath, ScopeStack, StyleAttributes } from '../theme';
import { clone, containsRTL } from '../utils';
import { BasicScopeAttributes, BasicScopeAttributesProvider } from './basicScopesAttributeProvider';
import { _tokenizeString, HL_STATE_ONLY } from './tokenizeString';

export function createGrammar(
	scopeName: ScopeName,
	grammar: IRawGrammar,
	initialLanguage: number,
	embeddedLanguages: IEmbeddedLanguagesMap | null,
	tokenTypes: ITokenTypeMap | null,
	balancedBracketSelectors: BalancedBracketSelectors | null,
	grammarRepository: IGrammarRepository & IThemeProvider,
	onigLib: IOnigLib
): Grammar {
	return new Grammar(
		scopeName,
		grammar,
		initialLanguage,
		embeddedLanguages,
		tokenTypes,
		balancedBracketSelectors,
		grammarRepository,
		onigLib
	); //TODO
}

export interface IThemeProvider {
	themeMatch(scopePath: ScopeStack): StyleAttributes | null;
	getDefaults(): StyleAttributes;
	// Lean e1: false only while no theme with fonts has been active on the registry.
	themeHasFonts(): boolean;
}

export interface IGrammarRepository {
	lookup(scopeName: ScopeName): IRawGrammar | undefined;
	injections(scopeName: ScopeName): ScopeName[];
}

export interface Injection {
	readonly debugSelector: string;
	readonly matcher: Matcher<string[]>;
	readonly priority: -1 | 0 | 1; // 0 is the default. -1 for 'L' and 1 for 'R'
	readonly ruleId: RuleId;
	readonly grammar: IRawGrammar;
}

function collectInjections(result: Injection[], selector: string, rule: IRawRule, ruleFactoryHelper: IRuleFactoryHelper, grammar: IRawGrammar): void {
	const matchers = createMatchers(selector, nameMatcher);
	const ruleId = RuleFactory.getCompiledRuleId(rule, ruleFactoryHelper, grammar.repository);
	for (const matcher of matchers) {
		result.push({
			debugSelector: selector,
			matcher: matcher.matcher,
			ruleId: ruleId,
			grammar: grammar,
			priority: matcher.priority
		});
	}
}

function nameMatcher(identifers: ScopeName[], scopes: ScopeName[]): boolean {
	if (scopes.length < identifers.length) {
		return false;
	}
	let lastIndex = 0;
	return identifers.every(identifier => {
		for (let i = lastIndex; i < scopes.length; i++) {
			if (scopesAreMatching(scopes[i], identifier)) {
				lastIndex = i + 1;
				return true;
			}
		}
		return false;
	});
}

function scopesAreMatching(thisScopeName: string, scopeName: string): boolean {
	if (!thisScopeName) {
		return false;
	}
	if (thisScopeName === scopeName) {
		return true;
	}
	const len = scopeName.length;
	return thisScopeName.length > len && thisScopeName.substr(0, len) === scopeName && thisScopeName[len] === '.';
}

export class Grammar implements IGrammar, IRuleFactoryHelper, IOnigLib {
	private _rootId: RuleId | -1;
	private _lastRuleId: number;
	private readonly _ruleId2desc: Rule[];
	private readonly _includedGrammars: { [scopeName: string]: IRawGrammar };
	private readonly _grammarRepository: IGrammarRepository & IThemeProvider;
	private readonly _grammar: IRawGrammar;
	private _injections: Injection[] | null;
	private readonly _basicScopeAttributesProvider: BasicScopeAttributesProvider;
	private readonly _tokenTypeMatchers: TokenTypeMatcher[];

	public get themeProvider(): IThemeProvider { return this._grammarRepository; }

	// Lean e2: replaced on every theme change, so children interned under an older theme are rebuilt.
	public internKey: object = {};

	public onDidChangeTheme(): void {
		this.internKey = {};
	}

	constructor(
		private readonly _rootScopeName: ScopeName,
		grammar: IRawGrammar,
		initialLanguage: number,
		embeddedLanguages: IEmbeddedLanguagesMap | null,
		tokenTypes: ITokenTypeMap | null,
		private readonly balancedBracketSelectors: BalancedBracketSelectors | null,
		grammarRepository: IGrammarRepository & IThemeProvider,
		private readonly _onigLib: IOnigLib
	) {
		this._basicScopeAttributesProvider = new BasicScopeAttributesProvider(
			initialLanguage,
			embeddedLanguages
		);

		this._rootId = -1;
		this._lastRuleId = 0;
		this._ruleId2desc = [null!];
		this._includedGrammars = {};
		this._grammarRepository = grammarRepository;
		this._grammar = initGrammar(grammar, null);
		this._injections = null;

		this._tokenTypeMatchers = [];
		if (tokenTypes) {
			for (const selector of Object.keys(tokenTypes)) {
				const matchers = createMatchers(selector, nameMatcher);
				for (const matcher of matchers) {
					this._tokenTypeMatchers.push({
						matcher: matcher.matcher,
						type: tokenTypes[selector],
					});
				}
			}
		}
	}

	public dispose(): void {
		for (const rule of this._ruleId2desc) {
			if (rule) {
				rule.dispose();
			}
		}
	}

	public createOnigScanner(sources: string[]): OnigScanner {
		return this._onigLib.createOnigScanner(sources);
	}

	public createOnigString(sources: string): OnigString {
		return this._onigLib.createOnigString(sources);
	}

	public getMetadataForScope(scope: string): BasicScopeAttributes {
		return this._basicScopeAttributesProvider.getBasicScopeAttributes(scope);
	}

	private _collectInjections(): Injection[] {
		const grammarRepository: IGrammarRepository = {
			lookup: (scopeName: string): IRawGrammar | undefined => {
				if (scopeName === this._rootScopeName) {
					return this._grammar;
				}
				return this.getExternalGrammar(scopeName);
			},
			injections: (scopeName: string): string[] => {
				return this._grammarRepository.injections(scopeName);
			},
		};

		const result: Injection[] = [];

		const scopeName = this._rootScopeName;

		const grammar = grammarRepository.lookup(scopeName);
		if (grammar) {
			// add injections from the current grammar
			const rawInjections = grammar.injections;
			if (rawInjections) {
				for (let expression in rawInjections) {
					collectInjections(
						result,
						expression,
						rawInjections[expression],
						this,
						grammar
					);
				}
			}

			// add injection grammars contributed for the current scope

			const injectionScopeNames = this._grammarRepository.injections(scopeName);
			if (injectionScopeNames) {
				injectionScopeNames.forEach((injectionScopeName) => {
					const injectionGrammar =
						this.getExternalGrammar(injectionScopeName);
					if (injectionGrammar) {
						const selector = injectionGrammar.injectionSelector;
						if (selector) {
							collectInjections(
								result,
								selector,
								injectionGrammar,
								this,
								injectionGrammar
							);
						}
					}
				});
			}
		}

		result.sort((i1, i2) => i1.priority - i2.priority); // sort by priority

		return result;
	}

	public getInjections(): Injection[] {
		if (this._injections === null) {
			this._injections = this._collectInjections();

			if (DebugFlags.InDebugMode && this._injections.length > 0) {
				console.log(
					`Grammar ${this._rootScopeName} contains the following injections:`
				);
				for (const injection of this._injections) {
					console.log(`  - ${injection.debugSelector}`);
				}
			}
		}
		return this._injections;
	}

	public registerRule<T extends Rule>(factory: (id: RuleId) => T): T {
		const id = ++this._lastRuleId;
		const result = factory(ruleIdFromNumber(id));
		this._ruleId2desc[id] = result;
		return result;
	}

	public getRule(ruleId: RuleId): Rule {
		return this._ruleId2desc[ruleIdToNumber(ruleId)];
	}

	public getExternalGrammar(
		scopeName: string,
		repository?: IRawRepository
	): IRawGrammar | undefined {
		if (this._includedGrammars[scopeName]) {
			return this._includedGrammars[scopeName];
		} else if (this._grammarRepository) {
			const rawIncludedGrammar =
				this._grammarRepository.lookup(scopeName);
			if (rawIncludedGrammar) {
				// console.log('LOADED GRAMMAR ' + pattern.include);
				this._includedGrammars[scopeName] = initGrammar(
					rawIncludedGrammar,
					repository && repository.$base
				);
				return this._includedGrammars[scopeName];
			}
		}
		return undefined;
	}

	/** Fork: packed C1 role spans (C2) appended to sink.buf from sink.n; returns the end state. */
	public tokenizeLineRolesInto(lineText: string, prevState: StateStackImpl | null, sink: HlPackSink): StateStackImpl {
		const r = this._tokenize(lineText, prevState, HL_MODE_ROLES, 0);
		r.lineTokens.hlPackInto(r.ruleStack, r.lineLength, sink);
		return r.ruleStack;
	}

	/** Fork: the same state transitions as tokenizeLine, no tokens. */
	public tokenizeLineStateOnly(lineText: string, prevState: StateStackImpl | null): StateStackImpl {
		return this._tokenize(lineText, prevState, HL_MODE_STATE_ONLY, 0).ruleStack;
	}

	/** Depth: tokenizeLine's tokens as [startIndex, idOf(scopes)] pairs, and the end state, without building scope lists. */
	public tokenizeLineScopeIds(lineText: string, prevState: StateStackImpl | null, idOf: HlScopeIdOf): { ids: Int32Array; endState: StateStackImpl } {
		const r = this._tokenize(lineText, prevState, HL_MODE_IDS, 0, idOf);
		return { ids: r.lineTokens.hlIdsResult(r.ruleStack, r.lineLength), endState: r.ruleStack };
	}

	/** Fork: the entering stack _tokenize would use (root for a first line), with positions reset; sets hlIsFirstLine. */
	public hlEnter(prevState: StateStackImpl | null): StateStackImpl {
		if (this._rootId === -1) {
			this._rootId = RuleFactory.getCompiledRuleId(
				this._grammar.repository.$self,
				this,
				this._grammar.repository
			);
			// This ensures ids are deterministic, and thus equal in renderer and webworker.
			this.getInjections();
		}
		if (prevState && prevState !== StateStackImpl.NULL) {
			this.hlIsFirstLine = false;
			prevState.reset();
			return prevState;
		}
		this.hlIsFirstLine = true;
		// Fork: one root per theme epoch, so equal states stay one object across documents.
		const cached = this._hlRoot;
		if (cached !== null && this._hlRootKey === this.internKey) {
			cached.reset();
			return cached;
		}
		const root = this._createRoot();
		this._hlRoot = root;
		this._hlRootKey = this.internKey;
		return root;
	}

	public hlIsFirstLine = false;
	private _hlRoot: StateStackImpl | null = null;
	private _hlRootKey: object | null = null;

	public tokenizeLine(
		lineText: string,
		prevState: StateStackImpl | null,
		timeLimit: number = 0
	): ITokenizeLineResult {
		const r = this._tokenize(lineText, prevState, HL_MODE_OBJECTS, timeLimit);
		return {
			tokens: r.lineTokens.getResult(r.ruleStack, r.lineLength),
			ruleStack: r.ruleStack,
			stoppedEarly: r.stoppedEarly,
			fonts: r.lineFonts.getResult()
		};
	}

	public tokenizeLine2(
		lineText: string,
		prevState: StateStackImpl | null,
		timeLimit: number = 0
	): ITokenizeLineResult2 {
		const r = this._tokenize(lineText, prevState, HL_MODE_BINARY, timeLimit);
		return {
			tokens: r.lineTokens.getBinaryResult(r.ruleStack, r.lineLength),
			ruleStack: r.ruleStack,
			stoppedEarly: r.stoppedEarly,
			fonts: r.lineFonts.getResult()
		};
	}

	private _tokenize(
		lineText: string,
		prevState: StateStackImpl | null,
		mode: number,
		timeLimit: number,
		idOf: HlScopeIdOf | null = null
	): {
		lineLength: number;
		lineTokens: LineTokens;
		lineFonts: LineFonts;
		ruleStack: StateStackImpl;
		stoppedEarly: boolean;
	} {
		prevState = this.hlEnter(prevState);
		const isFirstLine = this.hlIsFirstLine;

		lineText = lineText + "\n";
		const onigLineText = this.createOnigString(lineText);
		const lineLength = onigLineText.content.length;
		const lineTokens = new LineTokens(
			mode === HL_MODE_BINARY,
			lineText,
			this._tokenTypeMatchers,
			this.balancedBracketSelectors,
			mode,
			idOf
		);
		const lineFonts = new LineFonts();
		HL_STATE_ONLY.on = mode === HL_MODE_STATE_ONLY;
		let r;
		try {
			r = _tokenizeString(
				this,
				onigLineText,
				isFirstLine,
				0,
				prevState,
				lineTokens,
				// Lean e1: with a font-free theme every font result is empty, so skip the pass.
				mode < HL_MODE_ROLES && this.themeProvider.themeHasFonts() ? lineFonts : null,
				true,
				timeLimit
			);
		} finally {
			HL_STATE_ONLY.on = false;
		}

		disposeOnigString(onigLineText);

		return {
			lineLength: lineLength,
			lineTokens: lineTokens,
			lineFonts: lineFonts,
			ruleStack: r.stack,
			stoppedEarly: r.stoppedEarly,
		};
	}

	private _createRoot(): StateStackImpl {
		{
			const rawDefaultMetadata =
				this._basicScopeAttributesProvider.getDefaultAttributes();
			const defaultStyle = this.themeProvider.getDefaults();
			const defaultMetadata = EncodedTokenAttributes.set(
				0,
				rawDefaultMetadata.languageId,
				rawDefaultMetadata.tokenType,
				null,
				defaultStyle.fontStyle,
				defaultStyle.foregroundId,
				defaultStyle.backgroundId
			);
			const fontAttribute = FontAttribute.from(defaultStyle.fontFamily, defaultStyle.fontSize, defaultStyle.lineHeight);

			const rootScopeName = this.getRule(this._rootId as unknown as RuleId).getName(
				null,
				null
			);

			let scopeList: AttributedScopeStack;
			if (rootScopeName) {
				scopeList = AttributedScopeStack.createRootAndLookUpScopeName(
					rootScopeName,
					defaultMetadata,
					fontAttribute,
					this
				);
			} else {
				scopeList = AttributedScopeStack.createRoot(
					"unknown",
					defaultMetadata,
					fontAttribute
				);
			}

			return new StateStackImpl(
				null,
				this._rootId as unknown as RuleId,
				-1,
				-1,
				false,
				null,
				scopeList,
				scopeList
			);
		}
	}
}

function initGrammar(grammar: IRawGrammar, base: IRawRule | null | undefined): IRawGrammar {
	grammar = clone(grammar);

	grammar.repository = grammar.repository || <any>{};
	grammar.repository.$self = {
		$vscodeTextmateLocation: grammar.$vscodeTextmateLocation,
		patterns: grammar.patterns,
		name: grammar.scopeName
	};
	grammar.repository.$base = base || grammar.repository.$self;
	return grammar;
}

export class AttributedScopeStack {
	static fromExtension(namesScopeList: AttributedScopeStack | null, contentNameScopesList: AttributedScopeStackFrame[]): AttributedScopeStack | null {
		let current = namesScopeList;
		let scopeNames = namesScopeList?.scopePath ?? null;
		for (const frame of contentNameScopesList) {
			scopeNames = ScopeStack.push(scopeNames, frame.scopeNames);
			current = new AttributedScopeStack(current, scopeNames!, frame.encodedTokenAttributes, null, null);
		}
		return current;
	}

	public static createRoot(scopeName: ScopeName, tokenAttributes: EncodedTokenAttributes, fontAttribute: FontAttribute): AttributedScopeStack {
		return new AttributedScopeStack(null, new ScopeStack(null, scopeName), tokenAttributes, fontAttribute, null);
	}

	public static createRootAndLookUpScopeName(scopeName: ScopeName, tokenAttributes: EncodedTokenAttributes, fontAttribute: FontAttribute, grammar: Grammar): AttributedScopeStack {
		const rawRootMetadata = grammar.getMetadataForScope(scopeName);
		const scopePath = new ScopeStack(null, scopeName);
		const rootStyle = grammar.themeProvider.themeMatch(scopePath);

		const resolvedTokenAttributes = AttributedScopeStack.mergeAttributes(
			tokenAttributes,
			rawRootMetadata,
			rootStyle
		);
		const resolvedFontAttributes = fontAttribute.with(rootStyle);

		return new AttributedScopeStack(null, scopePath, resolvedTokenAttributes, resolvedFontAttributes, rootStyle);
	}

	public get scopeName(): ScopeName { return this.scopePath.scopeName; }

	/**
	 * Invariant:
	 * ```
	 * if (parent && !scopePath.extends(parent.scopePath)) {
	 * 	throw new Error();
	 * }
	 * ```
	 */
	private constructor(
		public readonly parent: AttributedScopeStack | null,
		public readonly scopePath: ScopeStack,
		public readonly tokenAttributes: EncodedTokenAttributes,
		public readonly fontAttributes: FontAttribute | null,
		public readonly styleAttributes: StyleAttributes | null
	) {
	}

	public toString() {
		return this.getScopeNames().join(' ');
	}

	public equals(other: AttributedScopeStack): boolean {
		return AttributedScopeStack.equals(this, other);
	}

	public static equals(
		a: AttributedScopeStack | null,
		b: AttributedScopeStack | null
	): boolean {
		do {
			if (a === b) {
				return true;
			}

			if (!a && !b) {
				// End of list reached for both
				return true;
			}

			if (!a || !b) {
				// End of list reached only for one
				return false;
			}

			if (a.scopeName !== b.scopeName || a.tokenAttributes !== b.tokenAttributes) {
				return false;
			}

			// Go to previous pair
			a = a.parent;
			b = b.parent;
		} while (true);
	}

	private static mergeAttributes(
		existingTokenAttributes: EncodedTokenAttributes,
		basicScopeAttributes: BasicScopeAttributes,
		styleAttributes: StyleAttributes | null
	): EncodedTokenAttributes {
		let fontStyle = FontStyle.NotSet;
		let foreground = 0;
		let background = 0;

		if (styleAttributes !== null) {
			fontStyle = styleAttributes.fontStyle;
			foreground = styleAttributes.foregroundId;
			background = styleAttributes.backgroundId;
		}

		return EncodedTokenAttributes.set(
			existingTokenAttributes,
			basicScopeAttributes.languageId,
			basicScopeAttributes.tokenType,
			null,
			fontStyle,
			foreground,
			background
		);
	}

	public pushAttributed(scopePath: ScopePath | null, grammar: Grammar): AttributedScopeStack {
		if (scopePath === null) {
			return this;
		}

		if (scopePath.indexOf(' ') === -1) {
			// This is the common case and much faster

			return AttributedScopeStack._pushAttributed(this, scopePath, grammar);
		}

		const scopes = scopePath.split(/ /g);
		let result: AttributedScopeStack = this;
		for (const scope of scopes) {
			result = AttributedScopeStack._pushAttributed(result, scope, grammar);
		}
		return result;

	}

	// Lean e2: interned children, valid only while _childrenKey is the pushing grammar's internKey.
	private _children: Map<ScopeName, AttributedScopeStack> | undefined = undefined;
	private _childrenKey: object | undefined = undefined;

	private static _pushAttributed(
		target: AttributedScopeStack,
		scopeName: ScopeName,
		grammar: Grammar,
	): AttributedScopeStack {
		const key = grammar.internKey;
		let children = target._children;
		if (children !== undefined && target._childrenKey === key) {
			const hit = children.get(scopeName);
			if (hit !== undefined) {
				return hit;
			}
		} else {
			children = target._children = new Map();
			target._childrenKey = key;
		}
		const made = AttributedScopeStack._pushAttributedUncached(target, scopeName, grammar);
		children.set(scopeName, made);
		return made;
	}

	private static _pushAttributedUncached(
		target: AttributedScopeStack,
		scopeName: ScopeName,
		grammar: Grammar,
	): AttributedScopeStack {
		const rawMetadata = grammar.getMetadataForScope(scopeName);

		const newPath = target.scopePath.push(scopeName);
		const scopeThemeMatchResult =
			grammar.themeProvider.themeMatch(newPath);
		const metadata = AttributedScopeStack.mergeAttributes(
			target.tokenAttributes,
			rawMetadata,
			scopeThemeMatchResult
		);
		const fontAttributes = target.fontAttributes?.with(scopeThemeMatchResult) ?? null;
		return new AttributedScopeStack(target, newPath, metadata, fontAttributes, scopeThemeMatchResult);
	}

	public getScopeNames(): string[] {
		return this.scopePath.getSegments();
	}

	// Fork: C1 role, read once per interned node from its scope path, which works it out without the path's list.
	private _hlRole = -1;

	public hlRole(): number {
		let r = this._hlRole;
		if (r < 0) {
			r = this._hlRole = this.scopePath.hlRole();
		}
		return r;
	}

	public getExtensionIfDefined(base: AttributedScopeStack | null): AttributedScopeStackFrame[] | undefined {
		const result: AttributedScopeStackFrame[] = [];
		let self: AttributedScopeStack | null = this;

		while (self && self !== base) {
			result.push({
				encodedTokenAttributes: self.tokenAttributes,
				scopeNames: self.scopePath.getExtensionIfDefined(self.parent?.scopePath ?? null)!,
			});
			self = self.parent;
		}
		return self === base ? result.reverse() : undefined;
	}
}

interface AttributedScopeStackFrame {
	encodedTokenAttributes: number;
	scopeNames: string[];
}

/**
 * Represents a "pushed" state on the stack (as a linked list element).
 */
let hlNextStateId = 0;

export class StateStackImpl implements StateStack {
	_stackElementBrand: void = undefined;

	// TODO remove me
	public static NULL = new StateStackImpl(
		null,
		0 as any,
		0,
		0,
		false,
		null,
		null,
		null
	);

	/**
	 * The position on the current line where this state was pushed.
	 * This is relevant only while tokenizing a line, to detect endless loops.
	 * Its value is meaningless across lines.
	 */
	private _enterPos: number;

	/**
	 * The captured anchor position when this stack element was pushed.
	 * This is relevant only while tokenizing a line, to restore the anchor position when popping.
	 * Its value is meaningless across lines.
	 */
	private _anchorPos: number;


	/**
	 * The depth of the stack.
	 */
	public readonly depth: number;


	/**
	 * Invariant:
	 * ```
	 * if (contentNameScopesList !== nameScopesList && contentNameScopesList?.parent !== nameScopesList) {
	 * 	throw new Error();
	 * }
	 * if (this.parent && !nameScopesList.extends(this.parent.contentNameScopesList)) {
	 * 	throw new Error();
	 * }
	 * ```
	 */
	constructor(
		/**
		 * The previous state on the stack (or null for the root state).
		 */
		public readonly parent: StateStackImpl | null,

		/**
		 * The state (rule) that this element represents.
		 */
		private readonly ruleId: RuleId,

		enterPos: number,
		anchorPos: number,

		/**
		 * The state has entered and captured \n. This means that the next line should have an anchorPosition of 0.
		 */
		public readonly beginRuleCapturedEOL: boolean,

		/**
		 * The "pop" (end) condition for this state in case that it was dynamically generated through captured text.
		 */
		public readonly endRule: string | null,

		/**
		 * The list of scopes containing the "name" for this state.
		 */
		public readonly nameScopesList: AttributedScopeStack | null,

		/**
		 * The list of scopes containing the "contentName" (besides "name") for this state.
		 * This list **must** contain as an element `scopeName`.
		 */
		public readonly contentNameScopesList: AttributedScopeStack | null,
	) {
		this.depth = this.parent ? this.parent.depth + 1 : 1;
		this._enterPos = enterPos;
		this._anchorPos = anchorPos;
		this.hlId = ++hlNextStateId;
	}

	/** Fork: stable small id; hash-consing makes it one id per distinct state. */
	public readonly hlId: number;

	/** Fork: per-line scratch positions, restored when a record resumes mid-line (S3). */
	public hlSetPositions(enterPos: number, anchorPos: number): void {
		this._enterPos = enterPos;
		this._anchorPos = anchorPos;
	}

	public get hlRuleId(): number {
		return ruleIdToNumber(this.ruleId);
	}

	// Fork: compiled scanner per (\A, \G) variant; compileAG depends only on (rule, endRule, flags).
	private _hlSc: (CompiledRule | undefined)[] | undefined = undefined;
	private _hlScGrammar: unknown = undefined;

	public hlScanner(rule: Rule, grammar: IRuleRegistry & IOnigLib, allowA: boolean, allowG: boolean): CompiledRule {
		if (!HL_FRAME_SCANNER_CACHE) {
			return rule.compileAG(grammar, this.endRule, allowA, allowG);
		}
		const k = (allowA ? 2 : 0) + (allowG ? 1 : 0);
		let sc = this._hlSc;
		if (sc !== undefined && this._hlScGrammar === grammar) {
			const hit = sc[k];
			if (hit !== undefined) {
				return hit;
			}
		}
		const made = rule.compileAG(grammar, this.endRule, allowA, allowG);
		// A back-referenced end shares one pattern list whose scanners setSource disposes when the end changes.
		if (!(rule instanceof BeginEndRule && rule.endHasBackReferences)) {
			if (sc === undefined || this._hlScGrammar !== grammar) {
				sc = this._hlSc = [undefined, undefined, undefined, undefined];
				this._hlScGrammar = grammar;
			}
			sc[k] = made;
		}
		return made;
	}

	public equals(other: StateStackImpl): boolean {
		if (other === null) {
			return false;
		}
		return StateStackImpl._equals(this, other);
	}

	private static _equals(a: StateStackImpl, b: StateStackImpl): boolean {
		if (a === b) {
			return true;
		}
		if (!this._structuralEquals(a, b)) {
			return false;
		}
		return AttributedScopeStack.equals(a.contentNameScopesList, b.contentNameScopesList);
	}

	/**
	 * A structural equals check. Does not take into account `scopes`.
	 */
	private static _structuralEquals(
		a: StateStackImpl | null,
		b: StateStackImpl | null
	): boolean {
		do {
			if (a === b) {
				return true;
			}

			if (!a && !b) {
				// End of list reached for both
				return true;
			}

			if (!a || !b) {
				// End of list reached only for one
				return false;
			}

			if (
				a.depth !== b.depth ||
				a.ruleId !== b.ruleId ||
				a.endRule !== b.endRule
			) {
				return false;
			}

			// Go to previous pair
			a = a.parent;
			b = b.parent;
		} while (true);
	}

	public clone(): StateStackImpl {
		return this;
	}

	private static _reset(el: StateStackImpl | null): void {
		while (el) {
			el._enterPos = -1;
			el._anchorPos = -1;
			el = el.parent;
		}
	}

	public reset(): void {
		StateStackImpl._reset(this);
	}

	public pop(): StateStackImpl | null {
		return this.parent;
	}

	public safePop(): StateStackImpl {
		if (this.parent) {
			return this.parent;
		}
		return this;
	}

	// Fork: children by rule id; equal (parent, rule, EOL flag, endRule, scope lists) is one object.
	private _hlKids: Map<RuleId, StateStackImpl[]> | undefined = undefined;

	public push(
		ruleId: RuleId,
		enterPos: number,
		anchorPos: number,
		beginRuleCapturedEOL: boolean,
		endRule: string | null,
		nameScopesList: AttributedScopeStack | null,
		contentNameScopesList: AttributedScopeStack | null,
	): StateStackImpl {
		let kids = this._hlKids;
		if (kids === undefined) {
			kids = this._hlKids = new Map();
		}
		let list = kids.get(ruleId);
		if (list === undefined) {
			list = [];
			kids.set(ruleId, list);
		}
		for (let i = 0; i < list.length; i++) {
			const k = list[i];
			if (k.endRule === endRule && k.beginRuleCapturedEOL === beginRuleCapturedEOL && k.nameScopesList === nameScopesList && k.contentNameScopesList === contentNameScopesList) {
				// Positions are per-line scratch (reset each line, set on push), as in 9.3.2.
				k._enterPos = enterPos;
				k._anchorPos = anchorPos;
				return k;
			}
		}
		const made = new StateStackImpl(
			this,
			ruleId,
			enterPos,
			anchorPos,
			beginRuleCapturedEOL,
			endRule,
			nameScopesList,
			contentNameScopesList
		);
		list.push(made);
		return made;
	}

	public pushUninterned(
		ruleId: RuleId,
		enterPos: number,
		anchorPos: number,
		beginRuleCapturedEOL: boolean,
		endRule: string | null,
		nameScopesList: AttributedScopeStack | null,
		contentNameScopesList: AttributedScopeStack | null,
	): StateStackImpl {
		return new StateStackImpl(
			this,
			ruleId,
			enterPos,
			anchorPos,
			beginRuleCapturedEOL,
			endRule,
			nameScopesList,
			contentNameScopesList
		);
	}

	public getEnterPos(): number {
		return this._enterPos;
	}

	public getAnchorPos(): number {
		return this._anchorPos;
	}

	public getRule(grammar: IRuleRegistry): Rule {
		return grammar.getRule(this.ruleId);
	}

	public toString(): string {
		const r: string[] = [];
		this._writeString(r, 0);
		return "[" + r.join(",") + "]";
	}

	private _writeString(res: string[], outIndex: number): number {
		if (this.parent) {
			outIndex = this.parent._writeString(res, outIndex);
		}

		res[
			outIndex++
		] = `(${this.ruleId}, ${this.nameScopesList?.toString()}, ${this.contentNameScopesList?.toString()})`;

		return outIndex;
	}

	public withContentNameScopesList(
		contentNameScopeStack: AttributedScopeStack
	): StateStackImpl {
		if (this.contentNameScopesList === contentNameScopeStack) {
			return this;
		}
		return this.parent!.push(
			this.ruleId,
			this._enterPos,
			this._anchorPos,
			this.beginRuleCapturedEOL,
			this.endRule,
			this.nameScopesList,
			contentNameScopeStack
		);
	}

	public withEndRule(endRule: string): StateStackImpl {
		if (this.endRule === endRule) {
			return this;
		}
		if (this.parent) {
			return this.parent.push(this.ruleId, this._enterPos, this._anchorPos, this.beginRuleCapturedEOL, endRule, this.nameScopesList, this.contentNameScopesList);
		}
		return new StateStackImpl(
			this.parent,
			this.ruleId,
			this._enterPos,
			this._anchorPos,
			this.beginRuleCapturedEOL,
			endRule,
			this.nameScopesList,
			this.contentNameScopesList
		);
	}

	// Used to warn of endless loops
	public hasSameRuleAs(other: StateStackImpl): boolean {
		let el: StateStackImpl | null = this;
		while (el && el._enterPos === other._enterPos) {
			if (el.ruleId === other.ruleId) {
				return true;
			}
			el = el.parent;
		}
		return false;
	}

	public toStateStackFrame(): StateStackFrame {
		return {
			ruleId: ruleIdToNumber(this.ruleId),
			beginRuleCapturedEOL: this.beginRuleCapturedEOL,
			endRule: this.endRule,
			nameScopesList: this.nameScopesList?.getExtensionIfDefined(this.parent?.nameScopesList ?? null)! ?? [],
			contentNameScopesList: this.contentNameScopesList?.getExtensionIfDefined(this.nameScopesList)! ?? [],
		};
	}

	public static pushFrame(self: StateStackImpl | null, frame: StateStackFrame): StateStackImpl {
		const namesScopeList = AttributedScopeStack.fromExtension(self?.nameScopesList ?? null, frame.nameScopesList)!;
		return new StateStackImpl(
			self,
			ruleIdFromNumber(frame.ruleId),
			frame.enterPos ?? -1,
			frame.anchorPos ?? -1,
			frame.beginRuleCapturedEOL,
			frame.endRule,
			namesScopeList,
			AttributedScopeStack.fromExtension(namesScopeList, frame.contentNameScopesList)!
		);
	}
}

export interface StateStackFrame {
	ruleId: number;
	enterPos?: number;
	anchorPos?: number;
	beginRuleCapturedEOL: boolean;
	endRule: string | null;
	nameScopesList: AttributedScopeStackFrame[];
	/**
	 * on top of nameScopesList
	 */
	contentNameScopesList: AttributedScopeStackFrame[];
}

interface TokenTypeMatcher {
	readonly matcher: Matcher<string[]>;
	readonly type: StandardTokenType;
}

export class BalancedBracketSelectors {
	private readonly balancedBracketScopes: Matcher<string[]>[];
	private readonly unbalancedBracketScopes: Matcher<string[]>[];

	private allowAny = false;

	constructor(
		balancedBracketScopes: string[],
		unbalancedBracketScopes: string[],
	) {
		this.balancedBracketScopes = balancedBracketScopes.flatMap((selector) => {
			if (selector === '*') {
				this.allowAny = true;
				return [];
			}
			return createMatchers(selector, nameMatcher).map((m) => m.matcher);
		}
		);
		this.unbalancedBracketScopes = unbalancedBracketScopes.flatMap((selector) =>
			createMatchers(selector, nameMatcher).map((m) => m.matcher)
		);
	}

	public get matchesAlways(): boolean {
		return this.allowAny && this.unbalancedBracketScopes.length === 0;
	}

	public get matchesNever(): boolean {
		return this.balancedBracketScopes.length === 0 && !this.allowAny;
	}

	public match(scopes: string[]): boolean {
		for (const excluder of this.unbalancedBracketScopes) {
			if (excluder(scopes)) {
				return false;
			}
		}

		for (const includer of this.balancedBracketScopes) {
			if (includer(scopes)) {
				return true;
			}
		}
		return this.allowAny;
	}
}

/** Fork token modes of LineTokens and Grammar._tokenize. */
export const HL_MODE_OBJECTS = 0;
export const HL_MODE_BINARY = 1;
export const HL_MODE_ROLES = 2;
export const HL_MODE_STATE_ONLY = 3;
/** Depth: [start, id] pairs, the id given by the caller's HlScopeIdOf for each token's scopes. */
export const HL_MODE_IDS = 4;
export type HlScopeIdOf = (scopes: AttributedScopeStack | null) => number;
export const HL_WIDE_LINE_THRESHOLD = 1 << 24;

/** Fork: shared scratch for role-mode tokens of the line being tokenized (single-threaded, not re-entrant across lines). */
export const HL_RAW: { buf: Int32Array } = { buf: new Int32Array(2048) };

/** Fork: caller-owned output; buf may be replaced by a larger copy. */
export interface HlPackSink { buf: Uint32Array; n: number; wide: boolean }

function hlGrow(buf: Uint32Array, need: number): Uint32Array {
	let n = Math.max(16, buf.length * 2);
	while (n < need) n *= 2;
	const g = new Uint32Array(n);
	g.set(buf);
	return g;
}

export class LineTokens {
	private readonly _emitBinaryTokens: boolean;
	/**
	 * defined only if `DebugFlags.InDebugMode`.
	 */
	private readonly _lineText: string | null;
	/**
	 * used only if `_emitBinaryTokens` is false.
	 */
	private readonly _tokens: IToken[];
	/**
	 * used only if `_emitBinaryTokens` is true.
	 */
	private readonly _binaryTokens: number[];

	private _lastTokenEndIndex: number;

	private readonly _tokenTypeOverrides: TokenTypeMatcher[];
	private readonly _mergeConsecutiveTokensWithEqualMetadata: boolean;

	// Fork: HL_MODE_OBJECTS / BINARY / ROLES / STATE_ONLY / IDS. Roles, or the ids _hlIdOf gives, go to the shared HL_RAW as
	// [start, value] pairs.
	private readonly _hlMode: number;
	private _hlN = 0;

	constructor(
		emitBinaryTokens: boolean,
		lineText: string,
		tokenTypeOverrides: TokenTypeMatcher[],
		private readonly balancedBracketSelectors: BalancedBracketSelectors | null,
		mode: number = emitBinaryTokens ? HL_MODE_BINARY : HL_MODE_OBJECTS,
		private readonly _hlIdOf: HlScopeIdOf | null = null,
	) {
		this._hlMode = mode;
		this._emitBinaryTokens = emitBinaryTokens;
		this._tokenTypeOverrides = tokenTypeOverrides;
		if (DebugFlags.InDebugMode) {
			this._lineText = lineText;
		} else {
			this._lineText = null;
		}
		// Don't merge tokens if the line contains RTL characters
		// Lean e5: read only on the binary path (getBinaryResult), so scan only there.
		this._mergeConsecutiveTokensWithEqualMetadata = emitBinaryTokens ? !containsRTL(lineText) : false;
		this._tokens = [];
		this._binaryTokens = [];
		this._lastTokenEndIndex = 0;
	}

	public produce(stack: StateStackImpl, endIndex: number): void {
		this.produceFromScopes(stack.contentNameScopesList, endIndex);
	}

	public produceFromScopes(
		scopesList: AttributedScopeStack | null,
		endIndex: number
	): void {
		if (this._lastTokenEndIndex >= endIndex) {
			return;
		}

		if (this._hlMode >= HL_MODE_ROLES) {
			if (this._hlMode !== HL_MODE_STATE_ONLY) {
				const k = this._hlN << 1;
				if (k + 2 > HL_RAW.buf.length) {
					const g = new Int32Array(HL_RAW.buf.length * 2);
					g.set(HL_RAW.buf);
					HL_RAW.buf = g;
				}
				HL_RAW.buf[k] = this._lastTokenEndIndex;
				const idOf = this._hlIdOf;
				HL_RAW.buf[k + 1] = idOf === null ? (scopesList === null ? 0 : scopesList.hlRole()) : idOf(scopesList);
				this._hlN++;
			}
			this._lastTokenEndIndex = endIndex;
			return;
		}

		if (this._emitBinaryTokens) {
			let metadata = scopesList?.tokenAttributes ?? 0;
			let containsBalancedBrackets = false;
			if (this.balancedBracketSelectors?.matchesAlways) {
				containsBalancedBrackets = true;
			}

			if (this._tokenTypeOverrides.length > 0 || (this.balancedBracketSelectors && !this.balancedBracketSelectors.matchesAlways && !this.balancedBracketSelectors.matchesNever)) {
				// Only generate scope array when required to improve performance
				const scopes = scopesList?.getScopeNames() ?? [];
				for (const tokenType of this._tokenTypeOverrides) {
					if (tokenType.matcher(scopes)) {
						metadata = EncodedTokenAttributes.set(
							metadata,
							0,
							toOptionalTokenType(tokenType.type),
							null,
							FontStyle.NotSet,
							0,
							0
						);
					}
				}
				if (this.balancedBracketSelectors) {
					containsBalancedBrackets = this.balancedBracketSelectors.match(scopes);
				}
			}

			if (containsBalancedBrackets) {
				metadata = EncodedTokenAttributes.set(
					metadata,
					0,
					OptionalStandardTokenType.NotSet,
					containsBalancedBrackets,
					FontStyle.NotSet,
					0,
					0
				);
			}

			if (this._mergeConsecutiveTokensWithEqualMetadata && this._binaryTokens.length > 0 && this._binaryTokens[this._binaryTokens.length - 1] === metadata) {
				// no need to push a token with the same metadata
				this._lastTokenEndIndex = endIndex;
				return;
			}

			if (DebugFlags.InDebugMode) {
				const scopes = scopesList?.getScopeNames() ?? [];
				console.log('  token: |' + this._lineText!.substring(this._lastTokenEndIndex, endIndex).replace(/\n$/, '\\n') + '|');
				for (let k = 0; k < scopes.length; k++) {
					console.log('      * ' + scopes[k]);
				}
			}

			this._binaryTokens.push(this._lastTokenEndIndex);
			this._binaryTokens.push(metadata);

			this._lastTokenEndIndex = endIndex;
			return;
		}

		const scopes = scopesList?.getScopeNames() ?? [];

		if (DebugFlags.InDebugMode) {
			console.log('  token: |' + this._lineText!.substring(this._lastTokenEndIndex, endIndex).replace(/\n$/, '\\n') + '|');
			for (let k = 0; k < scopes.length; k++) {
				console.log('      * ' + scopes[k]);
			}
		}

		this._tokens.push({
			startIndex: this._lastTokenEndIndex,
			endIndex: endIndex,
			// value: lineText.substring(lastTokenEndIndex, endIndex),
			scopes: scopes
		});

		this._lastTokenEndIndex = endIndex;
	}

	/** Fork: raw role tokens produced so far ([start, role] pairs in HL_RAW) and the pending edge. */
	public get hlCount(): number { return this._hlN; }
	public get hlLastEnd(): number { return this._lastTokenEndIndex; }

	/** Fork: seeds a role-mode line with a recorded prefix (count pairs from src) before resuming mid-line. */
	public hlSeed(src: Int32Array, count: number, lastEnd: number): void {
		const need = count << 1;
		if (need > HL_RAW.buf.length) {
			let n = HL_RAW.buf.length;
			while (n < need) n *= 2;
			HL_RAW.buf = new Int32Array(n);
		}
		HL_RAW.buf.set(src.subarray(0, need), 0);
		this._hlN = count;
		this._lastTokenEndIndex = lastEnd;
	}

	/** Fork: appends shifted recorded tokens [from, to) of src (the converged suffix of an S3 splice). */
	public hlAppend(src: Int32Array, from: number, to: number, delta: number, lastEnd: number): void {
		const need = (this._hlN + to - from) << 1;
		if (need > HL_RAW.buf.length) {
			let n = HL_RAW.buf.length;
			while (n < need) n *= 2;
			const g = new Int32Array(n);
			g.set(HL_RAW.buf.subarray(0, this._hlN << 1));
			HL_RAW.buf = g;
		}
		const b = HL_RAW.buf;
		let o = this._hlN << 1;
		for (let i = from << 1, e = to << 1; i < e; i += 2) {
			b[o++] = src[i] + delta;
			b[o++] = src[i + 1];
		}
		this._hlN += to - from;
		this._lastTokenEndIndex = lastEnd;
	}

	/**
	 * Fork: getResult(), then classify and pack, without token objects. Drops the produced newline
	 * token; an empty result is one token from 0 with the stack's content scopes. A span ends at the next
	 * start or at the text length; zero-length spans are skipped, equal adjacent roles merge, role 0 is not
	 * emitted. Lines of WIDE_LINE_THRESHOLD code units or more use [start, length, role] triples.
	 */
	public hlPackInto(stack: StateStackImpl, lineLength: number, sink: HlPackSink): void {
		const raw = HL_RAW.buf;
		let n = this._hlN;
		if (n > 0 && raw[(n - 1) << 1] === lineLength - 1) {
			n--;
		}
		const textLength = lineLength - 1;
		const wide = textLength >= HL_WIDE_LINE_THRESHOLD;
		sink.wide = wide;
		let buf = sink.buf;
		let o = sink.n;
		if (n === 0) {
			const scopes = stack.contentNameScopesList;
			const role = scopes === null ? 0 : scopes.hlRole();
			if (role !== 0 && textLength > 0) {
				if (o + 3 > buf.length) buf = sink.buf = hlGrow(buf, o + 3);
				buf[o++] = 0;
				if (wide) { buf[o++] = textLength; buf[o++] = role; } else buf[o++] = (textLength << 8) | role;
			}
			sink.n = o;
			return;
		}
		let curRole = 0, curStart = 0, curEnd = 0;
		for (let k = 0; k <= n; k++) {
			let start = 0, end = 0, role = -1;
			if (k < n) {
				start = raw[k << 1];
				end = k + 1 < n ? raw[(k + 1) << 1] : textLength;
				if (end > textLength) end = textLength;
				if (end <= start) continue;
				role = raw[(k << 1) + 1];
				if (role === curRole && start === curEnd) { curEnd = end; continue; }
			}
			if (curRole !== 0 && curEnd > curStart) {
				if (o + 3 > buf.length) buf = sink.buf = hlGrow(buf, o + 3);
				buf[o++] = curStart;
				if (wide) { buf[o++] = curEnd - curStart; buf[o++] = curRole; } else buf[o++] = ((curEnd - curStart) << 8) | curRole;
			}
			curRole = role; curStart = start; curEnd = end;
		}
		sink.n = o;
	}

	/** Depth: getResult() for IDS mode, on the [start, id] pairs in HL_RAW: the same newline drop and empty-line token. */
	public hlIdsResult(stack: StateStackImpl, lineLength: number): Int32Array {
		if (this._hlN > 0 && HL_RAW.buf[(this._hlN - 1) << 1] === lineLength - 1) {
			// pop produced token for newline
			this._hlN--;
		}

		if (this._hlN === 0) {
			this._lastTokenEndIndex = -1;
			this.produce(stack, lineLength);
			HL_RAW.buf[0] = 0;
		}

		return HL_RAW.buf.slice(0, this._hlN << 1);
	}

	public getResult(stack: StateStackImpl, lineLength: number): IToken[] {
		if (this._tokens.length > 0 && this._tokens[this._tokens.length - 1].startIndex === lineLength - 1) {
			// pop produced token for newline
			this._tokens.pop();
		}

		if (this._tokens.length === 0) {
			this._lastTokenEndIndex = -1;
			this.produce(stack, lineLength);
			this._tokens[this._tokens.length - 1].startIndex = 0;
		}

		return this._tokens;
	}

	public getBinaryResult(stack: StateStackImpl, lineLength: number): Uint32Array {
		if (this._binaryTokens.length > 0 && this._binaryTokens[this._binaryTokens.length - 2] === lineLength - 1) {
			// pop produced token for newline
			this._binaryTokens.pop();
			this._binaryTokens.pop();
		}

		if (this._binaryTokens.length === 0) {
			this._lastTokenEndIndex = -1;
			this.produce(stack, lineLength);
			this._binaryTokens[this._binaryTokens.length - 2] = 0;
		}

		const result = new Uint32Array(this._binaryTokens.length);
		for (let i = 0, len = this._binaryTokens.length; i < len; i++) {
			result[i] = this._binaryTokens[i];
		}

		return result;
	}
}

export class FontInfo implements IFontInfo {

	constructor(
		public startIndex: number,
		public endIndex: number,
		public fontFamily: string | null,
		public fontSizeMultiplier: number | null,
		public lineHeightMultiplier: number | null
	) { }

	optionsEqual(other: IFontInfo): boolean {
		return this.fontFamily === other.fontFamily
			&& this.fontSizeMultiplier === other.fontSizeMultiplier
			&& this.lineHeightMultiplier === other.lineHeightMultiplier;
	}
}

export class LineFonts {

	private readonly _fonts: FontInfo[] = [];

	private _lastIndex: number = 0;

	constructor() { }

	public produce(stack: StateStackImpl, endIndex: number): void {
		this.produceFromScopes(stack.contentNameScopesList, endIndex);
	}

	public produceFromScopes(
		scopesList: AttributedScopeStack | null,
		endIndex: number
	): void {
		if (!scopesList?.fontAttributes) {
			this._lastIndex = endIndex;
			return;
		}
		const fontFamily = scopesList.fontAttributes.fontFamily;
		const fontSizeMultiplier = scopesList.fontAttributes.fontSize;
		const lineHeightMultiplier = scopesList.fontAttributes.lineHeight;
		if (!fontFamily && !fontSizeMultiplier && !lineHeightMultiplier) {
			this._lastIndex = endIndex;
			return;
		}
		const font = new FontInfo(
			this._lastIndex,
			endIndex,
			fontFamily,
			fontSizeMultiplier,
			lineHeightMultiplier
		);
		const lastFont = this._fonts[this._fonts.length - 1]
		if (lastFont && lastFont.endIndex === this._lastIndex && lastFont.optionsEqual(font)) {
			lastFont.endIndex = font.endIndex;
		} else {
			this._fonts.push(font);
		}
		this._lastIndex = endIndex;
	}

	public getResult(): IFontInfo[] {
		return this._fonts;
	}
}
