# luwu-highlight

The syntax colors VS Code gives [Luwu](https://github.com/luwu-community/luwu)
and [Luau](https://luau.org), in the browser. Made for
[Luwu Playground](https://github.com/luwu-community/playground).

## About

VS Code colors code with TextMate grammars and the Oniguruma regular
expression engine. luwu-highlight runs the same grammars with JavaScript
regular expressions translated ahead of time, and its checks compare every
token and line state with VS Code's.

Features:
- Colors that match VS Code (checked against vscode-textmate 9.3.2 with Oniguruma.)
- Browser worker that redoes only what an edit changed. The editor
  paints the edited lines in the same frame as the keystroke.
- A CodeMirror 6 extension.
- Colors for a site's code blocks at build time, through the static command
  in [packages/loader](packages/loader/README.md#the-static-command).
- Grammars for `.luaurc` files and JSON.

## Packages

| Package | What it is |
| --- | --- |
| [`@luwu/highlight-provider`](packages/provider) | Runs a grammar's regular expressions as JavaScript RegExps |
| [`@luwu/highlight-textmate`](packages/textmate) | A fork of vscode-textmate 9.3.2 that tokenizes incrementally |
| [`@luwu/highlight-engine`](packages/engine) | The document engine and its worker |
| [`@luwu/highlight-codemirror`](packages/codemirror) | The CodeMirror 6 extension |
| [`@luwu/highlight-loader`](packages/loader) | Loading on a page, static blocks and the static command |

## Building

Needs [Bun](https://bun.sh) 1.4.0 and Node 24.

```sh
git clone https://github.com/luwu-community/luwu-highlight
cd luwu-highlight
bun install
bun run build:demo
bun run serve:demo
```

Then open http://127.0.0.1:4321. The demo is a test site, not a product.

To add or update a grammar, see
[docs/adding-a-grammar.md](docs/adding-a-grammar.md).

## Checks

```sh
bun tools/check.ts
```

[AGENTS.md](AGENTS.md) lists the narrower commands.

## Limits

- Only the Luwu, Luau, `.luaurc`, playground settings and VS Code JSON
  grammars have been tested.
- Packages are not yet published to npm. Sorry!

## Credits

Built on [vscode-textmate](https://github.com/microsoft/vscode-textmate) and
the Luwu and Luau grammars from
[luwu-lsp](https://github.com/luwu-community/luwu-lsp). Everything else is
listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)

## AI Policy

This project follows Luwu's [AI policy](https://luwu.org/development/ai-policy).
