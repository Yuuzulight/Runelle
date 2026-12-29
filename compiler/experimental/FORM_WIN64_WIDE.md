# Passing full collection slots to a Windows x64 map

The statistics program reads blocks of 16 bytes. Its [map](../../examples/statistics/digits.runelle)
passes the filtered Samples to value and produces Values for combine.
This experiment isolates that step with a full post-filter block of
ASCII digits. The interpreter returns 3 for the last digit of
3141592653589793. The native probe returns 3 after 116 visits.

Run in the root of a trusted checkout with Node 22 or later.

    node cli.js inspect compiler/experimental/form-win64-wide.runelle
    node cli.js invoke compiler/experimental/form-win64-wide.runelle
    node --test --test-reporter=tap compiler/experimental/form-win64.test.js

The first two commands use the interpreter. The native test needs x64
Windows with the [MSVC tools and SDK](FORM_WIN64.md). To run the Linux
x64 native reference with the GNU toolchain, use

    node --test --test-reporter=tap --test-name-pattern="Windows full slot" compiler/experimental/form-native.test.js

## What crosses the call boundary

The opt-in compileWideMap verifies the same closed Sixteen1 shape as
[the compact experiment](FORM_WIN64_MAP.md) with up to 16 pushes.
It produces separate argument bytes and a leaf object. The caller
materializes the verified literal receiver. For a given operation,
all lengths from zero to sixteen and all codes share the same machine
code. An object alone does not identify its source. The test checks
the argument against independent fixture data before use.

The trusted caller aligns RSP to 16 and reserves 256 bytes. Offsets
are relative to the caller's RSP immediately before the call.

| Offset | Bytes | Purpose |
|---|---:|---|
| 0 | 32 | Win64 home space |
| 32 | 32 | Guard |
| 64 | 80 | Caller copy of Samples, passed indirectly in RDX |
| 144 | 16 | Guard |
| 160 | 80 | Separate Values destination in R8 |
| 240 | 16 | Guard |

Both slots contain a 32-bit count, sixteen signed 32-bit lanes and
12 zero padding bytes. The caller verifies the original copy and guards
after every call. The leaf never adjusts RSP, calls out or retains an
address. The caller supplies valid, disjoint storage for the whole call.
This is a private test ABI with no entry point for user pointers.

The leaf clears all output words and rejects an unsigned count above
16 before reading lanes. The reserved refusal RAX is 0x00000000ffffffff
with zero spent. Valid results always cost at least three visits.
ECX supplies fuel. For length n, the total literal prefix costs 3+3n
and the maximum copy charge including the map is 152. Each callback
costs four more visits. Only successful checked subtraction publishes
a lane and increments length. Size reads that count. A final literal
index consumes one visit before its unsigned bounds check. The probe
checks the partial destination even on failure, including zero padding.
RAX carries the original packed result, spent and fault fields.

## Scope and provenance

The #200 [tested commit](https://github.com/Yuuzulight/Runelle/actions/runs/52534010616/job/162534468175)
was `ff2c7e77bb567d5cdf060f84a92c330927265b3c`, tree
`704d8fd431973fb6bddd16597293507c732ca393`. Its documentation-only
head `4ea30fe5b0a855831611b4a4cf3857911a830b5e`, tree
`26d4ce46ad4dbfaf8196a464aab38fa2d2ac485e`, is the base here.
All 74 prior objects retain their ordered hashes.

The Linux native reference matched 3,930 records for 30 sources.
The Windows path still requires a closed literal producer. General
callbacks, filter, Bytes input, repeat, combine and full statistics
execution remain outside this Windows experiment.

The [Windows x64 job](https://github.com/Yuuzulight/Runelle/actions/runs/52534917316/job/162537596888)
passed 23 tests with zero skips at `1429fd779555bee3355e7fe9001a7a3a67daec85`,
tree `25f500ae9fb26e256494ea8c794914f73b785fbf`. Independent ML64
assembly matched each fixed COFF text and the linked PE code before
execution. Budgets 0 through 117, 128, 9999 and 10000 with clean and
dirty upper RCX bits gave 7,260 full-slot records plus 484 refusals
for lengths 17 and 0xffffffff. The prior compact, transfer and projection
probes repeated 1,612, 1,176 and 840 records respectively.
