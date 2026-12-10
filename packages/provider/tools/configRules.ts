// The configuration grammars against the rules of the readers they colour for (owned/luaurc/README.md), on the
// oracle: each row is a text cut into spans, and the role every unit of a span must get. Exit 1 on any difference.
//   bun tools/configRules.ts
import { TM, oracleGrammar } from "../../../tools/shared/oracle.ts";
import { target } from "../../../tools/shared/targets.ts";

/** c comment, k key, s string, e escape, n number, t true, false or null, p structure, . no colour. */
type Role = "c" | "k" | "s" | "e" | "n" | "t" | "p" | ".";
/** A span of a row's text and its role; "\n" ends a line. */
type Span = readonly [text: string, role: Role];
const NL: Span = ["\n", "."];

/** Rows by the target whose main grammar they hold for. */
const TABLES: Readonly<Record<string, Readonly<Record<string, readonly Span[]>>>> = {
  // The Luau configuration reader: the Luau lexer and Config.cpp's loop over its tokens
  luaurc: {
    "a line comment": [["// the settings", "c"]],
    "three slashes": [["/// a note", "c"]],
    "a comment after a value": [["true", "t"], [" ", "."], ["// why", "c"]],
    "//= is another token": [["//= x", "."]],
    "a block comment is refused": [["/* x */", "."]],
    "a Luau comment is refused": [["-- x", "."]],
    "a hash is refused": [["# x", "."]],
    "keys in both quotes": [["{", "p"], ['"mode"', "k"], [":", "p"], [" ", "."], ["'strict'", "s"], [",", "p"], [" ", "."], ["'lint'", "k"], [" ", "."], [":", "p"], [" ", "."], ['"x"', "s"], ["}", "p"]],
    "a string without a colon after it": [['"a"', "s"], [" ", "."], ["'b'", "s"]],
    "values": [["[", "p"], ["true", "t"], [",", "p"], [" ", "."], ["false", "t"], [",", "p"], [" null", "."], [",", "p"], [" 1", "."], [",", "p"], [" -1.5", "."], [",", "p"], [" nil", "."], ["]", "p"]],
    "words that only start with a value": [["truex xfalse true_ True", "."]],
    "an escape is the backslash and the unit after it": [['"', "s"], ['\\"', "e"], [" ", "s"], ["\\\\", "e"], [" ", "s"], ["\\n", "e"], [" ", "s"], ["\\u", "e"], ['0041"', "s"]],
    "an escaped quote in a key": [["{", "p"], ['"a\\"b"', "k"], [":", "p"], ["}", "p"]],
    "an unclosed string ends at its line's end": [['"a', "s"], NL, ["true", "t"]],
    "an unclosed single-quoted string too": [["'a", "s"], NL, ["true", "t"]],
    "an escaped backslash at the line's end ends the string there": [['"a', "s"], ["\\\\", "e"], NL, ["true", "t"]],
    "a backslash before the line break continues the string": [["[", "p"], ['"no', "s"], ["\\", "e"], NL, ['check"', "s"], [",", "p"], ["]", "p"]],
    "\\z skips the line break and the blanks after it": [["[", "p"], ['"a', "s"], ["\\z", "e"], NL, ["   ", "e"], ['b"', "s"], [",", "p"], ["]", "p"]],
    "\\z skips blank lines too": [['"a', "s"], ["\\z  ", "e"], NL, NL, ["\t", "e"], ['b"', "s"]],
    "\\z before a quote ends at it": [["[", "p"], ['"a', "s"], ["\\z", "e"], ['"', "s"], [",", "p"], ["]", "p"]],
    "a key whose colon is on a later line is a key": [["{", "p"], ['"k"', "k"], NL, [":", "p"], [" ", "."], ["true", "t"], ["}", "p"]],
    "a comment between a key and its colon": [["{", "p"], ["'k'", "k"], [" ", "."], ["// c", "c"], NL, [":", "p"], ["true", "t"], ["}", "p"]],
    "a key whose string goes on past a line break": [["{", "p"], ['"a\\', "k"], NL, ['b"', "k"], [":", "p"], ["true", "t"], ["}", "p"]],
    "a string where the reader reads a value is no key, a colon after it or not": [["{", "p"], ['"a"', "k"], [":", "p"], [" ", "."], ['"b"', "s"], [":", "."], [" ", "."], ["true", "t"], ["}", "p"], [" ", "."], ["[", "p"], ["'c'", "s"], [":", "."], [" ", "."], ["true", "t"], ["]", "p"]],
    "nested objects and arrays": [["{", "p"], ['"a"', "k"], [":", "p"], [" ", "."], ["{", "p"], ["'b'", "k"], [":", "p"], ["[", "p"], ['"c"', "s"], [",", "p"], [" ", "."], ["true", "t"], ["]", "p"], ["}", "p"], [",", "p"], [" ", "."], ['"d"', "k"], [":", "p"], ["false", "t"], ["}", "p"]],
    "a value in a key's place is plain": [["{", "p"], ["true", "."], [":", "p"], [" ", "."], ["true", "t"], ["}", "p"]],
    "structure outside an object or array is plain": [["} , : ]", "."]],
  },
  // The playground's settings reader: strict JSON, as JSON.parse reads it
  "luwu-playground": {
    "// is not a comment": [["// the settings", "."]],
    "nor after a value": [["true", "t"], [" // why", "."]],
    "a block comment is plain": [["/* x */", "."]],
    "keys and strings": [["{", "p"], ['"mode"', "k"], [":", "p"], [" ", "."], ['"strict"', "s"], [",", "p"], [" ", "."], ['"lint"', "k"], [" ", "."], [":", "p"], [" ", "."], ['"x"', "s"], ["}", "p"]],
    "single quotes make no string": [["{", "p"], ["'a'", "."], [":", "p"], [" ", "."], ["'b'", "."], ["}", "p"]],
    "values": [["[", "p"], ["true", "t"], [",", "p"], [" ", "."], ["false", "t"], [",", "p"], [" ", "."], ["null", "t"], [",", "p"], [" ", "."], ["1", "n"], [",", "p"], [" ", "."], ["-1.5e+3", "n"], [",", "p"], [" ", "."], ["0", "n"], [",", "p"], [" ", "."], ["2E-0", "n"], ["]", "p"]],
    "numbers the reader refuses are plain": [["01 1. .5 +1 - 1x 1e 0x1F NaN Infinity -Infinity", "."]],
    "words that only start with a value": [["truex nullx xfalse True nil", "."]],
    "the reader's escapes": [['"', "s"], ['\\"', "e"], ["\\\\", "e"], ["\\/", "e"], ["\\b\\f\\n\\r\\t", "e"], ["\\u00e9", "e"], ['"', "s"]],
    "any other backslash stays string": [['"\\x \\u00 \\z \\\'"', "s"]],
    "an escaped quote in a key": [["{", "p"], ['"a\\"b"', "k"], [":", "p"], ["}", "p"]],
    "an unclosed string ends at its line's end": [['"a', "s"], NL, ["true", "t"]],
    "a backslash at the line's end ends the string there": [['"a\\', "s"], NL, ["true", "t"]],
    "a trailing comma is plain": [["[", "p"], ["1", "n"], [",", "."], ["]", "p"], [" ", "."], ["{", "p"], ['"a"', "k"], [":", "p"], [" ", "."], ["1", "n"], [", ", "."], ["}", "p"]],
    "a comma whose bracket is on a later line is drawn as structure": [["[", "p"], ["1", "n"], [",", "p"], NL, ["]", "p"]],
    "a key whose colon is on a later line is a key": [["{", "p"], ['"k"', "k"], NL, [":", "p"], [" ", "."], ["1", "n"], ["}", "p"]],
    "a string where the reader reads a value is no key, a colon after it or not": [["{", "p"], ['"a"', "k"], [":", "p"], [" ", "."], ['"b"', "s"], [":", "."], [" ", "."], ["1", "n"], ["}", "p"], [" ", "."], ["[", "p"], ['"c"', "s"], [":", "."], [" ", "."], ["null", "t"], ["]", "p"]],
    "nested objects and arrays": [["{", "p"], ['"a"', "k"], [":", "p"], [" ", "."], ["{", "p"], ['"b"', "k"], [":", "p"], ["[", "p"], ['"c"', "s"], [",", "p"], [" ", "."], ["2", "n"], ["]", "p"], ["}", "p"], [",", "p"], [" ", "."], ['"d"', "k"], [":", "p"], ["null", "t"], ["}", "p"]],
    "a value in a key's place is plain": [["{", "p"], ["1", "."], [":", "p"], [" ", "."], ["true", "t"], ["}", "p"]],
    "structure outside an object or array is plain": [["} , : ]", "."]],
  },
};

const roleOf = (scopes: readonly string[]): Role => {
  for (let i = scopes.length - 1; i > 0; i--) {
    const s = scopes[i]!;
    if (s.startsWith("constant.character.escape")) return "e";
    if (s.startsWith("comment")) return "c";
    if (s.startsWith("support.type.property-name")) return "k";
    if (s.startsWith("string")) return "s";
    if (s.startsWith("constant.numeric")) return "n";
    if (s.startsWith("constant.language")) return "t";
    if (s.startsWith("punctuation")) return "p";
  }
  return ".";
};

const failures: { target: string; row: string; line: number; want: string; got: string }[] = [];
let rows = 0;
for (const [name, table] of Object.entries(TABLES)) {
  const grammar = await oracleGrammar(target(name));
  for (const [row, spans] of Object.entries(table)) {
    rows++;
    const text = spans.map(([t]) => t).join("");
    const want = spans.map(([t, r]) => (t === "\n" ? "\n" : r.repeat(t.length))).join("").split("\n");
    let state = TM.INITIAL;
    text.split("\n").forEach((line, index) => {
      const result = grammar.tokenizeLine(line, state);
      state = result.ruleStack;
      let got = "";
      for (const token of result.tokens) got += roleOf(token.scopes).repeat(Math.max(0, Math.min(token.endIndex, line.length) - token.startIndex));
      if (got !== want[index]) failures.push({ target: name, row, line: index, want: want[index]!, got });
    });
  }
}
console.log(JSON.stringify({ rows, failures }, null, 1));
process.exit(failures.length === 0 ? 0 : 1);
