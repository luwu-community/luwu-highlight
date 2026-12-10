// Oniguruma source to JavaScript RegExp under the strict policy the provider
// requires: flags exactly "dgv", no emulation options, and nothing the
// provider's source analyses cannot read (inline modifiers).
import { toRegExpDetails } from "oniguruma-to-es";

/** (?WDS) semantics, exact or nothing, ES2024 "v" mode with indices: the policy the landed plan was translated under. */
export const CONVERSION_POLICY = {
  flags: "WDS",
  accuracy: "strict",
  global: true,
  hasIndices: true,
  target: "ES2024",
  rules: { allowOrphanBackrefs: true, captureGroup: true },
} as const;

export type Translation =
  | { readonly ok: true; readonly pattern: string }
  | { readonly ok: false; readonly reason: string };

const INLINE_MODIFIER = /\(\?[a-zA-Z]*-?[a-zA-Z]+[:)]/;

/** "(?i:", "(?-s)" and the like outside escapes and classes; the analyses read source text only. */
export function hasInlineModifier(pattern: string): boolean {
  let depth = 0;
  for (let index = 0; index < pattern.length; index += 1) {
    const unit = pattern[index];
    if (unit === "\\") { index += 1; continue; }
    if (depth > 0) { if (unit === "[") depth += 1; else if (unit === "]") depth -= 1; continue; }
    if (unit === "[") { depth = 1; continue; }
    if (unit === "(" && INLINE_MODIFIER.test(pattern.slice(index, index + 12)) && !/^\(\?[:=!<]/.test(pattern.slice(index, index + 3))) return true;
  }
  return false;
}

export function translate(source: string): Translation {
  let details: ReturnType<typeof toRegExpDetails>;
  try {
    details = toRegExpDetails(source, CONVERSION_POLICY);
  } catch (error) {
    return { ok: false, reason: `untranslatable: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (details.flags !== "dgv") return { ok: false, reason: `flags ${details.flags}` };
  if (details.options !== undefined) return { ok: false, reason: `needs emulation options ${JSON.stringify(details.options)}` };
  if (hasInlineModifier(details.pattern)) return { ok: false, reason: "inline modifier" };
  try {
    new RegExp(details.pattern, details.flags);
  } catch {
    return { ok: false, reason: "does not compile" };
  }
  return { ok: true, pattern: details.pattern };
}
