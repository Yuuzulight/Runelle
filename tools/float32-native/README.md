# Linux x64 checked Float32 lowering proof

This opt-in backend consumes the single-function library profile from
`tools/float32-source`. It accepts exactly three Float32 parameters and a
body of the form `outer(inner(p0,p1),p2)` in declaration order. Each operator
is independently `add` or `mul`. Both classic and themed modules are accepted.
Names never enter assembly. More general expressions remain interpreter-only.

## Reproduce

Run from the repository root on the qualified Linux x64 image. Use Node 24,
a trusted checkout, readable /proc/self/fd and executable temporary storage.

```sh
node tools/float32-native run tools/float32-source/projection.runelle 3fc00000 40000000 bf000000
node --test tools/float32-native/native.test.js tools/float32-source/source.test.js
```

Expect `40200000` (2.5). The CLI resolves the source, selects the two
instructions, builds and verifies a temporary executable, and prints its
result. It never substitutes an interpreted answer. Use eight hexadecimal
digits per argument. A failure exits 1 with a diagnostic on stderr and
no result. Invalid words give `InvalidBits`, wrong argument count gives
`Arity` and a valid interpreter expression outside this subset gives
`UnsupportedNativeShape`. The source must be a regular UTF-8 file of at most
8192 bytes. The ordinary CLI still refuses the same declaration.

```sh
node cli.js check-modules tools/float32-source/import.runelle tools/float32-source/projection.runelle
```

Expect exit 1 and `Type projection line 2`.

## Arithmetic and process ABI

The wire format uses exact bits, independent of host float calling
conventions. The isolated Linux process reads exactly three little-endian
binary32 words then EOF on stdin. It writes one little-endian binary32 word
on stdout only after both steps succeed. Exit status 0 means success, 1
means framing or I/O error, 2 means input NaN, 3 means input infinity,
4 means nonfinite inner result and 5 means nonfinite outer result. The CLI
maps statuses 4 and 5 to FloatInfinity with the corresponding source line.
Finite operands cannot produce NaN under these two operations.

The process checks every input in order by its integer bits before doing
arithmetic. All zeros become positive zero, including after each operation.
It saves MXCSR and explicitly loads 0x1f80 (nearest, ties to even, masked
exceptions, clear flags, gradual underflow, DAZ and FTZ off). Two separate
scalar SSE instructions round to binary32 with a finite check between
them. No FMA, reassociation or x87 extended intermediates. It restores
MXCSR before output or arithmetic failure. The reviewed listing records
the exact instructions. The wire format is portable. This image is only
for Linux x86-64.

## Verification boundary

Only the installed Debian GNU binutils 2.44 binaries matching the SHA-256
pins in verify.js are accepted. Other systems refuse with UnsupportedTarget
or UnsupportedToolchain. Native test groups are explicitly skipped there.
Keep the checked-in text bytes intact. No downloads, user-supplied assembly,
objects, flags or executable paths are accepted.

1. Check the fixed assembly template digest and two operation choices.
   Assemble from stdin in a new private directory with an empty environment
   except for LC_ALL=C. The tool paths are absolute.
2. Before linking, check the expected SSE opcodes independently at offsets
   0xb6 and 0xde in .text. Normalize only those two verified bytes to the
   reviewed mul/add baseline, then check the complete relocatable file
   against its pinned digest. The reviewed object has no relocations.
3. Link statically without a build ID and with a non-executable stack.
   Check both opcodes and the complete normalized ELF against a separate
   reviewed digest. Compare all 330 text bytes with the verified object.
   The reviewed image has entry 0x401000, read-only headers, one RX code
   mapping, RW stack and no loader or dynamic dependencies.
4. Independently disassemble the entire text with objdump. Check every
   instruction, operand and branch destination against reviewed.txt with
   only the two selected mnemonics substituted. Open the image read-only,
   unlink it, recompare its bytes and execute via the inherited descriptor.
   The descriptor is closed and the temporary directory removed on return.

The pins cover specific files and assume a trusted OS, loader, system
libraries, Node installation and private workspace. They are intentionally
strict. A new toolchain requires a fresh object, ELF and disassembly review.

Tests use 14 directed triples and 256 seeded triples for each of four
operator pairs. The original interpreter and native process are separately
compared with the exact BigInt oracle from the source profile. Additional
cases cover intermediate overflow followed by cancellation, first-fault
locations, signed zero, subnormal ties, non-fusion, malformed frames and
mutated object/image bytes. Mutated files are never executed.
