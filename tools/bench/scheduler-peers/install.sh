#!/bin/bash
set -eu
out=${1:?fresh absolute scratch directory}
pin=85e76c7c8e90ff084c2fcd30844c3a408af514c8
git diff --exit-code "$pin" -- . ':(exclude)tools/bench/scheduler-peers' ':(exclude).github/workflows/local-scheduler-peers.yml'
node tools/ci/package-stage6-release.js --target linux-x64 --out "$out/source" --git-sha "$pin"
python3 -I "$out/source/tools/stage6/install-native.py" "$out/sdk" --with-async-v1
(cd "$out/sdk"; sha256sum --quiet -c SHA256SUMS)
python3 -B tests/async-v1/installed.py "$out/sdk"
