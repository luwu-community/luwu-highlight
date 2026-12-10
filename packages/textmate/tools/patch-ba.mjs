// The byte-audit strip (BA),
// stacked on the lean copy. Each edit is separable and is an exact string replacement with a match count.
//
// Usage: node patch-ba.mjs <vendor src dir> <set+set...>     apply, e.g. ba1+ba2+ba3+ba4
//        node patch-ba.mjs <vendor src dir> --revert          back to the pre-BA tree (for vscode-textmate's own suite)
//
//   ba1  DebugFlags.InDebugMode is constant false (debug mode only logs; a browser already has no `process`).
//   ba2  createMatchers throws VTM_LEAN_SELECTORS (reached only with injections, tokenTypes or bracket selectors).
//   ba3  lean Registry: no dependency loader; getInjections or non-empty injections throw VTM_LEAN_INJECTIONS;
//        SyncRegistry.lookup throws VTM_LEAN_EXTERNAL_GRAMMAR for a scope never added (the release skips it).
//   ba4  main.ts stops exporting parseRawGrammar and the state-diff helpers (a missing import is a link error).
// RE2 (RE2-review-byte-audit.md, claim 1) confirmed every throw is decided by the grammar and options at the
// first tokenize call, never by the text.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [dir, set] = process.argv.slice(2);
if (!dir || !set) throw new Error("usage: node patch-ba.mjs <srcDir> <ba1+ba2+ba3+ba4 | --revert>");

const MATCHERS_ORIG = "import { createMatchers, Matcher } from '../matcher';";
const MATCHERS_LEAN = "import type { Matcher } from '../matcher';\n// BA lean: selectors (injections, tokenTypes, bracket selectors) fail closed.\nfunction createMatchers(_s: string, _m: unknown): { matcher: Matcher<string[]>; priority: -1 | 0 | 1 }[] { throw new Error('VTM_LEAN_SELECTORS'); }";

if (set === "--revert") {
	// The interpreter edits never touch debug.ts, main.ts or registry.ts, so their pre-BA text is the lean tree's.
	const lean = process.argv[4];
	if (!lean) throw new Error("usage: node tools/patch-ba.mjs <dir> --revert <lean tree>");
	for (const f of ["debug.ts", "main.ts", "registry.ts"]) writeFileSync(`${dir}/${f}`, readFileSync(`${lean}/${f}`, "utf8"));
	const g = readFileSync(`${dir}/grammar/grammar.ts`, "utf8");
	if (g.split(MATCHERS_LEAN).length === 2) writeFileSync(`${dir}/grammar/grammar.ts`, g.replace(MATCHERS_LEAN, MATCHERS_ORIG));
	console.log(`reverted BA edits in ${dir}`);
	process.exit(0);
}

const REGISTRY_ORIG_START = "export class Registry {\n";
const REGISTRY_END = "\n}\n\n/**\n * A grammar\n */";
const REGISTRY_LEAN = `export class Registry {
	private readonly _options: RegistryOptions;
	private readonly _syncRegistry: SyncRegistry;

	constructor(options: RegistryOptions) {
		// BA lean: injection contributions need the dropped dependency loader.
		if (typeof options.getInjections === "function") throw new Error("VTM_LEAN_INJECTIONS");
		this._options = options;
		this._syncRegistry = new SyncRegistry(Theme.createFromRawTheme(options.theme, options.colorMap), options.onigLib);
	}

	public dispose(): void {
		this._syncRegistry.dispose();
	}

	/**
	 * Change the theme. Once called, no previous \`ruleStack\` should be used anymore.
	 */
	public setTheme(theme: IRawTheme, colorMap?: string[]): void {
		this._syncRegistry.setTheme(Theme.createFromRawTheme(theme, colorMap));
	}

	public getColorMap(): string[] {
		return this._syncRegistry.getColorMap();
	}

	public async loadGrammar(initialScopeName: ScopeName): Promise<IGrammar | null> {
		if (this._syncRegistry.has(initialScopeName) === false) {
			const grammar = await this._options.loadGrammar(initialScopeName);
			if (grammar) this._syncRegistry.addGrammar(grammar, undefined);
		}
		return this._syncRegistry.grammarForScopeName(initialScopeName, 0, null, null, null);
	}

	public async addGrammar(rawGrammar: IRawGrammar, injections: string[] = [], initialLanguage: number = 0, embeddedLanguages: IEmbeddedLanguagesMap | null = null): Promise<IGrammar> {
		if (injections.length !== 0) throw new Error("VTM_LEAN_INJECTIONS");
		this._syncRegistry.addGrammar(rawGrammar, injections);
		return (await this._syncRegistry.grammarForScopeName(rawGrammar.scopeName, initialLanguage, embeddedLanguages, null, null))!;
	}`;

const sets = {
	ba1: [["debug.ts", "\tInDebugMode: (typeof process !== 'undefined' && !!process.env['VSCODE_TEXTMATE_DEBUG'])", "\tInDebugMode: false as boolean", 1]],
	ba2: [["grammar/grammar.ts", MATCHERS_ORIG, MATCHERS_LEAN, 1]],
	ba3: [
		["main.ts", "import { ScopeDependencyProcessor } from './grammar/grammarDependencies';\n", "", 1],
		["main.ts", (src) => {
			const a = src.indexOf(REGISTRY_ORIG_START), b = src.indexOf(REGISTRY_END, a);
			if (a < 0 || b < 0) throw new Error("ba3: Registry class not found");
			return src.slice(0, a) + REGISTRY_LEAN + src.slice(b);
		}],
		["registry.ts", "\tpublic lookup(scopeName: ScopeName): IRawGrammar | undefined {\n\t\treturn this._rawGrammars.get(scopeName)!;\n\t}",
			"\tpublic has(scopeName: ScopeName): boolean {\n\t\treturn this._rawGrammars.has(scopeName);\n\t}\n\n\tpublic lookup(scopeName: ScopeName): IRawGrammar | undefined {\n\t\tconst g = this._rawGrammars.get(scopeName);\n\t\t// BA lean: no dependency loader, so an external grammar fails closed instead of being skipped.\n\t\tif (g === undefined) throw new Error('VTM_LEAN_EXTERNAL_GRAMMAR');\n\t\treturn g;\n\t}", 1],
	],
	ba4: [
		["main.ts", "import * as grammarReader from './parseRawGrammar';\n", "", 1],
		["main.ts", "import { applyStateStackDiff, diffStateStacksRefEq, StackDiff } from './diffStateStacks';\n", "", 1],
		["main.ts", "\nexport const parseRawGrammar: (content: string, filePath?: string) => IRawGrammar = grammarReader.parseRawGrammar;\n", "", 1],
		["main.ts", "\nexport { diffStateStacksRefEq, applyStateStackDiff };\nexport type { StackDiff };", "", 1],
	],
};

const cache = new Map();
const get = (f) => { if (!cache.has(f)) cache.set(f, readFileSync(`${dir}/${f}`, "utf8").replace(/\r\n/g, "\n")); return cache.get(f); };
for (const name of set.split("+")) {
	if (!sets[name]) throw new Error(`unknown set ${name}`);
	for (const [f, find, rep, n] of sets[name]) {
		if (typeof find === "function") { cache.set(f, find(get(f))); continue; }
		const parts = get(f).split(find);
		if (parts.length - 1 !== n) throw new Error(`${name} ${f}: expected ${n} matches, found ${parts.length - 1}: ${find.slice(0, 80)}`);
		cache.set(f, parts.join(rep));
	}
}
for (const [f, s] of cache) writeFileSync(`${dir}/${f}`, s);
console.log(`applied ${set} to ${dir}`);
