# Darwin arm64 stage zero

Static implementation against f8228236. No execution evidence yet.
From the integrated repository root on Apple silicon with native arm64 Node,
Xcode command line tools and the Darwin runtime worker's package.sh, run
serially under the owner guards in a fresh output directory or use fresh names.

    node bootstrap/darwin/arm64/emit.js bootstrap/fixtures/overlap/native/typed.runelle > typed.s
    sh bootstrap/darwin/package.sh arm64 typed.s typed
    lipo -archs typed
    ./typed
    echo $?
    node bootstrap/darwin/arm64/verify.js

Stop on translation or packaging failure. Expect arm64 alone, empty stdout,
then status 42. Record pins, host and tool versions, transcript and retained
artifacts. The verifier additionally requires byte.runelle to emit exactly
hex 2a and exit zero, replays params.json (POSIX low eight exit bits), and
checks compile rejection (2, empty assembly), bounds (2), overflow (3)
including prior output, and call exhaustion (5). No Rosetta results count.

## Contract and limits

Trusted JS seed following bootstrap/seed.js and fixtures/PARAMS.md. Accepts
system, lowercase names, signed decimal Int32, zero to four Int parameters,
previously declared or recursive arts, mandatory else, while, and one entry
(main or final return). Use whitespace between words. Only the seed builtins
are available. Comparisons yield Int 0 or 1. Arithmetic traps on signed
overflow. Logical right shifts use the low five count bits. The parser uses
a 65536 byte source cap and a separate 128 nesting bound, without claiming
identical rejection boundaries or diagnostics to compiler.runelle. No forms,
bind, program or optional limit. Trusted input only, no sandbox or loop fuel.

Apple assembly exports _blobcode. Runtime supplies x28 pointing to five
C ABI function pointers at byte offsets 0/8/16/24/32 for read/write/get/put/
abort. Arguments use w0 then w1, result w0. Abort must never return.
Runtime preserves x27 and x28. Entry saves and restores x27, using w27 for
512 calls excluding entry. Frames save x29 and LR. SP stays 16-byte aligned.
Private art arguments are pushed left to right in 16-byte slots, last at
FP+16, caller cleaned. No x18 use. Label references are local.

## Toward self-hosting

First qualify the seed on compiler.runelle and compare its emitted x64 bytes
as data against pinned Windows references. That compiler still targets x64.
Port its instruction emission, fixups, frames and service calls to raw A64,
then package those bytes with the native runtime. Require native stage two
and three byte equality plus positive and negative fixture replay before
claiming a self-host. Inspect linked instructions and runtime preservation
on hardware as part of qualification.
