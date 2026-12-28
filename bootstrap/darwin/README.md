# Native Darwin packaging

Static implementation based on f8228236. Use the private compiler copy here for the recorded hash. See ../../tools/macos/OFFLINE.md. Requires macOS 11 or later, a selected
Xcode or Command Line Tools installation with xcrun, Apple clang, integrated
assembler, Mach-O linker, macOS SDK and libSystem, plus codesign, lipo, sh,
sysctl, mktemp and a local filesystem supporting hard links. Use native Node
22 for seeding and verification. Use trusted inputs and fresh output names in
private directories. Run serially under external resource and timeout guards.
No sandbox, cross-host verification, notarization or distribution is implied.

From the repository root on Intel, with a fresh working directory for outputs
and shell error checking enabled, build the native compiler as follows.

    set -e
    d=$(mktemp -d)
    node bootstrap/seed.js bootstrap/darwin/compiler-f8228236.runelle "$d/seed.bin"
    sh bootstrap/darwin/package.sh x86_64 "$d/seed.bin" "$d/stage1"
    "$d/stage1" < bootstrap/darwin/compiler-f8228236.runelle > "$d/stage2.bin"
    sh bootstrap/darwin/package.sh x86_64 "$d/stage2.bin" "$d/stage2"
    "$d/stage2" < bootstrap/darwin/compiler-f8228236.runelle > "$d/stage3.bin"
    cmp "$d/stage2.bin" "$d/stage3.bin"

Package trusted position-independent Intel raw output with entry at byte zero.
The assembler includes it unchanged in executable text. For Apple silicon use
`sh bootstrap/darwin/package.sh arm64 input.s output` with Apple assembly
exporting _blobcode. Neither path uses the Windows COFF packer. The linker
builds one architecture and the script signs ad hoc and verifies before linking
the finished file into place. Discard partial compiler stdout on failure.

## ABI

Intel uses the Windows bootstrap private blob convention. R15 points at
the table. Inputs are ECX then EDX and the result is EAX. Preserve RBP,
R15 and balanced RSP. Wrappers realign before C calls and restore the incoming
stack. Darwin C preserves R13 and R14 across services. Apple silicon uses
x28 for the table and Apple C calls with w0, w1 and result w0. Keep SP aligned
to 16 bytes, save LR around calls, preserve x29 and avoid x18. Services
preserve x27 and x28. Return the process status in EAX or w0.

| Byte offset | Service | Result |
| --- | --- | --- |
| 0 | read stdin | unsigned byte or -1 at EOF |
| 8 | write byte to stdout | 0 |
| 16 | get index | signed Int32 |
| 24 | put index, value | 0 |
| 32 | abort status | exits, mapping zero to 1 |

Each process gets 1048576 zeroed cells. Invalid indices or bytes exit 2.
Interrupted transfers retry. Other I/O errors including broken output pipes
exit 3. POSIX exposes only the low eight status bits.

## Native qualification pending

Record the commit, sw_vers, uname -m, node -v, xcrun clang --version and
xcrun --sdk macosx --show-sdk-version. Run from the repository root.

* Intel Mac only — `node bootstrap/darwin/verify.js x86_64`
* Apple silicon only, with the arm64 seed integrated — run
  `node bootstrap/darwin/verify.js arm64` then
  `node bootstrap/darwin/arm64/verify.js`. Exclude Rosetta.

Require zero verifier exits. Retain the printed directories and transcripts.
Inspect stage1 with `otool -hv`, `otool -tvV` and `codesign --verify --strict`
using the retained path. Confirm the native CPU, entry call, table setup,
service calls and stack restoration. Both lanes compare repeated seed output,
the raw compiler hash in nominal-replay.txt, exact constant program bytes,
and repeated fixture translations, binary I/O, status and bounds. Intel
compares stages two and three. On ARM the native seed-built compiler emits
Intel bytes as data twice. Only ARM assembly runs there. This does not
establish ARM self-hosting or byte-identical signed Mach-O rebuilds.
