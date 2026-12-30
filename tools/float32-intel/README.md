# Intel macOS Float32 tree qualification

The [compatibility manifest](compatibility.json) records the common input
and result hashes, exact backend revisions, limits, fault encodings and
hosted evidence. It covers the bounded [ordered source trees](../float32-trees/README.md)
and distinguishes the earlier fixed-shape and Windows DLL experiments.

Run from this directory in a trusted checkout. The Linux checks require
Node, the pinned Debian binutils 2.44 tools, /proc/self/fd and executable
temporary storage. The hosted command requires an actual Intel Mac with
Node, Xcode and the macOS SDK. There are no file or tool path arguments.

```sh
# Linux x64
node proof.js --offline
node compatibility.js

# Intel macOS only
node proof.js --intel
```

The first command compares all 138 generated Intel text sections with a
separate GNU assembly traversal and validates each complete Mach-O object.
It also verifies the frozen Windows digest and flips one bit at every
position in the first object to check refusal. No mutation is executed.

The second command regenerates the same corpus, checks interpreter and
Wasm outcomes against the exact reference and runs all 5195 rows through
verified Linux executables. It recomputes the entire common section of the
manifest, including the COFF, Mach-O and indexed-return pins. Hosted image
digests are measurements from the linked job logs. They are not recreated
by the Linux command. To check them, take the final PE hash per numbered
Windows log row or the middle hash per numbered Intel log row and apply
the ordered digest rule in the manifest.

## ABI and verification

The Intel object writer and layout checks come from the typed-slots
experiment at `4e16b16fe17c3c83e4660552003ec29c306c5b0f`. The private
entry takes a uint32 row index in EDI, copies it to ECX and reuses the
complete position-independent [direct x64 tree body](../float32-win-direct/README.md).
This preserves internal branch and data offsets. Only the code section
is reused. There are no COFF text relocations, imports or DLL calls.
The result is an int64 in RAX. The entry never accepts an input pointer.
The embedded synthetic rows and code occupy less than 8194 bytes per
tree. Inputs and temporaries stay in the fixed 224-byte stack frame.
The generator checks declaration-order finite inputs and rounds each
separate SSE operation to binary32 before the next source operation.
No ordinary compiler or public ABI change is involved.

The Intel command checks the CPU vendor and refuses translation. It
requires the ordered object, caller, canary and oracle digest before
linking. Each object defines only _runelle_slots in a single aligned
__TEXT,__text section. The trusted Apple toolchain links each image twice
without a UUID. Both ad-hoc signatures must verify and the complete images
must match. The verifier locates the generated function and the register
probe by symbol, checks both byte sequences in RX text including the
resolved probe call, and rereads the image before running it. The probe
checks stack alignment, stack restoration and RBX, RBP, R12–R15. The C
caller checks MXCSR restoration from 0xffa1 on every return. Only the
temporary verified images run. The toolchain, fixed caller, OS and Node
are trusted. The proof covers no Apple Silicon or arbitrary runtime buffers.

## Hosted result

[One Intel macOS job](https://github.com/Yuuzulight/Runelle/actions/runs/52683793089/job/163043963810)
passed on revision `ed4780f86503f137768329938530864c45f3456c` with
Node 22.23.2 and Apple clang 17.0.0. The 138 signed images matched all
5195 valid rows and rejected 32341 invalid indices. All 37536 calls
passed the register and MXCSR checks. Ordered object and raw result
hashes from the log matched the independent Linux manifest replay.
