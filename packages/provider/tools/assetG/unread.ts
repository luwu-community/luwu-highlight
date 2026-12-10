// Grammar fields vscode-textmate never reads, which a target can leave out of its asset (omitUnreadFields): the
// grammar's display name, file types and contributor notes, and every rule's comment. Rule names and the
// repository entries that happen to be called "comment" are scopes and rules, and stay.
export const UNREAD_GRAMMAR_FIELDS: readonly string[] = ["information_for_contributors", "fileTypes", "name", "comment"];
export const UNREAD_RULE_FIELDS: readonly string[] = ["comment"];

const RULE_MAPS = new Set(["repository", "captures", "beginCaptures", "endCaptures", "whileCaptures"]);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function rule(value: unknown, drop: readonly string[]): unknown {
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (drop.includes(key)) continue;
    if (key === "patterns" && Array.isArray(child)) out[key] = child.map((r) => rule(r, UNREAD_RULE_FIELDS));
    else if (RULE_MAPS.has(key) && isRecord(child)) out[key] = Object.fromEntries(Object.entries(child).map(([name, r]) => [name, rule(r, UNREAD_RULE_FIELDS)]));
    else out[key] = child;
  }
  return out;
}

/** A copy of a raw grammar without the fields above, every other key in its original order. */
export function withoutUnreadFields(grammar: Record<string, unknown>): Record<string, unknown> {
  return rule(grammar, UNREAD_GRAMMAR_FIELDS) as Record<string, unknown>;
}
