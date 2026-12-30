#!/bin/bash
# Invoke from a clean repository root on an approved hosted Apple Silicon job.
set -euo pipefail
fail() { echo "$*" >&2; exit 1; }
[[ $# == 1 && $1 =~ ^[0-9a-f]{40}$ ]] || fail "Supply the reviewed full commit SHA"
[[ $(git rev-parse HEAD) == "$1" ]] || fail "Unexpected revision"
[[ -z $(git status --porcelain --untracked-files=all) ]] || fail "Dirty checkout"
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   $(uname -s) == Darwin && $(uname -m) == arm64 ]] || fail "Requires hosted Darwin arm64"
[[ $(/usr/sbin/sysctl -in hw.optional.arm64) == 1 ]] || fail "Missing arm64 hardware"
translated=$(/usr/sbin/sysctl -in sysctl.proc_translated)
[[ -z $translated || $translated == 0 ]] || fail "Translated process"
[[ $(node -p 'process.platform + "/" + process.arch') == darwin/arm64 ]] || fail "Wrong Node architecture"
git log -1 --format='%H %T'
sw_vers
node --version
/usr/bin/xcrun --sdk macosx clang --version
log=$(mktemp)
trap 'rm -f "$log"' EXIT
node --test --test-reporter=tap experiments/darwin-leaf/leaf.test.js | tee "$log"
grep -Eq '^ok [0-9]+ - Hosted Apple Silicon leaf disassembly, linked bytes and 484 native outcomes$' "$log"
grep -qx '# pass 2' "$log"
grep -qx '# skipped 0' "$log"
node --test --test-concurrency=1 --test-reporter=tap typed-ir-abi-diff.test.js prelink-validate.test.js selfhost-repro-arm64.test.js | tee "$log"
grep -qx '# skipped 0' "$log"
echo "Completed hosted Darwin arm64 qualification for $1"
