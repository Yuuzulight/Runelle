#!/bin/bash
set -euo pipefail
out=${1:?fresh absolute scratch directory with installed SDK}
here=$(cd "$(dirname "$0")" && pwd)
export GOENV=off GOWORK=off GO111MODULE=off GOPROXY=off GOSUMDB=off GOTOOLCHAIN=local CGO_ENABLED=0
export CARGO_NET_OFFLINE=true CARGO_TARGET_DIR="$out/target"
go version | grep '^go version go1\.'
go build -trimpath -o "$out/goroutine" "$here/client.go"
cargo build --frozen --release --manifest-path "$here/Cargo.toml"
cp "$out/target/release/loopback-tokio" "$out/tokio"
{
  go version
  go version -m "$out/goroutine" | sed '1s|^.*/goroutine:|goroutine:|'
  cargo -V
  rustc -Vv
  cargo tree --frozen --manifest-path "$here/Cargo.toml" | sed '1s/ (.*//'
  cc --version | head -1
  node -v
  "$out/sdk/bin/runelle2" --version
} | tee "$out/versions.txt"
python3 -B "$here/peers.py" "$out"
