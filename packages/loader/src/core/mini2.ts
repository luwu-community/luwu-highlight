// The minimal exact core over asset G: one scanner loop (leftmost start, lowest index on ties, return at once on a
// match at the start) over the provider's own exact executors: the native RegExp with the surrogate start rule and
// capture conversion, the bounded families, the per-line long-bracket close. It leaves out the provider's combined
// finder, dispatch and memo, which is what keeps it small.
import { createBoundedExecutor } from "@luwu/highlight-provider/bounded/index";
import { captureIndices } from "@luwu/highlight-provider/capture";
import { nativeStartFor } from "@luwu/highlight-provider/combined";
import { createDynamicEndExecutor } from "@luwu/highlight-provider/dynamicEnd";
import { createMatchSubject, subjectContent, type MatchSubject } from "@luwu/highlight-provider/subject";
import type { AssetPin } from "@luwu/highlight-provider/artifact";
import { verifyAssetG } from "./assetG";
export { isEngineInitFailure } from "./assetG";

type Match = { captureIndices: { start: number; end: number; length: number }[] } | null;
type Exec = { match(subject: MatchSubject, start: number): Match };

export async function createLibG(bytes: Uint8Array, overlapDigest = false, pin?: AssetPin) {
  const verified = await verifyAssetG(bytes, overlapDigest, pin);
  const shared = new Map<string, Exec>();
  const executorFor = (source: string): Exec => {
    const plan = verified.planFor(source);
    if (plan !== undefined) {
      if (plan.variantSpec !== null) return createBoundedExecutor({ ...plan, variantSpec: plan.variantSpec }) as Exec;
      let e = shared.get(source);
      if (e === undefined) {
        const rx = plan.expression;
        e = { match(subject, start) { const input = subjectContent(subject); rx.lastIndex = nativeStartFor(input, start); const r = rx.exec(input); return r === null ? null : { captureIndices: captureIndices(subject, r.indices!) }; } };
        shared.set(source, e);
      }
      return e;
    }
    const d = createDynamicEndExecutor(source);
    if (d === null) throw new Error("S3_UNKNOWN_SCANNER_SOURCE");
    return d as Exec;
  };
  const lib = {
    createOnigScanner(sources: string[]) {
      const ex = sources.map(executorFor);
      return {
        findNextMatchSync(str: any, start: number, options?: number) {
          if (options !== undefined && options !== 0) throw new Error("S3_OPTIONS");
          const subject: MatchSubject = typeof str === "string" ? createMatchSubject(str) : str.subject;
          let best: Match = null, bestIndex = -1, bestStart = 0;
          for (let i = 0; i < ex.length; i++) {
            const m = ex[i]!.match(subject, start);
            if (m === null) continue;
            const s = m.captureIndices[0]!.start;
            if (s === start) return { index: i, captureIndices: m.captureIndices };
            if (bestIndex < 0 || s < bestStart) { best = m; bestIndex = i; bestStart = s; }
          }
          return best === null ? null : { index: bestIndex, captureIndices: best.captureIndices };
        },
        dispose() {},
      };
    },
    createOnigString(content: string) { return { content, subject: createMatchSubject(content), dispose() {} }; },
  };
  return { lib, grammars: verified.grammars, identity: verified.identity };
}
