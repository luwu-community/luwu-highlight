// Frozen scopes at depth, a textmate gate on the target LUWU_HL_TARGET names. api.ts promises of tokenizeLine's tokens:
// "`scopes` arrays are shared and frozen", and the promise stays at any depth (the coordinator, 2026-11-15).
// Each nested shape of the target's grammar family is tokenized through tokenizeLine on a fresh grammar at each of
// DEPTHS, 1000 included, and every token's `scopes` must be frozen.
// Usage: bun tools/depth/frozen.ts   Prints one JSON line; exit 1 on any failure.
import { TARGET } from "../../../../tools/shared/targets.ts";
import { freshGrammar, nested, nestedShapes } from "./support.ts";

/** Brackets open on each line: even, so the mixed shapes' two-bracket units fit each. */
const DEPTHS = [2, 4, 64, 250, 1000] as const;

const rows: unknown[] = [];
const failures: string[] = [];
for (const shape of nestedShapes())
	for (const depth of DEPTHS) {
		const grammar = await freshGrammar();
		const { tokens } = grammar.tokenizeLine(nested(shape, depth), null);
		const open = tokens.flatMap((token, i) => (Object.isFrozen(token.scopes) ? [] : [i]));
		rows.push({ shape: shape.name, depth, tokens: tokens.length, notFrozen: open.length });
		const first = open[0];
		if (first !== undefined)
			failures.push(
				`${shape.name} x ${depth}: ${open.length} of ${tokens.length} tokens have a scopes array that is not frozen, the first token ${first} ` +
					`(at ${tokens[first]!.startIndex}), where api.ts promises "\`scopes\` arrays are shared and frozen"`,
			);
	}
console.log(JSON.stringify({ gate: "depth-frozen", target: TARGET.name, runtime: `bun ${Bun.version}`, rows, ...(failures.length > 0 ? { failures } : {}) }));
process.exit(failures.length > 0 ? 1 : 0);
