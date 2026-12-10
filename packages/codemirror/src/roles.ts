// Role ids follow C1 (packages/textmate/src/roles.ts). Until TM ships it, the ids
// are G2's rules, the same table LOAD's provisional roles.ts uses.
import { Decoration, EditorView } from "@codemirror/view";

export const ROLE_NAMES = [
  "default", "comment", "string", "number", "constant", "operator",
  "keyword", "function", "type", "variable", "punctuation",
] as const;

export const ROLE_LIMIT = 256;
export const COMMENT_ROLE = ROLE_NAMES.indexOf("comment");
export const roleClass = (role: number): string => `lw-r${role}`;

/** One cached mark per role id, as CodeMirror's TreeHighlighter caches one per style. */
const marks: Decoration[] = [];
export function roleMark(role: number): Decoration {
  return marks[role] ?? (marks[role] = Decoration.mark({ class: roleClass(role) }));
}

/** Default light palette; a product theme replaces it with its own role colours. */
export const roleTheme = EditorView.baseTheme({
  [`.${roleClass(1)}`]: { color: "#6a737d", fontStyle: "italic" },
  [`.${roleClass(2)}`]: { color: "#032f62" },
  [`.${roleClass(3)}`]: { color: "#005cc5" },
  [`.${roleClass(4)}`]: { color: "#005cc5" },
  [`.${roleClass(5)}`]: { color: "#d73a49" },
  [`.${roleClass(6)}`]: { color: "#d73a49" },
  [`.${roleClass(7)}`]: { color: "#6f42c1" },
  [`.${roleClass(8)}`]: { color: "#22863a" },
  [`.${roleClass(9)}`]: { color: "#e36209" },
  [`.${roleClass(10)}`]: { color: "#24292e" },
});
