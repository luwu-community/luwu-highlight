#!/usr/bin/env bash
# The exactness check for packages/textmate, one command, on the target LUWU_HL_TARGET names (default: the
# provider's default target). Writes <scratch>/textmate/gates[-<target>]/<name>.json, .err and status.txt.
# Usage: bash tools/run-check.sh [gate names...]
# Gates: typecheck vendor-rebuild tokens-conformance tokens-full state-conformance state-full longline edits-js edits-onig edits240
#        sliced codec ff guards included mutation switches-off upstream-suite webkit-firstcall depth-memory depth-exact depth-chain depth-frozen
# vendor-rebuild and upstream-suite need LUWU_HL_VTM_CLONE: a clone of vscode-textmate v9.3.2 with its node_modules.
# Without it they are reported as skipped. Untimed; no lock needed.
set -u
PKG=$(cd "$(dirname "$0")/.." && pwd)
REPO=$(cd "$PKG/../.." && pwd)
SCRATCH=${LUWU_HL_SCRATCH:-${TMPDIR:-/tmp}/luwu-highlight}/textmate
OUT="$SCRATCH/gates${LUWU_HL_TARGET:+-$LUWU_HL_TARGET}"; rm -rf "$OUT"; mkdir -p "$OUT"
B=${BUN:-bun}
TSC="node $REPO/node_modules/typescript/bin/tsc"
VTM_CLONE=${LUWU_HL_VTM_CLONE:-}
all=(typecheck vendor-rebuild tokens-conformance tokens-full state-conformance state-full longline edits-js edits-onig edits240 sliced codec ff guards included mutation switches-off upstream-suite webkit-firstcall depth-memory depth-exact depth-chain depth-frozen)
[ $# -gt 0 ] && all=("$@")
cd "$PKG"
failed=0
for g in "${all[@]}"; do
	start=$(date +%T)
	note=""
	case "$g" in
		typecheck) $TSC -p tsconfig.json > "$OUT/$g.log" 2>&1 ;;
		vendor-rebuild|upstream-suite)
			if [ -z "$VTM_CLONE" ]; then note=" skipped (set LUWU_HL_VTM_CLONE)"; true
			elif [ "$g" = vendor-rebuild ]; then bash tools/build-vendor.sh "$VTM_CLONE" "$SCRATCH/rebuild" --check > "$OUT/$g.log" 2>&1
			else bash tools/upstream-suite.sh "$VTM_CLONE" "$SCRATCH/up" > "$OUT/$g.log" 2>&1; fi ;;
		switches-off)
			"$B" build tools/check.ts --target=bun --outfile "$SCRATCH/check-off.js" --define __LUWU_HL_TEXTMATE_SCOPE_PUSH_CACHE__=false --define __LUWU_HL_TEXTMATE_FRAME_SCANNER_CACHE__=false --define __LUWU_HL_TEXTMATE_MATCH_RULE_NO_FRAME__=false --define __LUWU_HL_TEXTMATE_INCREMENTAL__=false --define __LUWU_HL_TEXTMATE_FAST_FORWARD__=false > "$OUT/$g.err" 2>&1 &&
			LUWU_HL_REPO="$REPO" "$B" "$SCRATCH/check-off.js" state conformance > "$OUT/$g-state-conformance.json" 2>> "$OUT/$g.err" &&
			LUWU_HL_REPO="$REPO" "$B" "$SCRATCH/check-off.js" guards > "$OUT/$g-guards.json" 2>> "$OUT/$g.err" ;;
		webkit-firstcall) "$B" tools/webkit-firstcall.ts "$SCRATCH/wk" 1 > "$OUT/$g.json" 2> "$OUT/$g.err" ;;
		depth-memory|depth-exact|depth-chain|depth-frozen) "$B" "tools/depth/${g#depth-}.ts" > "$OUT/$g.json" 2> "$OUT/$g.err" ;;
		*) IFS=- read -r mode a1 <<< "$g"; "$B" tools/check.ts "$mode" ${a1:-} > "$OUT/$g.json" 2> "$OUT/$g.err" ;;
	esac
	code=$?
	[ $code -ne 0 ] && failed=1
	echo "$g exit=$code$note start=$start end=$(date +%T)" | tee -a "$OUT/status.txt"
done
exit $failed
