# The Luau configuration grammar

`Luaurc.tmLanguage.json` (`source.luaurc`) colours `.luaurc` and `.robloxrc`.
It is written in this repository, not copied from anywhere, so it lives here
rather than under `grammar/`, which holds verbatim copies only. It is this
repository's own work under its MIT license.

These files are not JSON. The language server reads them with the Luau lexer
and a small loop over its tokens (Luau `Config/src/Config.cpp`, `parseJson`,
and `Ast/src/Lexer.cpp`), and the grammar follows that reader:

| Text | The reader | The grammar |
| --- | --- | --- |
| `//` to the line's end | a comment between any two tokens | comment |
| `//=` | a different token, refused | plain |
| `/* */`, `--`, `#` | refused | plain |
| `"..."` and `'...'` | strings, escapes checked for shape and kept raw | string; where an object expects a key, a type name |
| `\` and the unit after it, in a string | an escape | escape, except in a key, which is one type name |
| `\` before a line break, in a string | the string goes on past the break | escape, and the string goes on |
| `\z`, in a string | skips the blanks after it, line breaks included | escape over the blanks, and the string goes on |
| `true`, `false` | the only values besides strings | constant, where a value can stand |
| numbers, `null` | refused as values | plain |
| `{ } [ ]`, a `,` between them, and the `:` that opens an object's value | the structure | punctuation |
| `{ } [ ] , :` anywhere else | refused | plain |

A key is found by its place, as VS Code's JSON grammar finds one: each `{`
and `[` opens a state that its bracket closes, and in an object a string
before the `:` is a key, whatever lies between them, a comment or a line
break included, while the `:` opens the value, which runs to the next `,` or
to the `}`. A string in a value's place stays a string, a `:` after it or
not, and so does a string outside any object. These states add no scope
name, so a token's scopes are as few at any depth.

A string that reaches its line's end without its closing quote ends there, so
one unclosed quote never colours the lines below it. The reader refuses that
string too; only the two escapes above carry a string to the next line, for
both of them.

## The playground's settings grammar

`LuwuPlayground.tmLanguage.json` (`source.luwu-playground`) colours
`.luwu-playground.json`, which the playground reads as strict JSON
(RFC 8259, the texts `JSON.parse` accepts). It is written here too, under the
same license, and travels in the same asset as a second root: a page starts
from either grammar, and neither includes the other. Its keys, values and
states are found as above.

| Text | The reader | The grammar |
| --- | --- | --- |
| `//`, `/* */` | refused | plain |
| `"..."` | a string | string; where an object expects a key, a type name |
| `\"`, `\`, `\/`, `\b`, `\f`, `\n`, `\r`, `\t`, `\u` and four hex digits | the only escapes | escape, except in a key; any other `\` stays string |
| `'...'` | refused | plain |
| a number: `-`, digits without a leading zero, a fraction, an exponent | a value | number, where a value can stand, unless a letter, digit, `.`, `+`, `-` or `_` touches it |
| `true`, `false`, `null` | values | constant, where a value can stand |
| a comma before `]` or `}` on its line | refused | plain |
| `{ } [ ]`, a `,` between them, and the `:` that opens an object's value | the structure | punctuation |
| `{ } [ ] , :` anywhere else | refused | plain |

A string ends at its line's end, as the reader refuses a line break inside
one. The grammar reads one line at a time, so a comma whose closing bracket is
on a later line stays punctuation.
