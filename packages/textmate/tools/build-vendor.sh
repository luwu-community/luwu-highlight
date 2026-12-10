#!/usr/bin/env bash
# Rebuilds vendor/vscode-textmate/src from a clone of vscode-textmate v9.3.2 and writes patches/. Steps, each separable:
#   lean: tools/lean-tree.mjs (src/ without tests, LF, patches/00-lean.diff)
#   interpreter: tools/edits/*.mjs (core edits, inline caches, hash-consed states, packed sink, state-only, iteration hook)
#   ba1..ba4: tools/patch-ba.mjs (the strip and fail-closed edits)
#   included: tools/patch-included.mjs (the registry loads the grammars a grammar includes)
#   depth: tools/patch-depth.mjs (a nested line's memory grows linearly with its depth)
# Usage: tools/build-vendor.sh <clone> <scratch dir> [--check]   (--check only compares the rebuild with vendor/)
set -euo pipefail
CLONE=$1; S=$2; MODE=${3:-}
PKG=$(cd "$(dirname "$0")/.." && pwd)
rm -rf "$S"; mkdir -p "$S"
node "$PKG/tools/lean-tree.mjs" "$CLONE" "$S/lean"
cp -r "$S/lean" "$S/fork"
node "$PKG/tools/edits/rule.mjs" "$S/fork/rule.ts"
node "$PKG/tools/edits/grammar.mjs" "$S/fork/grammar/grammar.ts"
node "$PKG/tools/edits/tokenizeString.mjs" "$S/fork/grammar/tokenizeString.ts"
printf "// The only vendored import of the package's own src (the upstream-suite copy replaces this file).\nexport { HL_SCOPE_PUSH_CACHE, HL_FRAME_SCANNER_CACHE, HL_MATCH_RULE_NO_FRAME } from '../../../src/features';\nexport { classify } from '../../../src/roles';\n" > "$S/fork/localDeps.ts"
prev=fork
for e in ba1 ba2 ba3 ba4; do cp -r "$S/$prev" "$S/$e"; node "$PKG/tools/patch-ba.mjs" "$S/$e" "$e" > /dev/null; prev=$e; done
cp -r "$S/ba4" "$S/included"; node "$PKG/tools/patch-included.mjs" "$S/included" > /dev/null
cp -r "$S/included" "$S/depth"; node "$PKG/tools/patch-depth.mjs" "$S/depth" > /dev/null
if [ "$MODE" = "--check" ]; then diff -r "$S/depth" "$PKG/vendor/vscode-textmate/src" && echo "rebuild equals vendor/"; exit; fi
rm -rf "$PKG/vendor/vscode-textmate/src"; cp -r "$S/depth" "$PKG/vendor/vscode-textmate/src"
cd "$S"
git -c core.autocrlf=false diff --no-index --no-prefix -U3 lean fork > "$PKG/patches/10-interpreter.diff" || true
i=21; prev=fork
for e in ba1 ba2 ba3 ba4; do git -c core.autocrlf=false diff --no-index --no-prefix -U3 "$prev" "$e" > "$PKG/patches/$i-$e.diff" || true; prev=$e; i=$((i + 1)); done
git -c core.autocrlf=false diff --no-index --no-prefix -U3 ba4 included > "$PKG/patches/25-included.diff" || true
git -c core.autocrlf=false diff --no-index --no-prefix -U3 included depth > "$PKG/patches/26-depth.diff" || true
echo "vendor rebuilt"
