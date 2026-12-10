/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { BalancedBracketSelectors, createGrammar, Grammar, IGrammarRepository, IThemeProvider, AttributedScopeStack } from './grammar';
import { IRawGrammar } from './rawGrammar';
import { IGrammar, IEmbeddedLanguagesMap, ITokenTypeMap } from './main';
import { ScopeStack, Theme, StyleAttributes, ThemeTrieElementRule, ScopeName } from './theme';
import { IOnigLib } from './onigLib';

export class SyncRegistry implements IGrammarRepository, IThemeProvider {
	private readonly _grammars = new Map<ScopeName, Grammar>();
	private readonly _rawGrammars = new Map<ScopeName, IRawGrammar>();
	private readonly _injectionGrammars = new Map<ScopeName, ScopeName[]>();
	private _theme: Theme;

	// Lean e1: true once any theme with fonts has been active on this registry.
	private _fontsSeen: boolean;

	constructor(theme: Theme, private readonly _onigLibPromise: Promise<IOnigLib>) {
		this._theme = theme;
		this._fontsSeen = theme.hasFonts;
	}

	public dispose(): void {
		for (const grammar of this._grammars.values()) {
			grammar.dispose();
		}
	}

	public setTheme(theme: Theme): void {
		this._theme = theme;
		this._fontsSeen ||= theme.hasFonts;
		// Lean e2: invalidate interned scope-stack children.
		for (const grammar of this._grammars.values()) {
			grammar.onDidChangeTheme();
		}
	}

	public getColorMap(): string[] {
		return this._theme.getColorMap();
	}

	/**
	 * Add `grammar` to registry and return a list of referenced scope names
	 */
	public addGrammar(grammar: IRawGrammar, injectionScopeNames?: ScopeName[]): void {
		this._rawGrammars.set(grammar.scopeName, grammar);

		if (injectionScopeNames) {
			this._injectionGrammars.set(grammar.scopeName, injectionScopeNames);
		}
	}

	/**
	 * Lookup a raw grammar.
	 */
	public has(scopeName: ScopeName): boolean {
		return this._rawGrammars.has(scopeName);
	}

	/** The registered grammars behind a lookup that returns undefined for an unknown scope, for the dependency walk. */
	public readonly loaded: IGrammarRepository = {
		lookup: (scopeName) => this._rawGrammars.get(scopeName),
		injections: (scopeName) => this.injections(scopeName),
	};

	public lookup(scopeName: ScopeName): IRawGrammar | undefined {
		const g = this._rawGrammars.get(scopeName);
		// A scope the loader never supplied fails closed where the release skips the include.
		if (g === undefined) throw new Error('VTM_LEAN_EXTERNAL_GRAMMAR');
		return g;
	}

	/**
	 * Returns the injections for the given grammar
	 */
	public injections(targetScope: ScopeName): ScopeName[] {
		return this._injectionGrammars.get(targetScope)!;
	}

	/**
	 * Get the default theme settings
	 */
	public getDefaults(): StyleAttributes {
		return this._theme.getDefaults();
	}

	// Lean e1
	public themeHasFonts(): boolean {
		return this._fontsSeen;
	}

	/**
	 * Match a scope in the theme.
	 */
	public themeMatch(scopePath: ScopeStack): StyleAttributes | null {
		return this._theme.match(scopePath);
	}

	/**
	 * Lookup a grammar.
	 */
	public async grammarForScopeName(
		scopeName: ScopeName,
		initialLanguage: number,
		embeddedLanguages: IEmbeddedLanguagesMap | null,
		tokenTypes: ITokenTypeMap | null,
		balancedBracketSelectors: BalancedBracketSelectors | null
	): Promise<IGrammar | null> {
		if (!this._grammars.has(scopeName)) {
			let rawGrammar = this._rawGrammars.get(scopeName)!;
			if (!rawGrammar) {
				return null;
			}
			this._grammars.set(scopeName, createGrammar(
				scopeName,
				rawGrammar,
				initialLanguage,
				embeddedLanguages,
				tokenTypes,
				balancedBracketSelectors,
				this,
				await this._onigLibPromise
			));
		}
		return this._grammars.get(scopeName)!;
	}
}
