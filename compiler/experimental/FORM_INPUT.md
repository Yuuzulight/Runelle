# ModuleInput1

Private Linux x64 experiment on #181 at 25e0d6f696d336e5a7468df670600f2d440629fe.
Run from the repository root with Node, GNU binutils and cc.

    node --test compiler/experimental/form-input.test.js
    node --test --test-name-pattern='owned Bytes input' compiler/experimental/form-native.test.js
    node --test compiler/experimental/form-*.test.js collections.test.js iterators.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js modules.test.js compiler/module-profile.test.js
    node compiler/experimental/linux-x64.test.js

## Source boundary

The pinned examples/statistics/digits.runelle and the ascii and bounds
library sources are checked by digest in form-module-cases.js. The test
keeps the declared input and all definitions from the import through
scan, including the original byte(input(),b.pos) in readNext. It removes
the strings declaration and replaces the formatting tail with two
scalar projections, each called with length(input()). For example,

    fn summary(n:Int)->Int{return scan(n,div(n,16)).sum}
    return summary(length(input()))

The unchanged interpreter also executes the full original source on all
eleven synthetic scan buffers and its formatted result is checked against
independently counted ASCII digits. Only scalar projections and controls
are compiled. Strings and the complete statistics program remain outside
the native profile.

The entry unit alone declares input Bytes. The scalar library audit
operates on a separate import header. Original source and unit identities
remain bound to the verified wire. Input can only be the immediate child
of length or byte. No Bytes field, argument to a user function, selectable
Bytes expression or aggregate root is admitted. The profile retains
ModuleRepeatState1 shape, capacity, call and callback restrictions.
No source discovery, host I/O, public compiler change or PCM dependency
is involved.

## Ownership and checks

Missing input fails before any visits. The private encoder uses intrinsic
Uint8Array storage and length checks, rejects shared or detached storage
and copies at most 256 bytes. A 264-byte frame contains little-endian
u32 version 1, u32 logical length, then 256 payload bytes. The unused
suffix is zero. The decoder takes a fresh bounded copy before checking
the header and every padding byte. The model closes over only a frozen
logical slice. Tests compare independent encodings for all 257 lengths,
mutate the source and frame, exercise invalid storage and frame sizes,
and reject malformed IR, offsets and mismatched sources.

The test host copies fixed synthetic data into a checked C struct.
Version, length and padding rejection controls run before dispatch.
The SysV MEMORY argument goes by value to the probe, alongside fuel in
EDI. The probe copies 33 eight-byte words to its own outgoing argument,
adds an eight-byte sentinel for alignment, and checks the sentinel and
all 33 words on return as well as the existing ABI checks. Neither a
pointer nor a buffer length supplied by application code is used to
address arbitrary memory.

The generated wrapper fixes R12 after 24 bytes of saves and alignment.
The return address occupies another eight bytes. The frame thus starts
at R12+32, its length at +36 and the payload at +40. The source audit
reconstructs these offsets. The only snapshot value needed in XMM0 is
its length. Byte evaluation saves this value across the complete index
expression. A 32-bit unsigned comparison rejects negative indices and
indices at or beyond length before the zero-extending load. Therefore
the only payload offsets reached are +40 through +295 inclusive.
The new stack argument is above the return address. The scan peaks at
640 bytes below its root frame, plus the existing 40-byte entry cost.

Each input, length and byte node charges its own visit. The index may
fault before bounds checking. At iteration 17 with 16 input bytes, EOF
wins over a full collection. With 17 bytes the push faults instead.
Both take 228 visits. The shared 10,000 visits and 4,096 copy slots
are unchanged. Source-tree GNU assembly, full ELF and linked symbol
comparison, mutation tests and the ABI probe gate fixed fixture runs.

## Observations

| Synthetic bytes | Digits | Sum | Visits per projection |
| --- | ---: | ---: | ---: |
| Empty | 0 | 0 | 45 |
| 35-byte repeating ramp from 48 to 63 | 23 | 93 | 1,203 |
| 256-byte ramp | 160 | 720 | 8,493 |
| 256 ASCII nines | 256 | 2,304 | 9,165 |
| 256 bytes of 255 | 0 | 0 | 7,373 |

The earlier ramp witness at 1,165 visits synthesizes each code with
add(48,i) and supplies the size directly. Here each byte expression
adds one visit and the summary call with length(input()) adds three.
EOF faults, signed extremes, nested index reads, skipped reads, storage
isolation, arithmetic faults and tight fuel are checked separately.

## Linux x64 qualification

All 130 tests passed without skips. The new suite recorded 1,025
interpreter comparisons and 5,205 native matches across 39 source/input
pairs. The prior 76,272 native records, including 3,804 aggregate repeat
records, all matched for 81,477 total. The 371 earlier repeat interpreter
comparisons and the separate 35 direct scalar executions passed again.
