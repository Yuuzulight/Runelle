# Complete statistics text on Windows x64

The [original program](../../examples/statistics/digits.runelle) uses the
unchanged ascii and bounds modules. The private compileStatistics entry
accepts its checked ModuleText1 graph and TextSlots1 layout, plus a
restricted family of three-argument formatting controls. The public CLI
continues to use the interpreter. No external object loader or general
Windows String backend is enabled.

From a trusted checkout with Node 22 and a fresh input filename, run

    node -e "require('fs').writeFileSync('digits.bin',Buffer.from(Array.from({length:35},(_,i)=>48+i%16)),{flag:'wx'})"
    node cli.js check-modules examples/statistics/digits.runelle stdlib/ascii.runelle stdlib/bounds.runelle
    node cli.js run-modules examples/statistics/digits.runelle --input digits.bin stdlib/ascii.runelle stdlib/bounds.runelle

Expect OK and `bytes=35 digits=23 digitSum=93` (30 output bytes, 1,244
visits). On Windows x64 with the [MSVC tools and SDK](FORM_WIN64.md),
run the fixed native fixtures using

    node --test --test-reporter=tap compiler/experimental/form-win64.test.js

On Linux x64 with GNU tools, run the shared native reference cases using

    node --test --test-reporter=tap --test-name-pattern="Windows bounded statistics text" compiler/experimental/form-native.test.js

## Checked private calling convention

The [scan](FORM_WIN64_SCAN.md) retains its frame validation, block order,
immutable checkpoints and upper bounds. Entering report adds one visit
before the scan. A refused frame never reaches formatting. A completed
scan supplies the committed pair at index floor(length / 16). A failed
scan passes the first fault without reading an incomplete pair.

The fixed caller passes the low 32 bits of fuel in ECX, a pointer to
three signed i32 arguments and packed spend/status in RDX, an independent
80-byte destination in R8 and a verified read-only template in R9.
All buffers remain live through the call. The caller reserves 32 bytes
of home space and checks stack position, guards, nonvolatile registers,
input bytes, snapshots and argument preservation. The leaf uses ten
scratch bytes at entry RSP+24 through +33 for reversed decimal digits.
Negating INT_MIN in 32 bits and dividing as unsigned handles magnitude
2147483648. Zero still emits one digit.

Valid literal UTF-8 cannot contain FC through FF. FC, FD and FE select
the three arguments and FF terminates the 65-byte template. The verifier
reserves eleven bytes per substitution and limits total output to 64.
The leaf checks capacity before each byte write. Only the compiler's
validated template and fixed caller are supported.

The complete program charges ten remaining expression visits before
rendering. Byte fuel is atomic. A short budget clears the payload and
reports Limit with the spend before the byte charge. Success with 256
nines uses 9,210 visits and yields `bytes=256 digits=256 digitSum=2304`.
The result follows Linux Text1 exactly, with a little-endian u64 length
or fault code, u64 spend and 64 zero-padded payload bytes. RAX echoes
the first word. Controls cover signed extremes, zero, 64 bytes, repeated
holes, NUL, BOM, multibyte UTF-8 and both orders of Division and Overflow.

## Evidence

The [previous scan qualification](https://github.com/Yuuzulight/Runelle/actions/runs/52540661116/job/162557313496)
passed on af84460ec536256d1ff554ab31d259d91d29ea72, superseding the
pending status in the scan notes. The ordered legacy scan object digest
remains pinned. The same new pair serves all fifteen runtime inputs.

| Component | SHA-256 |
| --- | --- |
| Scan COFF | a26973a348fd3c5234ea5a7536c6239964ddabde9c82fee1ccbfd93134296202 |
| Formatter COFF | ef5d2f491878086a07ab050490c44345bdfd29dd64c61846362952ed61a86335 |
| Template | c2261e75a7a21b17954b363141bc9e5225a6c35b09d83c86fa2d50457ada29d0 |

The Linux shared corpus passed 4,562 native records. The interpreter CLI
matched all fifteen full-program inputs and refused 257 bytes with InputLimit.

The [Windows x64 job](https://github.com/Yuuzulight/Runelle/actions/runs/52542508023/job/162563659136)
passed 42 tests with zero skips on b966cad1c9accbaf0d20a7fb0dd21a91fa2b8c62,
tree f472d2472020dec064ba998e2b222e3c861e5b2e. Both COFF code streams matched
independent ML64 witnesses and their disjoint linked PE ranges before each
fixed native probe. The 23 text fixtures produced 4,016 checked records
plus 710 refusals across five malformed frames. The earlier suites retained
92,758 records and 12,800 refusals. The later documentation commit alone
was excluded from CI.
