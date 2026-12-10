// Writes the seeded fuzz files of the Luau configuration corpus (tools/corpus/luaurc/synthetic/fuzz/): runs of the reader's
// tokens and the characters around them, so the exactness checks meet shapes no real file has.
//   bun tools/luaurcFuzz.ts        then bun tools/recordCorpus.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { REPO } from "./shared/paths.ts";

const OUT = `${REPO}/tools/corpus/luaurc/synthetic/fuzz`;
const COUNT = 400;
const PIECES = [
  "{", "}", "[", "]", ",", ":", '"', "'", '"a"', "'b'", '"k":', "'k':", "\\", "\\\n", "\\z", "\\z  \n", "\\u{1F600}", "\\x41",
  "\n", "\n", "\r\n", "\r", "\t", " ", "  ", "/", "//", "//=", "/*", "*/", "--", "--[[", "[[", "]]", "#", "=", "`",
  "true", "false", "null", "nil", "truex", "0", "-1", "1.5e3", "0x10", ".", "x", "_", "é", " ", " ", "\u{1F600}",
  "//c\n", "/* c */", '"languageMode"', '"nocheck"', '"lint":{', '"*":true',
];

let seed = 7;
const random = (): number => ((seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0) >>> 0) / 2 ** 32;

mkdirSync(OUT, { recursive: true });
for (let i = 0; i < COUNT; i++) {
  let text = "";
  const length = 5 + Math.floor(random() * 200);
  for (let k = 0; k < length; k++) text += PIECES[Math.floor(random() * PIECES.length)];
  writeFileSync(`${OUT}/f${String(i).padStart(3, "0")}.luaurc`, text);
}
console.log(`luaurcFuzz: ${COUNT} files in ${OUT}`);
