# Offline native Mac qualification

This is a source manifest and runbook. No Mac checkout or execution is assumed.
Use a fresh private directory containing only tools/macos/SHA256SUMS and
the files it lists, with paths relative to its root. Use Git blob bytes,
never a Windows working tree with converted line endings. The manifest excludes
itself. Obtain its trusted digest separately from the checkpoint handoff.
No Git metadata, npm, network, Rosetta or Windows binaries are needed.

* Base 9be233162ee836513d2cf0224cb5b8262bdda62c supplies interpreter dependencies,
  pure emitter, examples, libraries, seed and fixtures.
* CLI and tools from 131fbd03347f13a0edcec84c0aa6ba83ec661018.
* Darwin tree from f43ab6e468e850a69d1dcda822564bf53ff556e3 with the verifier
  and Intel instructions redirected to compiler-f8228236.runelle.
* That file is bootstrap/compiler.runelle from
  f8228236d9f5e7621f9eb0c54a6a0763d89c62ac, Git blob
  9bd771bb6a59c03bf53ceeb0288bbd27460117f2. The base compiler predates
  nominal return changes. Do not substitute it. The expected raw x64 SHA-256
  from that revision's bootstrap/nominal-replay.txt is
  718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895.

## Common preflight and CLI

Use a native shell under owner resource and timeout guards, one command at a
time. Stop on failure. Record transcript, source pin, versions and retained
artifact paths. Require preinstalled Node 22, selected Apple CLT or Xcode
with SDK and signing tools, and for scalar builds an installed native Rust
compiler with its standard library. Use a real rustc on PATH, avoiding
on-demand toolchain downloads. See README.md for reference versions.
If Rust is absent, record scalar checks as blocked and run the independent
Darwin checks with Node and Apple tools. If Apple tools are absent, stop
after interpreter smoke. Decline any installation prompt.

    set -e
    shasum -a 256 -c tools/macos/SHA256SUMS
    sw_vers
    uname -m
    node -p '[process.platform, process.arch, process.version]'
    test "$(sysctl -in sysctl.proc_translated)" != 1
    node tools/macos/smoke.js --interpreter-only
    xcode-select -p
    xcrun clang --version
    xcrun --sdk macosx --show-sdk-version
    export RUNELLE_RUSTC="$(command -v rustc)"
    "$RUNELLE_RUSTC" -vV

## Apple silicon only

    test "$(uname -m)" = arm64
    test "$(node -p process.arch)" = arm64
    "$RUNELLE_RUSTC" -vV | grep -Fx 'host: aarch64-apple-darwin'
    node tools/macos/smoke.js
    node bootstrap/darwin/verify.js arm64
    node bootstrap/darwin/arm64/verify.js

Expect arm64 scalar Mach-O, 14 runtime cases and the separate assembly suite
to pass. The native seed compiler emits x64 data twice. This cannot qualify
ARM self-hosting.

## Intel hardware only

    test "$(uname -m)" = x86_64
    test "$(node -p process.arch)" = x64
    "$RUNELLE_RUSTC" -vV | grep -Fx 'host: x86_64-apple-darwin'
    node tools/macos/smoke.js
    node bootstrap/darwin/verify.js x86_64

Expect x86_64 scalar Mach-O, 14 runtime cases and identical raw stages 2 and 3.
On either architecture require zero verifier exits and the pinned raw digest.
For the directory printed by the runtime verifier as Retaining, inspect
stage1 as described in bootstrap/darwin/README.md. Record only the native
lane actually run. Another physical Mac is required for the other lane.
