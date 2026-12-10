/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { BalancedBracketSelectors, StateStackImpl } from './grammar';
import { IOnigLib } from './onigLib';
import { IRawGrammar } from './rawGrammar';
import { SyncRegistry } from './registry';
import { ScopeDependencyProcessor } from './grammar/grammarDependencies';
import { IRawTheme, ScopeName, Theme } from './theme';
import { StandardTokenType } from './encodedTokenAttributes';

export * from './onigLib';

export type { IRawGrammar, IRawTheme };

/**
 * A registry helper that can locate grammar file paths given scope names.
 */
export interface RegistryOptions {
	onigLib: Promise<IOnigLib>;
	theme?: IRawTheme;
	colorMap?: string[];
	loadGrammar(scopeName: ScopeName): Promise<IRawGrammar | undefined | null>;
	getInjections?(scopeName: ScopeName): ScopeName[] | undefined;
}

/**
 * A map from scope name to a language id. Please do not use language id 0.
 */
export interface IEmbeddedLanguagesMap {
	[scopeName: string]: number;
}

/**
 * A map from selectors to token types.
 */
export interface ITokenTypeMap {
	[selector: string]: StandardTokenType;
}

export interface IGrammarConfiguration {
	embeddedLanguages?: IEmbeddedLanguagesMap;
	tokenTypes?: ITokenTypeMap;
	balancedBracketSelectors?: string[];
	unbalancedBracketSelectors?: string[];
}

/**
 * The registry that will hold all grammars.
 */
export class Registry {
	private readonly _options: RegistryOptions;
	private readonly _syncRegistry: SyncRegistry;
	private readonly _ensureGrammarCache = new Map<ScopeName, Promise<void>>();

	constructor(options: RegistryOptions) {
		// Injection contributions stay unsupported.
		if (typeof options.getInjections === "function") throw new Error("VTM_LEAN_INJECTIONS");
		this._options = options;
		this._syncRegistry = new SyncRegistry(Theme.createFromRawTheme(options.theme, options.colorMap), options.onigLib);
	}

	public dispose(): void {
		this._syncRegistry.dispose();
	}

	/**
	 * Change the theme. Once called, no previous `ruleStack` should be used anymore.
	 */
	public setTheme(theme: IRawTheme, colorMap?: string[]): void {
		this._syncRegistry.setTheme(Theme.createFromRawTheme(theme, colorMap));
	}

	public getColorMap(): string[] {
		return this._syncRegistry.getColorMap();
	}

	public async loadGrammar(initialScopeName: ScopeName): Promise<IGrammar | null> {
		await this._loadSingleGrammar(initialScopeName);
		if (this._syncRegistry.has(initialScopeName) === false) return null;
		const dependencyProcessor = new ScopeDependencyProcessor(this._syncRegistry.loaded, initialScopeName);
		while (dependencyProcessor.Q.length > 0) {
			await Promise.all(dependencyProcessor.Q.map((request) => this._loadSingleGrammar(request.scopeName)));
			dependencyProcessor.processQueue();
		}
		return this._syncRegistry.grammarForScopeName(initialScopeName, 0, null, null, null);
	}

	private _loadSingleGrammar(scopeName: ScopeName): Promise<void> {
		let pending = this._ensureGrammarCache.get(scopeName);
		if (pending === undefined) {
			pending = this._doLoadSingleGrammar(scopeName);
			this._ensureGrammarCache.set(scopeName, pending);
		}
		return pending;
	}

	private async _doLoadSingleGrammar(scopeName: ScopeName): Promise<void> {
		const grammar = await this._options.loadGrammar(scopeName);
		if (grammar) this._syncRegistry.addGrammar(grammar, undefined);
	}

	public async addGrammar(rawGrammar: IRawGrammar, injections: string[] = [], initialLanguage: number = 0, embeddedLanguages: IEmbeddedLanguagesMap | null = null): Promise<IGrammar> {
		if (injections.length !== 0) throw new Error("VTM_LEAN_INJECTIONS");
		this._syncRegistry.addGrammar(rawGrammar, injections);
		return (await this._syncRegistry.grammarForScopeName(rawGrammar.scopeName, initialLanguage, embeddedLanguages, null, null))!;
	}
}

/**
 * A grammar
 */
export interface IGrammar {
	/**
	 * Tokenize `lineText` using previous line state `prevState`.
	 */
	tokenizeLine(lineText: string, prevState: StateStack | null, timeLimit?: number): ITokenizeLineResult;

	/**
	 * Tokenize `lineText` using previous line state `prevState`.
	 * The result contains the tokens in binary format, resolved with the following information:
	 *  - language
	 *  - token type (regex, string, comment, other)
	 *  - font style
	 *  - foreground color
	 *  - background color
	 * e.g. for getting the languageId: `(metadata & MetadataConsts.LANGUAGEID_MASK) >>> MetadataConsts.LANGUAGEID_OFFSET`
	 */
	tokenizeLine2(lineText: string, prevState: StateStack | null, timeLimit?: number): ITokenizeLineResult2;
}

export interface ITokenizeLineResult {
	readonly tokens: IToken[];
	readonly fonts: IFontInfo[];
	/**
	 * The `prevState` to be passed on to the next line tokenization.
	 */
	readonly ruleStack: StateStack;
	/**
	 * Did tokenization stop early due to reaching the time limit.
	 */
	readonly stoppedEarly: boolean;
}

export interface ITokenizeLineResult2 {
	/**
	 * The tokens in binary format. Each token occupies two array indices. For token i:
	 *  - at offset 2*i => startIndex
	 *  - at offset 2*i + 1 => metadata
	 *
	 */
	readonly tokens: Uint32Array;
	/**
	 * Variable font information for the tokenized line
	 */
	readonly fonts: IFontInfo[];
	/**
	 * The `prevState` to be passed on to the next line tokenization.
	 */
	readonly ruleStack: StateStack;
	/**
	 * Did tokenization stop early due to reaching the time limit.
	 */
	readonly stoppedEarly: boolean;
}

/**
 * Represents variable font information for a segment of text
 */
export interface IFontInfo {
	/**
	 * Starting index in the line
	 */
	readonly startIndex: number;

	/**
	 * End index in the line
	 */
	readonly endIndex: number;

	/**
	 * Font family specification
	 */
	readonly fontFamily: string | null;

	/**
	 * Font size specification
	 */
	readonly fontSizeMultiplier: number | null;

	/**
	 * Line height specification
	 */
	readonly lineHeightMultiplier: number | null;
}

export interface IToken {
	startIndex: number;
	readonly endIndex: number;
	readonly scopes: string[];
}

/**
 * **IMPORTANT** - Immutable!
 */
export interface StateStack {
	_stackElementBrand: void;
	readonly depth: number;

	clone(): StateStack;
	equals(other: StateStack): boolean;
}

export const INITIAL: StateStack = StateStackImpl.NULL;

