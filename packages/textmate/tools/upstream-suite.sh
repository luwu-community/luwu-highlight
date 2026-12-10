#!/usr/bin/env bash
# Runs vscode-textmate's own v9.3.2 test suite (tsc + mocha) on the vendored source with BA's strip reverted
# (the suite needs parseRawGrammar, injections, tokenTypes and bracket selectors, which BA removes on purpose).
# Usage: tools/upstream-suite.sh <clone of the v9.3.2 tag with node_modules> <scratch dir>
set -euo pipefail
CLONE=$1; S=$2
PKG=$(cd "$(dirname "$0")/.." && pwd)
if [ -d "$S/node_modules" ]; then cmd //c rmdir "$(cygpath -w "$S/node_modules")"; fi
# The lean tree sits beside the suite folder: inside it, tsc would widen its root and move out/tests.
LEAN="$S.lean"
rm -rf "$S"; mkdir -p "$S"
node "$PKG/tools/lean-tree.mjs" "$CLONE" "$LEAN"
cp "$CLONE/package.json" "$CLONE/tsconfig.json" "$S/"
cp -r "$CLONE/test-cases" "$S/test-cases"
cp -r "$PKG/vendor/vscode-textmate/src" "$S/src"
cp -r "$CLONE/src/tests" "$S/src/tests"
mkdir -p "$S/src/local"
cp "$PKG/src/features.ts" "$PKG/src/roles.ts" "$S/src/local/"
printf "export { HL_SCOPE_PUSH_CACHE, HL_FRAME_SCANNER_CACHE, HL_MATCH_RULE_NO_FRAME } from './local/features';\nexport { roleOfScope } from './local/roles';\n" > "$S/src/localDeps.ts"
node "$PKG/tools/patch-ba.mjs" "$S/src" --revert "$LEAN"
cmd //c mklink //J "$(cygpath -w "$S/node_modules")" "$(cygpath -w "$CLONE/node_modules")" > /dev/null
cd "$S"
set +e
node node_modules/typescript/bin/tsc > "$S/tsc.log" 2>&1; echo "tsc exit=$?" | tee -a "$S/status.txt"
node node_modules/mocha/bin/mocha.js --ui=tdd ./out/tests/all.test.js > "$S/mocha.log" 2>&1; echo "mocha exit=$?" | tee -a "$S/status.txt"
set -e
tail -n 6 "$S/mocha.log"
cmd //c rmdir "$(cygpath -w "$S/node_modules")"
grep -q "tsc exit=0" "$S/status.txt" && grep -q "mocha exit=0" "$S/status.txt"
