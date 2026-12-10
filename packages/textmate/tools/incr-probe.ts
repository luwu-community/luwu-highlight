// Unscored probe: how much of a line retokenizeLineEdited reruns, and its time against a full recorded tokenize.
// Usage: bun tools/incr-probe.ts [js|onig]. Not a scoreboard figure; take the bench lock before a timed run.
import { createSealedJsProviderFactory } from "@luwu/highlight-provider";
import { toTextMateOnigLib } from "@luwu/highlight-provider/textmate-adapter";
import * as HL from "../src/index.ts";
import { HL_INCREMENTAL_STATS } from "../src/incremental.ts";
import { onigLib } from "../../../tools/shared/oracle.ts";
import { TARGET } from "../../../tools/shared/targets.ts";

const engine = process.argv[2] ?? "js";
const lib: any = engine === "onig"
	? await onigLib()
	: toTextMateOnigLib((await createSealedJsProviderFactory(TARGET.pin()).create({ artifactBytes: TARGET.assetBytes() })) as never);
const raws = TARGET.grammarTexts().map(text => JSON.parse(text));
const g: any = await new HL.Registry({ onigLib: Promise.resolve(lib), loadGrammar: HL.supplyGrammars(raws) }).loadGrammar(TARGET.scope);
const prelude = g.tokenizeLine("local _ = 0", HL.INITIAL).ruleStack;
const repU = (u: string, n: number) => { let s = ""; while (s.length < n) s += u; return s.slice(0, n); };
const shapes: Record<string, string> = {
	typeUnion: `type T = ${"A | ".repeat(16000)}A`.slice(0, 64000),
	member: ("x = " + repU("a.b.c:d(e).f[g].h:i() + ", 64000)),
	types: ("type T = " + repU("{ field: number, other: string?, fn: (a: number) -> boolean } | ", 64000)),
	localNames: `local ${Array.from({ length: 16000 }, (_, i) => `v${i}`).join(", ")}`.slice(0, 64000),
};
const med = (a: number[]) => [...a].sort((p, q) => p - q)[a.length >> 1]!;
for (const [name, line] of Object.entries(shapes)) {
	for (const [label, x] of [["append", line.length], ["middle", line.length >> 1]] as const) {
		const nl = line.slice(0, x) + "x" + line.slice(x);
		const rec = g.tokenizeLineRecorded(line, prelude).record;
		const totalIters = (rec as any).iters?.n ?? 0;
		const tf: number[] = [], ti: number[] = [];
		let iters = 0;
		for (let i = 0; i < 7; i++) {
			let t = performance.now(); g.retokenizeLineEdited(rec, nl, { start: x, oldEnd: x, newEnd: x + 1 }); ti.push(performance.now() - t);
			iters = HL_INCREMENTAL_STATS.iterations;
			t = performance.now(); g.tokenizeLinePacked(nl, prelude); tf.push(performance.now() - t);
		}
		console.log(JSON.stringify({ engine, shape: name, len: line.length, edit: label, totalIterations: totalIters, rerunIterations: iters, fullPackedMs: +med(tf).toFixed(2), editedMs: +med(ti).toFixed(2) }));
	}
}
