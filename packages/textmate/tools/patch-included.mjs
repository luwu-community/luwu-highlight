// Included grammars for the lean Registry, stacked on ba4. Exact string replacements with match counts.
//
// Usage: node patch-included.mjs <vendor src dir>
//
// loadGrammar runs the release's own dependency walk (grammar/grammarDependencies.ts, unchanged) with the release's
// per-scope load cache, so the caller's loader is asked for exactly the scopes the release would ask for. A scope the
// loader supplies is registered and its includes compile as in the release. A scope it returns nothing for stays
// unregistered, so SyncRegistry.lookup still throws VTM_LEAN_EXTERNAL_GRAMMAR at the first tokenize where the release
// would skip the include. The walk reads the registry through a lookup that does not throw. An unknown initial scope
// still resolves to null.
import { readFileSync, writeFileSync } from "node:fs";

const [dir] = process.argv.slice(2);
if (!dir) throw new Error("usage: node patch-included.mjs <srcDir>");

const LOAD_LEAN = `	public async loadGrammar(initialScopeName: ScopeName): Promise<IGrammar | null> {
		if (this._syncRegistry.has(initialScopeName) === false) {
			const grammar = await this._options.loadGrammar(initialScopeName);
			if (grammar) this._syncRegistry.addGrammar(grammar, undefined);
		}
		return this._syncRegistry.grammarForScopeName(initialScopeName, 0, null, null, null);
	}`;

const LOAD_INCLUDED = `	public async loadGrammar(initialScopeName: ScopeName): Promise<IGrammar | null> {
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
	}`;

const edits = [
	["main.ts", "\t\t// BA lean: injection contributions need the dropped dependency loader.\n", "\t\t// Injection contributions stay unsupported.\n", 1],
	["registry.ts", "\t\t// BA lean: no dependency loader, so an external grammar fails closed instead of being skipped.\n", "\t\t// A scope the loader never supplied fails closed where the release skips the include.\n", 1],
	["main.ts", "import { SyncRegistry } from './registry';\n", "import { SyncRegistry } from './registry';\nimport { ScopeDependencyProcessor } from './grammar/grammarDependencies';\n", 1],
	["main.ts", "\tprivate readonly _syncRegistry: SyncRegistry;\n\n\tconstructor(options: RegistryOptions) {", "\tprivate readonly _syncRegistry: SyncRegistry;\n\tprivate readonly _ensureGrammarCache = new Map<ScopeName, Promise<void>>();\n\n\tconstructor(options: RegistryOptions) {", 1],
	["main.ts", LOAD_LEAN, LOAD_INCLUDED, 1],
	["registry.ts", "\tpublic has(scopeName: ScopeName): boolean {\n\t\treturn this._rawGrammars.has(scopeName);\n\t}\n",
		"\tpublic has(scopeName: ScopeName): boolean {\n\t\treturn this._rawGrammars.has(scopeName);\n\t}\n\n\t/** The registered grammars behind a lookup that returns undefined for an unknown scope, for the dependency walk. */\n\tpublic readonly loaded: IGrammarRepository = {\n\t\tlookup: (scopeName) => this._rawGrammars.get(scopeName),\n\t\tinjections: (scopeName) => this.injections(scopeName),\n\t};\n", 1],
];

const cache = new Map();
const get = (f) => { if (!cache.has(f)) cache.set(f, readFileSync(`${dir}/${f}`, "utf8").replace(/\r\n/g, "\n")); return cache.get(f); };
for (const [f, find, rep, n] of edits) {
	const parts = get(f).split(find);
	if (parts.length - 1 !== n) throw new Error(`included ${f}: expected ${n} matches, found ${parts.length - 1}: ${find.slice(0, 80)}`);
	cache.set(f, parts.join(rep));
}
for (const [f, s] of cache) writeFileSync(`${dir}/${f}`, s);
console.log(`applied included-grammar edits to ${dir}`);
