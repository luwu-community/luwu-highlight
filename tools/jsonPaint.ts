// VS Code's two JSON grammars as the page paints them: their tokens on the oracle, each given its role by the role
// classifier (packages/textmate/src/roles.ts). Each row is a text cut into spans with the role every unit of a span
// must get, held for both grammars; then every file of the JSON targets' corpus must paint alike in the two. Exit 1 on
// any difference.
//   bun tools/jsonPaint.ts
import { classify } from "../packages/textmate/src/roles.ts";
import { splitLines } from "./shared/corpus.ts";
import { TM, oracleGrammar } from "./shared/oracle.ts";
import { target } from "./shared/targets.ts";

/** The roles by their classifier ids: c comment, s string, n number, t constant, k type (a key), p punctuation, . none. */
const ROLE = { ".": 0, c: 1, s: 2, n: 3, t: 4, k: 8, p: 10 } as const;
type Role = keyof typeof ROLE;
/** A span of a row's text and its role; "\n" ends a line. */
type Span = readonly [text: string, role: Role];
const NL: Span = ["\n", "."];

/** The JSON targets, each VS Code's grammar of that name as its main one. */
const GRAMMARS = ["json", "jsonc"] as const;

/** What the page paints, the same in both grammars: a key's quotes with its key, a string's with its string, a comment's marks with its comment. */
const ROWS: Readonly<Record<string, readonly Span[]>> = {
  "a key, its quotes with it": [["{", "p"], ['"mode"', "k"], [":", "p"], [" ", "."], ['"strict"', "s"], ["}", "p"]],
  "a string, its quotes with it": [["[", "p"], ['"a"', "s"], [",", "p"], [" ", "."], ['""', "s"], ["]", "p"]],
  "a line comment, its slashes with it": [["// the settings", "c"]],
  "a line comment after a value": [["[", "p"], ["true", "t"], [" ", "."], ["// why", "c"], NL, ["]", "p"]],
  "a block comment, its marks with it": [["/* x */", "c"], [" ", "."], ["true", "t"]],
  "a documentation comment": [["/** x */", "c"]],
  "a block comment over two lines": [["/* a", "c"], NL, ["b */", "c"]],
  "values": [["[", "p"], ["true", "t"], [",", "p"], [" ", "."], ["false", "t"], [",", "p"], [" ", "."], ["null", "t"], [",", "p"], [" ", "."], ["-1.5e+3", "n"], [",", "p"], [" ", "."], ["0", "n"], ["]", "p"]],
  "an escape is a constant inside its string": [['"a', "s"], ["\\n", "t"], ["\\u0041", "t"], ['b"', "s"]],
  "an unknown escape stays string": [['"a\\xb"', "s"]],
  "an escaped quote in a key": [["{", "p"], ['"a', "k"], ['\\"', "t"], ['b"', "k"], [":", "p"], [" ", "."], ["1", "n"], ["}", "p"]],
  "a trailing comma is punctuation": [["[", "p"], ["1", "n"], [",", "p"], ["]", "p"]],
  "a key whose value is on the next line": [["{", "p"], ['"k"', "k"], [":", "p"], NL, ["1", "n"], ["}", "p"]],
  "text no rule takes is plain": [["{", "p"], ['"a"', "k"], [":", "p"], [" ", "."], ["1", "n"], [" ", "."], ["x", "."], ["}", "p"]],
};

/** The rows' roles per unit, line by line, as the row wants them and as the grammar paints them. */
function rowDiffs(grammar: any, spans: readonly Span[]): { line: number; want: string; got: string }[] {
  const text = spans.map(([t]) => t).join("");
  const want = spans.map(([t, r]) => (t === "\n" ? "\n" : r.repeat(t.length))).join("").split("\n");
  const out: { line: number; want: string; got: string }[] = [];
  let state = TM.INITIAL;
  text.split("\n").forEach((line, index) => {
    const result = grammar.tokenizeLine(line, state);
    state = result.ruleStack;
    const got = paint(result.tokens, line.length).map(letter).join("");
    if (got !== want[index]) out.push({ line: index, want: want[index]!, got });
  });
  return out;
}

const LETTERS = new Map<number, Role>(Object.entries(ROLE).map(([letter, id]) => [id, letter as Role]));
const letter = (id: number): string => LETTERS.get(id) ?? `<${id}>`;

/** Each unit's role on one line, from the line's tokens. */
function paint(tokens: readonly { startIndex: number; endIndex: number; scopes: readonly string[] }[], length: number): number[] {
  const roles = new Array<number>(length).fill(0);
  for (const token of tokens) roles.fill(classify(token.scopes), token.startIndex, Math.min(token.endIndex, length));
  return roles;
}

const failures: unknown[] = [];
const grammars = new Map<string, any>();
for (const name of GRAMMARS) grammars.set(name, await oracleGrammar(target(name)));

for (const [name, grammar] of grammars)
  for (const [row, spans] of Object.entries(ROWS)) for (const diff of rowDiffs(grammar, spans)) failures.push({ grammar: name, row, ...diff });

// Every file of the JSON targets' corpus (the same files for both), line by line from the initial state, painted by both grammars
const [json, jsonc] = GRAMMARS.map((name) => grammars.get(name));
const corpus = target("json").corpus("conformance");
let lines = 0;
for (const { file, text } of corpus) {
  let a = TM.INITIAL, b = TM.INITIAL;
  splitLines(text).forEach((line, index) => {
    const ra = json.tokenizeLine(line, a), rb = jsonc.tokenizeLine(line, b);
    a = ra.ruleStack;
    b = rb.ruleStack;
    lines++;
    const pa = paint(ra.tokens, line.length), pb = paint(rb.tokens, line.length);
    const at = pa.findIndex((role, i) => role !== pb[i]);
    if (at >= 0 && failures.length < 50) failures.push({ alike: file, line: index, column: at, json: letter(pa[at]!), jsonc: letter(pb[at]!) });
  });
}

console.log(JSON.stringify({ rows: Object.keys(ROWS).length * GRAMMARS.length, files: corpus.length, lines, failures }, null, 1));
process.exit(failures.length === 0 ? 0 : 1);
