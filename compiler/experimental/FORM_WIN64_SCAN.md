# Carrying statistics across blocks on Windows x64

The [count](form-win64-scan-count.runelle) and [sum](form-win64-scan-sum.runelle)
examples are the existing Linux scalar projections. They keep the original
statistics functions through scan and return one field of Stats. Text
formatting and general repeat programs remain outside this Windows scope.

From a trusted checkout with Node 22 or later and a fresh filename, run

    node -e "require('fs').writeFileSync('scan.bin',Buffer.alloc(17,57),{flag:'wx'})"
    node cli.js check-modules compiler/experimental/form-win64-scan-count.runelle stdlib/ascii.runelle stdlib/bounds.runelle
    node cli.js run-modules compiler/experimental/form-win64-scan-count.runelle --input scan.bin stdlib/ascii.runelle stdlib/bounds.runelle
    node cli.js check-modules compiler/experimental/form-win64-scan-sum.runelle stdlib/ascii.runelle stdlib/bounds.runelle
    node cli.js run-modules compiler/experimental/form-win64-scan-sum.runelle --input scan.bin stdlib/ascii.runelle stdlib/bounds.runelle
    node --test --test-reporter=tap compiler/experimental/form-win64.test.js

The interpreter returns 17 and 153. The final test command uses native
probes on x64 Windows with the [MSVC tools and SDK](FORM_WIN64.md).
Run the Linux x64 native reference with GNU tools using

    node --test --test-reporter=tap --test-name-pattern="Windows multi-block scan" compiler/experimental/form-native.test.js

## Why this specialization is bounded

compileScan checks the verified ModuleInput1 graph, layouts, both library
bodies, step size, zero seed, callbacks and final projection. It accepts
no caller-selected callback or arbitrary starting state. The verified
graph makes all arithmetic and reads total on a valid frame.

* The 264-byte owned frame must have version 1, length 0 through 256
  and zero padding. The leaf refuses bad frames before writing a pair.
* Each complete block consumes 16 bytes starting at 16 times its index.
  The last collect consumes the remainder, even zero. Input offsets
  stay below the declared length. Full blocks never exceed 16, and
  there are at most 17 published pairs including the tail.
* The private filter buffer holds at most 16 codes. After filtering,
  only codes 48 through 57 remain. Mapping in place is safe because
  the filtered array cannot escape. The subsequent fold visits each
  digit in order. The count is at most 256 and sum at most 2304. Copy
  charges are at most 16 times 168, below the 4096 limit.
* The prefix costs 21 visits. A full block costs 26 fixed visits, and
  the tail costs 24 fixed visits. Each byte adds 13 readNext visits and
  12 filter visits, plus two when the code is at least 48. Each digit
  adds four map and three fold visits. At most 9165 visits are needed.
  Fuel is the only possible source fault here. The leaf computes a
  block's cost from its bounded filter pass and checks fuel before
  mapping, folding or committing the state. Insufficient fuel returns
  Limit with the budget consumed and leaves earlier pairs intact.
  The independent reference counts expression visits by source phase.

## Private ABI

The trusted caller reserves 512 bytes aligned to 16. It passes fuel in
ECX, its frame copy at offset 64 in RDX and a separate 136-byte history
at offset 352 in R8. Guards surround the copies. The caller initializes
17 eight-byte slots to all ones, outside the result range. Each completed
collect publishes count then sum in one immutable pair. The probe
checks every slot, including the uncommitted suffix and the duplicate
tail for an exact multiple of 16.

The leaf uses only the 32-byte Win64 home area for fuel, tail flag,
working Stats and 16 private byte lanes. No pointers escape, and no
calls or stack adjustments are needed. RAX carries the selected field,
spent and fault tag. Frame refusal uses the previous sentinel. These
objects and the fixed test caller are private to the checkout.

## Evidence

The [#206 job](https://github.com/Yuuzulight/Runelle/actions/runs/52538190695/job/162548806081)
tested `50061de7c5f1ed384e5faeccddf6b14fc160b80a`, tree
`df757e0ce71d3898ee7c90f04f2a8bfa340ffdaf`. Its documentation-only
head `b22f69aa8b12b696ee8276f6a7bf9067f47b52f1`, tree
`5909cda0837ec719fe87029e3c8710d465b57fed`, is the base here.
The previous object hashes remain pinned, including both members of
each of the 34 single-block combine pairs.

The Linux x64 reference matched 7,520 records across 34 cases. An
additional local Linux check assembled the two trusted witnesses with
GNU tools, compared their bytes to the COFF text and used a Microsoft
ABI caller to check every budget from 0 through 10000 across 39 cases.
The 390,039 local comparisons include five malformed frames.

### Pending Windows verification

The [first Windows job](https://github.com/Yuuzulight/Runelle/actions/runs/52539652094/job/162553854703)
at `2e7ff9c9f974af6a658fd841ce4788b6235a05b7`, tree
`22684f16494834f1be9cb3cfeea08588ceadfaa7`, passed the interpreter
checks for both fields at lengths 0, 16, 17, 255 and 256. It failed
in the native caller at case 227, the first 256-byte all-nines input.
That case passed the independent ML64, COFF and linked PE checks
before execution. The hosted log did not include a child exit code.

A local GNU assembly translation of the trusted caller reproduced
the guard failure at case 227 after 4,468 successful scan records.
The original caller compared a canary at offset 24. This lies inside
the 32-byte home area used by the scan and overlaps lanes 9 through
16. The corrected caller checks every scratch byte beyond the maximum
digit count in any input block and all guards outside home space.
Earlier probes keep their original offset 24 check. The compiler
objects are unchanged.

The local translated caller then passed 6,668 valid records and 310
malformed-frame refusals. That local experiment used Linux output
and exit routines. The corrected Windows caller still needs a hosted
run. This draft is not Windows-qualified.
