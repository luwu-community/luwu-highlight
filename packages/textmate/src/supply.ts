/** A Registry loadGrammar that supplies each raw grammar under its own scope name, and null for any other scope. */
export function supplyGrammars<G>(grammars: readonly G[]): (scopeName: string) => Promise<G | null> {
	const byScope = new Map(grammars.map((g) => [(g as { scopeName: string }).scopeName, g] as const));
	return async (scopeName) => byScope.get(scopeName) ?? null;
}
