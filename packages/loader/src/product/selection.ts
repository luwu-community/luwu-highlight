import type { AssetCacheMode } from "./assetReader";
import type { LexicalStartupFailureCode } from "./failure";

// The selection vocabulary, declared once. Dependency-free at runtime, so the
// page-side worker protocol can validate it without reaching the selector,
// vscode-textmate, or any provider.
export const LEXICAL_SELECTION_POLICIES = ["prefer-javascript", "force-javascript", "force-oniguruma"] as const;
export type LexicalSelectionPolicy = typeof LEXICAL_SELECTION_POLICIES[number];
/** The only codes that may become a restart request, and only under prefer-javascript. */
export const LEXICAL_FALLBACK_CODES = [
  "S4_JS_CAPABILITY_UNAVAILABLE", "S4_JS_MODULE_IMPORT_FAILED", "S4_JS_ENGINE_INIT_FAILED", "S4_CANARY_MISMATCH",
] as const satisfies readonly LexicalStartupFailureCode[];
export type LexicalFallbackCode = typeof LEXICAL_FALLBACK_CODES[number];
/** The asset reader keeps its own check of the same pair; the type below binds them. */
export const ASSET_CACHE_MODES = ["default", "reload"] as const;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const modesMatch: Same<typeof ASSET_CACHE_MODES[number], AssetCacheMode> = true;
void modesMatch;

export function oneOf<const T>(list: readonly T[], value: unknown): value is T {
  return (list as readonly unknown[]).includes(value);
}
