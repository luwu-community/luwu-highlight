// Scanner-call traces: every findNextMatchSync vscode-textmate makes while tokenizing a corpus set of the target
// with the (?WDS) Oniguruma oracle, with the oracle's result. Recorded on first use into the scratch folder, keyed
// by the inputs.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { splitLines } from "../../../../tools/shared/corpus.ts";
import { TM, onigLib, releaseGrammar } from "../../../../tools/shared/oracle.ts";
import { ONIG_WASM, SCRATCH } from "../../../../tools/shared/paths.ts";
import { TARGET } from "../../../../tools/shared/targets.ts";
import type { Trace } from "./pure.ts";

function fingerprint(name: string): string {
  const h = createHash("sha256");
  for (const text of TARGET.grammarTexts()) h.update(text).update("\0");
  h.update(readFileSync(ONIG_WASM));
  for (const { file, text } of TARGET.corpus(name)) h.update(file).update("\0").update(text).update("\0");
  return h.digest("hex").slice(0, 16);
}

async function record(name: string, base: string): Promise<Trace> {
  const inner = await onigLib();
  const scanners: string[][] = [];
  const lines: string[] = [];
  const lineIds = new Map<object, number>();
  const calls: number[] = [];
  const results: number[] = [];
  const lib = {
    createOnigString(s: string) { const o = inner.createOnigString(s); lineIds.set(o, lines.length); lines.push(s); return o; },
    createOnigScanner(sources: string[]) {
      const id = scanners.length; scanners.push([...sources]);
      const sc = inner.createOnigScanner(sources);
      return {
        findNextMatchSync(v: any, p: number) {
          const r = sc.findNextMatchSync(v, p);
          const line = typeof v === "string" ? -1 : lineIds.get(v)!;
          if (line === -1) throw new Error("TRACE_PRIMITIVE_STRING");
          calls.push(id, line, p, results.length);
          if (r === null) results.push(-1);
          else { results.push(r.index, r.captureIndices.length); for (const c of r.captureIndices) results.push(c.start, c.end); }
          return r;
        },
        dispose: () => sc.dispose(),
      };
    },
  };
  const { grammar } = await releaseGrammar(lib);
  for (const { text } of TARGET.corpus(name)) {
    let stack = TM.INITIAL;
    for (const line of splitLines(text)) stack = grammar.tokenizeLine(line, stack, 0).ruleStack;
  }
  const trace: Trace = { corpus: name, scanners, lines, calls: Int32Array.from(calls), results: Int32Array.from(results) };
  writeFileSync(`${base}.calls.bin`, new Uint8Array(trace.calls.buffer));
  writeFileSync(`${base}.results.bin`, new Uint8Array(trace.results.buffer));
  writeFileSync(`${base}.json`, JSON.stringify({ corpus: name, scanners, lines }));
  return trace;
}

const cache = new Map<string, Trace>();
export async function ensureTrace(name: string): Promise<Trace> {
  const hit = cache.get(name);
  if (hit) return hit;
  const dir = `${SCRATCH}/traces`;
  mkdirSync(dir, { recursive: true });
  const base = `${dir}/trace-${TARGET.name}-${name}-${fingerprint(name)}`;
  let trace: Trace;
  if (existsSync(`${base}.json`)) {
    const i32 = (p: string) => { const b = readFileSync(p); return new Int32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
    trace = { ...JSON.parse(readFileSync(`${base}.json`, "utf8")), calls: i32(`${base}.calls.bin`), results: i32(`${base}.results.bin`) };
  } else trace = await record(name, base);
  cache.set(name, trace);
  return trace;
}

/** Synchronous access for code that runs after ensureTrace. */
export function loadTrace(name: string): Trace {
  const t = cache.get(name);
  if (!t) throw new Error(`trace ${name} not loaded; call ensureTrace first`);
  return t;
}

if (import.meta.main) {
  for (const name of process.argv.slice(2)) {
    const t = await ensureTrace(name);
    console.log(JSON.stringify({ target: TARGET.name, corpus: name, scanners: t.scanners.length, lines: t.lines.length, calls: t.calls.length / 4 }));
  }
}
