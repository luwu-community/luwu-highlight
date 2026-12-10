// Which regular expressions of a target's grammars its corpus reaches, measured on the oracle.
// Every match, begin, end and while of the raw grammars is a site; a site is hit when Oniguruma returns it as the
// winning pattern of a scan. Run it after a grammar change to see what the corpus does not exercise yet.
//   bun tools/corpusCoverage.ts [set] [--json out.json]      (set: a pinned set of the target, default conformance)
// It reads release vscode-textmate's private fields, so it is a probe and no step of tools/check.ts.
import { writeFileSync } from "node:fs";
import { splitLines } from "./shared/corpus.ts";
import { TM, oracleGrammar } from "./shared/oracle.ts";
import { TARGET } from "./shared/targets.ts";

type Field = "match" | "begin" | "end" | "while";
interface Site { readonly scope: string; readonly path: string; readonly field: Field; readonly entry: string; readonly source: string }
const CAPTURES = ["captures", "beginCaptures", "endCaptures", "whileCaptures"];
const key = (scope: string, path: string, field: Field) => `${scope}|${path}|${field}`;

/** Every rule of a raw grammar with its JSON path ("patterns[3]", "repository.comment.patterns[0]"). */
function eachRule(raw: any, visitRule: (node: any, path: string, entry: string) => void): void {
  const visit = (node: any, path: string, entry: string) => {
    if (node === null || typeof node !== "object") return;
    visitRule(node, path, entry);
    if (Array.isArray(node.patterns)) node.patterns.forEach((p: any, i: number) => visit(p, `${path}${path ? "." : ""}patterns[${i}]`, entry));
    for (const c of CAPTURES) if (node[c] && typeof node[c] === "object") for (const k of Object.keys(node[c])) visit(node[c][k], `${path}.${c}.${k}`, entry);
  };
  (raw.patterns as any[]).forEach((p, i) => visit(p, `patterns[${i}]`, "$self"));
  for (const name of Object.keys(raw.repository ?? {})) if (name !== "$self" && name !== "$base") visit(raw.repository[name], `repository.${name}`, name);
}

function sites(scope: string, raw: any): Site[] {
  const out: Site[] = [];
  eachRule(raw, (node, path, entry) => {
    for (const f of ["match", "begin", "end", "while"] as const) if (typeof node[f] === "string") out.push({ scope, path, field: f, entry, source: node[f] });
  });
  return out;
}

/** Tokenizes the files on a fresh oracle grammar and returns the keys of the sites that won a scan. */
async function measure(files: readonly { text: string }[]): Promise<{ hits: Set<string>; unmapped: number }> {
  const g = await oracleGrammar();
  g.tokenizeLine("x", TM.INITIAL, 0);
  // Tag each compiled scanner with the rule that compiled it, then record winners by owner.
  const owner = new WeakMap<object, { rule: any; kind: "patterns" | "while" }>();
  const protos = new Set<any>();
  for (const r of g._ruleId2desc) if (r) protos.add(Object.getPrototypeOf(r));
  for (const p of protos) {
    for (const [m, kind] of [["compileAG", "patterns"], ["compileWhileAG", "while"]] as const) {
      if (!Object.prototype.hasOwnProperty.call(p, m)) continue;
      const orig = p[m];
      p[m] = function (this: any, ...args: unknown[]) { const cr = orig.apply(this, args); owner.set(cr, { rule: this, kind }); return cr; };
    }
  }
  const compiled = g._ruleId2desc.find((r: any) => r?._cachedCompiledPatterns?._cached || r?._cachedCompiledPatterns?._anchorCache?.A0_G0)._cachedCompiledPatterns;
  const scannerProto = Object.getPrototypeOf(compiled._cached ?? compiled._anchorCache.A0_G0);
  const won: { owner: number; ruleId: number; kind: string }[] = [];
  const find = scannerProto.findNextMatchSync;
  scannerProto.findNextMatchSync = function (this: any, ...args: unknown[]) {
    const r = find.apply(this, args);
    if (r) { const o = owner.get(this); won.push({ owner: o?.rule.id ?? -99, ruleId: r.ruleId, kind: o?.kind ?? "?" }); }
    return r;
  };
  try {
    for (const { text } of files) {
      let state = TM.INITIAL;
      for (const line of splitLines(text)) state = g.tokenizeLine(line, state, 0).ruleStack;
    }
  } finally {
    scannerProto.findNextMatchSync = find;
  }
  // Rule id to (scope, path): vscode-textmate stores the ids on its cloned raw rules.
  const located = new Map<number, { scope: string; path: string }>();
  for (const [scope, raw] of [[g._rootScopeName, g._grammar], ...Object.entries(g._includedGrammars)] as [string, any][]) {
    eachRule(raw, (node, path) => { if (typeof node.id === "number" && (typeof node.match === "string" || typeof node.begin === "string")) located.set(node.id, { scope, path }); });
  }
  const hits = new Set<string>();
  let unmapped = 0;
  for (const h of won) {
    const at = located.get(h.kind === "while" || h.ruleId === -1 ? h.owner : h.ruleId);
    if (at === undefined) { unmapped++; continue; }
    if (h.kind === "while") hits.add(key(at.scope, at.path, "while"));
    else if (h.ruleId === -1) hits.add(key(at.scope, at.path, "end"));
    else { hits.add(key(at.scope, at.path, "match")); hits.add(key(at.scope, at.path, "begin")); }
  }
  return { hits, unmapped };
}

const set = process.argv[2] !== undefined && !process.argv[2].startsWith("--") ? process.argv[2] : "conformance";
const { hits, unmapped } = await measure(TARGET.corpus(set));
// Tokenizing starts from the main grammar, so another root is measured under its own target.
const reports = TARGET.grammarTexts().map((text) => JSON.parse(text)).filter((raw) => !TARGET.roots.slice(1).includes(raw.scopeName)).map((raw) => {
  const all = sites(raw.scopeName, raw);
  const missed = all.filter((s) => !hits.has(key(s.scope, s.path, s.field)));
  return { scope: raw.scopeName as string, sites: all.length, hit: all.length - missed.length, missed };
});
for (const r of reports) {
  console.log(`${r.scope}: ${r.hit}/${r.sites} regular expressions reached by ${TARGET.name} ${set}`);
  for (const m of r.missed) console.log(`  miss ${m.entry} ${m.path} ${m.field} ${JSON.stringify(m.source).slice(0, 100)}`);
}
console.log(`hits that map to no site: ${unmapped}`);
const out = process.argv.indexOf("--json");
if (out > 0) writeFileSync(process.argv[out + 1]!, `${JSON.stringify({ target: TARGET.name, set, unmapped, reports }, null, 1)}\n`);
process.exit(unmapped === 0 ? 0 : 1);
