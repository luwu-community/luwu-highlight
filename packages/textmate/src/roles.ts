// Contract C1: the Luwu lexical role classifier, versioned. The innermost scope with a role wins;
// the root scope (index 0) never counts; 0 is the default role and is not emitted.
// Bump ROLE_CLASSIFIER_VERSION whenever RULES or the matching changes: persisted caches key on it.

export const ROLE_CLASSIFIER_VERSION = "luwu-roles/3 (JSON quotes and comment marks)";

/** Role id -> name. Ids are frozen per version and fit in 8 bits (C2). */
export const ROLE_NAMES = Object.freeze([
	"default", "comment", "string", "constant.numeric", "constant", "keyword.operator",
	"keyword", "function", "type", "variable", "punctuation",
] as const);

export type RoleId = number;

// Prefix rules in priority order: the first prefix that equals the scope or is followed by "." wins,
// so a more specific prefix must come before a general one.
const RULES: readonly (readonly [string, RoleId])[] = [
	["comment", 1],
	// Markdown in doc comments. Block comments scope only their delimiters and prose as comment, so these need their own rule.
	["markup", 1], ["entity.name.section", 1], ["string.other.link", 1],
	["punctuation.definition.heading", 1], ["punctuation.definition.list", 1], ["punctuation.definition.raw", 1],
	// VS Code's JSON grammars scope a string's quotes, a key's quotes and a comment's marks as punctuation inside them;
	// they take the role of what they enclose. The comment rule names JSON, as Luau's comment marks keep their role.
	["punctuation.definition.string", 2], ["punctuation.support.type.property-name", 8], ["punctuation.definition.comment.json", 1],
	["string", 2], ["constant.numeric", 3], ["constant", 4], ["keyword.operator", 5],
	["keyword", 6], ["storage.type", 8], ["storage", 6], ["entity.name.function", 7], ["support.function", 7],
	["entity.name.type", 8], ["support.type", 8], ["variable", 9], ["entity", 9], ["support", 9], ["punctuation", 10],
];

const scopeRole = new Map<string, number>();

/** Role of one scope name, or -1 when no rule matches. */
export function roleOfScope(scope: string): number {
	let r = scopeRole.get(scope);
	if (r === undefined) {
		r = -1;
		for (const [prefix, id] of RULES) {
			if (scope === prefix || (scope.length > prefix.length && scope.charCodeAt(prefix.length) === 46 && scope.lastIndexOf(prefix, 0) === 0)) { r = id; break; }
		}
		scopeRole.set(scope, r);
	}
	return r;
}

/** C1: role of a full scope list (root first). */
export function classify(scopes: readonly string[]): RoleId {
	for (let k = scopes.length - 1; k >= 1; k--) {
		const r = roleOfScope(scopes[k]!);
		if (r >= 0) return r;
	}
	return 0;
}

for (const [, id] of RULES) if (id <= 0 || id > 255 || id >= ROLE_NAMES.length) throw new Error("ROLE_TABLE");
