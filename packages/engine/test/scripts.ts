// Edit scripts as line splices. Positions follow the scoreboard's A7 rules
// (bench/scoreboard/shared/editScripts.ts), derived from oracle root flags.
import type { LineSplice } from "../src/protocol.ts";

export type Op = (lines: readonly string[]) => LineSplice;
export interface Script { readonly id: string; readonly ops: readonly Op[] }

export const K1_TEXT = "local scoreboardValue = alpha + beta * gamma - delta / 42 ; ";

export function applySplice(lines: readonly string[], sp: LineSplice): string[] {
  return [...lines.slice(0, sp.from), ...sp.lines, ...lines.slice(sp.oldTo)];
}

/** Insert text at (line, col); "\n" in text splits the line. */
export const insertAt = (line: number, col: number, text: string): Op => ls => {
  const cur = ls[line]!;
  return { from: line, oldTo: line + 1, lines: (cur.slice(0, col) + text + cur.slice(col)).split("\n") };
};
/** Delete `count` characters before col on one line. */
export const backspace = (line: number, col: number, count = 1): Op => ls => {
  const cur = ls[line]!;
  return { from: line, oldTo: line + 1, lines: [cur.slice(0, col - count) + cur.slice(col)] };
};
export const deleteLines = (from: number, count: number): Op => () => ({ from, oldTo: from + count, lines: [] });
export const insertLines = (at: number, texts: readonly string[]): Op => () => ({ from: at, oldTo: at, lines: texts });
export const joinWithPrevious = (line: number): Op => ls => ({ from: line - 1, oldTo: line + 1, lines: [ls[line - 1]! + ls[line]!] });
export const replaceLine = (line: number, texts: readonly string[]): Op => () => ({ from: line, oldTo: line + 1, lines: texts });

const typeText = (text: string, line: number, col: number): Op[] => [...text].map((ch, i) => insertAt(line, col + i, ch));
const backspaces = (count: number, line: number, endCol: number): Op[] => Array.from({ length: count }, (_, i) => backspace(line, endCol - i));

export interface Positions { k1Line: number; k2Line: number }

/** A7 rev 2, 0-based: K1 end of the first root-end line at or after floor(N/2); K2 first root-start line at or after line 20 (1-based). */
export function positions(endIsRoot: readonly boolean[]): Positions | null {
  const n = endIsRoot.length;
  let k1 = -1, k2 = -1;
  for (let i = Math.max(0, Math.floor(n / 2) - 1); i < n; i++) if (endIsRoot[i]) { k1 = i; break; }
  for (let i = Math.min(19, n - 1); i < n; i++) if (i === 0 || endIsRoot[i - 1]) { k2 = i; break; }
  return k1 < 0 || k2 < 0 ? null : { k1Line: k1, k2Line: k2 };
}

export function scriptsFor(lines: readonly string[], pos: Positions, mSource: readonly string[]): Script[] {
  const n = lines.length;
  const { k1Line, k2Line } = pos;
  const out: Script[] = [];
  out.push({ id: "K1", ops: [insertAt(k1Line, lines[k1Line]!.length, "\n"), ...typeText(K1_TEXT, k1Line + 1, 0)] });
  out.push({ id: "K2", ops: [
    ...typeText("--[[", k2Line, 0), ...backspaces(4, k2Line, 4),
    ...typeText("[[", k2Line, 0), ...backspaces(2, k2Line, 2),
    ...typeText("`", k2Line, 0), ...backspaces(1, k2Line, 1),
  ] });
  if (k2Line > 6) {
    // RA2's failing shape: open a block comment, press Enter above it, then delete the opener.
    out.push({ id: "K2-enter-above", ops: [...typeText("--[[", k2Line, 0), insertAt(5, 0, "\n"), ...backspaces(4, k2Line + 1, 4)] });
  }
  if (n >= 100) {
    const pasted = mSource.slice(0, 500);
    out.push({ id: "K5-paste-undo", ops: [insertAt(99, 0, `${pasted.join("\n")}\n`), deleteLines(99, pasted.length)] });
  }
  if (n > 70) {
    const mid = Math.floor(n / 2);
    const removed = lines.slice(mid, mid + 30);
    out.push({ id: "delete-undo", ops: [deleteLines(mid, 30), insertLines(mid, removed)] });
  }
  if (k2Line + 4 < n) {
    const a = lines[k2Line]!, b = lines[k2Line + 1]!;
    out.push({ id: "join-split", ops: [joinWithPrevious(k2Line + 1), replaceLine(k2Line, [a, b]), ...typeText("[==[", k2Line, 0), deleteLines(k2Line + 1, 3), insertLines(k2Line + 1, lines.slice(k2Line + 1, k2Line + 4)), ...backspaces(4, k2Line, 4)] });
  }
  return out;
}
