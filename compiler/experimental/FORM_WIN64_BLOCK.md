# Reading one statistics block on Windows x64

[The sample](form-win64-block.runelle) keeps the original statistics
declarations and readNext function. Its scalar entry returns the size
of the Samples created by repeating readNext once per input byte.
The input comes from a runtime frame. Zero through 16 bytes fit in one
block. Longer valid inputs reach Capacity on the seventeenth push.
The original program divides its input into multiple blocks, so this
single-block limit describes the example only.

Run from a trusted checkout with Node 22 or later.

    node cli.js check-modules compiler/experimental/form-win64-block.runelle stdlib/ascii.runelle stdlib/bounds.runelle
    node -e "require('fs').writeFileSync('block-input.bin',Buffer.from([0,255,48,57]),{flag:'wx'})"
    node cli.js run-modules compiler/experimental/form-win64-block.runelle --input block-input.bin stdlib/ascii.runelle stdlib/bounds.runelle
    node --test --test-reporter=tap compiler/experimental/form-win64.test.js

The CLI uses the interpreter and returns OK and 4. The Windows native
test requires the [MSVC toolchain](FORM_WIN64.md). It uses only the
fixed fixture corpus. Run the Linux x64 reference with GNU tools using

    node --test --test-reporter=tap --test-name-pattern="Windows readNext block" compiler/experimental/form-native.test.js

## Checked boundary

The opt-in compileByteBlock verifies ModuleInput1, the source-bound
layout and the complete reachable expression. The seed is an Int
literal position and an empty collection. The repeat count is either
length(input()) or an integer literal from 0 to 17. The callback must
increment the old position by one and push Sample(byte(input(),oldPos)).
Only the collection escapes the loop, so the private probe can inspect
the last committed prefix on a fault while the language returns a fault.

The trusted caller aligns RSP to 16, reserves 448 bytes and supplies
fuel in ECX. RDX addresses its input copy at offset 64. R8 addresses a
separate 80-byte Samples slot at offset 352. Bytes 0 through 31 are
home space. Guards occupy bytes 32 through 63, 328 through 351 and
432 through 447. The caller checks all guards, the entire unchanged
input copy, stack restoration and preserved integer and vector registers.
The leaf neither retains references nor calls another routine.

The caller enforces the 264-byte frame width. Before charging fuel the
leaf clears all output bytes and checks version 1, length at most 256
and zero padding. An invalid frame returns the reserved 0xffffffff
with zero spent. The dynamic prefix takes eight visits, or seven for
a fixed count. Each iteration charges five visits before the signed
position increment and eight more before the unsigned bounds check.
Only an in-range read can reach the capacity check. Each successful
push publishes the zero-extended byte before its length. At most 136
element copies are charged by the source. The private RAX layout adds
fault tag 5 for Capacity alongside Overflow, Limit and Bounds.

## Evidence and limits

The [#202 job](https://github.com/Yuuzulight/Runelle/actions/runs/52534917316/job/162537596888)
tested `1429fd779555bee3355e7fe9001a7a3a67daec85`, tree
`25f500ae9fb26e256494ea8c794914f73b785fbf`. This draft starts at
its documentation-only head `273eb2abe0ac09eed9cfd2d649f40962d217ceb1`,
tree `ef1f6461b659fba2e152350462d97c90ce923fc9`. Ordered hashes
preserve all 104 prior objects.

Linux native execution matched 4,893 records across 21 combinations
of source and input. Tests include embedded zeros, high bytes, the
last 16 bytes of a 256-byte frame, invalid positions and a seventeenth
attempt that faults with Bounds or Capacity depending on input length.
The Windows path still lacks filter, composition with the map and
combine steps, general repeat, multi-block processing and text output.

The [Windows x64 job](https://github.com/Yuuzulight/Runelle/actions/runs/52535991951/job/162541316744)
tested `65160c1fd7123da1607b63fb85ee29d2e8e43b63`, tree
`d67d46aaf48e19fe5ed524d9ece20324e7dce965`. All 29 tests passed
with zero skips. The CLI read 0, 1 and 16 bytes. Independent ML64
assembly, object and linked PE checks preceded execution. Budgets
0 through 230, 9999 and 10000 with clean and dirty upper RCX bits
gave 9,786 native records and 2,330 malformed-frame refusals. The
earlier probes repeated 10,888 records and 484 length refusals.
