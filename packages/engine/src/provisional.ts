// Guessed entering states for provisional paint (round 1 #10). A guess is the
// root state at a column-0 statement start that does not look like it sits
// inside an unclosed long bracket. It is only ever painted as provisional and
// always replaced by exact spans; guessed results never enter records or caches.
import { TUNING } from "./features.ts";

const STATEMENT = /^(?:local|const|function|class|trait|declare|export|type|return|if|for|while|repeat|do|end|until|else|elseif|break|continue)\b/;
const LONG_BRACKET = /\[=*\[|\]=*\]/g;

/** Line to start guessing from, in [lowest, vpFrom], or -1 when no line qualifies. */
export function guessStart(text: readonly string[], vpFrom: number, lowest: number): number {
  const floor = Math.max(lowest, vpFrom - TUNING.provisionalScanLines, 0);
  for (let g = Math.min(vpFrom, text.length - 1); g >= floor; g--) {
    if (!STATEMENT.test(text[g]!)) continue;
    return insideLongBracket(text, g) ? -1 : g;
  }
  return -1;
}

/** The nearest long-bracket token above line g is an opener. */
function insideLongBracket(text: readonly string[], g: number): boolean {
  const stop = Math.max(0, g - TUNING.provisionalBracketScanLines);
  for (let i = g - 1; i >= stop; i--) {
    const line = text[i]!;
    if (line.indexOf("[") < 0 && line.indexOf("]") < 0) continue;
    let last: string | null = null;
    LONG_BRACKET.lastIndex = 0;
    for (let m = LONG_BRACKET.exec(line); m !== null; m = LONG_BRACKET.exec(line)) last = m[0];
    if (last !== null) return last[0] === "[";
  }
  return false;
}
