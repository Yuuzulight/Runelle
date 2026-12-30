# Win64 Float32 leaf and Linux ABI probe

This experiment cross-links a Windows x64 PE32+ DLL and exercises its
exact 226-byte exported function in a Linux x64 process. Windows loading,
exception handling and calls from a Windows process remain untested.
There is no Windows runtime or Wine on the qualifying host.

## Reproduce from the repository root

Use a trusted checkout on the pinned Debian binutils 2.44 Linux x64 image,
Node 24 (tested with 24.22.3), executable temporary storage and /proc/self/fd.

```sh
node tools/float32-win64 emit tools/float32-source/projection.runelle > unit.dll
sha256sum unit.dll
node tools/float32-win64 probe tools/float32-source/projection.runelle 3fc00000 40000000 bf000000
node --test tools/float32-win64/win64.test.js tools/float32-source/source.test.js tests/m8-types.test.js
```

Expect 3072 bytes, SHA-256
`04a31433d7092dececde3eb6dea8843dd2f437d151cb23ad06ab37c86f88b453`
and result `40200000` (2.5). Use binary-safe redirection. The CLI accepts
only source files and raw eight-digit hex words. It never loads a supplied
DLL. Other hosts or tools get UnsupportedTarget or UnsupportedToolchain
and the relevant tests skip. There is no interpreter fallback.

Use a regular UTF-8 file up to 8192 bytes matching the
[experimental module profile](../float32-source/README.md). Only
`outer(inner(x,y),z)` on three Float32 parameters in declaration order
is supported. Both operations independently select add or mul. Other
resolved shapes give UnsupportedWin64Shape. Wrong argument count gives
Arity and malformed words give InvalidBits. Faults exit 1 with stderr
and no result. The ordinary checker still gives `Type projection line 2`.

```sh
node cli.js check-modules tools/float32-source/import.runelle tools/float32-source/projection.runelle
```

## One fixed Windows x64 signature

`int64_t evaluate(uint32_t x, uint32_t y, uint32_t z)` takes binary32
bits in ECX, EDX and R8D. RAX holds zero-extended result bits or a
negative status. The leaf uses only volatile registers and offsets
8 through 15 from entry RSP within the caller's 32-byte shadow space.
It makes no calls and leaves RSP unchanged. No pointers cross the ABI.

| Status | Meaning |
| --- | --- |
| -1 | Input NaN, FloatNaN |
| -2 | Input infinity, FloatInfinity |
| -3 | Inner overflow, FloatInfinity at inner operator line |
| -4 | Outer overflow, FloatInfinity at outer operator line |

Integer guards check every input in order before arithmetic. Both signs
of zero become positive zero on input and after each operation. MXCSR
0x1f80 selects nearest-even with masked exceptions and gradual underflow.
Two explicit scalar SSE instructions have a finite check between them.
No fusion or reassociation. Finite add and multiply can overflow only to
infinity. The leaf restores the original MXCSR on either arithmetic exit.

## What the probe verifies

1. Verify absolute system tool paths by SHA-256 and pin both assembly
   templates before assembly. Only the two checked mnemonics vary.
   Assemble in a private directory, check the relocatable ELF and convert
   only its relocation-free text to AMD64 COFF. Verify COFF before linking.
2. Link with GNU ld's i386pep target, zero timestamp, no entry point,
   no imported functions and exactly one export at RVA 0x1000. Check
   the complete DLL against a per-shape digest and inspect export fields.
3. Copy the verified function from DLL file offset 0x400 into the
   Linux caller. Compare all 226 bytes across both objects, the DLL,
   caller object and static ELF. Verify opcodes at leaf offsets 0x75
   and 0x9b before normalizing only those bytes for non-PE-image hashes.
   Compare the full caller and leaf disassembly with reviewed.txt.
   Verify the unlinked executable again before running by descriptor.
4. The caller reads three little-endian words followed by EOF. It aligns
   the stack for the call, supplies shadow space and sets MXCSR to 0xffa1
   (truncate, flush to zero, sticky flags). It checks stack and MXCSR
   restoration, validates RAX and writes four bytes only on success.
   Linux exit 1 means framing or I/O failure, 2 through 5 encode -1
   through -4 respectively.

Tests compare 14 directed and 256 seeded triples per shape against both
the interpreter and the independent BigInt oracle. Mutation tests flip one
bit per byte across the five baseline files without executing mutations.
The pins assume a trusted OS, libraries, Node and private workspace.
Changing toolchains requires an independent review and new pins.

For a future Windows check, verify the DLL digest on a trusted x64 host,
load the absolute path with LoadLibraryW and resolve evaluate with
GetProcAddress using the exact signature above. Repeat the probe vectors
and MXCSR checks under the Windows loader before claiming Windows execution.
