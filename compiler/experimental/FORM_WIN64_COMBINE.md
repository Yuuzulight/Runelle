# Combining a runtime statistics block on Windows x64

The [count](form-win64-count.runelle) and [sum](form-win64-sum.runelle)
examples keep the original statistics definitions. Each calls combine
with a literal Stats seed and the result of reading, filtering and
mapping one runtime block. Both fields are evaluated for either projection.

From a trusted checkout with Node 22 or later and a fresh input filename, run

    node -e "require('fs').writeFileSync('combine.bin',Buffer.from([0,47,48,57,58,255,51]),{flag:'wx'})"
    node cli.js check-modules compiler/experimental/form-win64-count.runelle stdlib/ascii.runelle stdlib/bounds.runelle
    node cli.js run-modules compiler/experimental/form-win64-count.runelle --input combine.bin stdlib/ascii.runelle stdlib/bounds.runelle
    node cli.js check-modules compiler/experimental/form-win64-sum.runelle stdlib/ascii.runelle stdlib/bounds.runelle
    node cli.js run-modules compiler/experimental/form-win64-sum.runelle --input combine.bin stdlib/ascii.runelle stdlib/bounds.runelle
    node --test --test-reporter=tap compiler/experimental/form-win64.test.js

The CLI interpreter returns 3 and 12 for digits 0, 9 and 3. The last
command requires [MSVC and the SDK](FORM_WIN64.md) for native probes.
Run the Linux x64 reference with GNU tools using

    node --test --test-reporter=tap --test-name-pattern="Windows checked combine" compiler/experimental/form-native.test.js

## Two private calls

compileCombine binds the verified ModuleInput1 source, layout, both
Stats fields, seed literals, original combine constructor, fold and
plus callback, and the selected field. It returns two COFF objects.
The fixed probe is responsible for the call sequence. Each leaf retains
the 256-byte limit, a single read-only executable section, no calls
and no relocations. The symbols are formleaf and formfold.

The first leaf uses the [digit map ABI](FORM_WIN64_DIGITS.md). The
projection, call and three seed visits replace one size visit, so four
visits are added to the prefix. An input longer than 16 reaches Capacity
at visit 235. Invalid frames and source faults return immediately.

On success, the caller verifies the length against the Values slot.
It passes the unchanged fuel in ECX, a read-only reference to the owned
Values in RDX and visits spent in R8D. The second leaf checks length
at most 16 and prior visits between 14 and 510 inclusive and within
budget. This private interface relies on the verified producer. No
external input selects an object, entry point or address.

The constructor and count expression cost six visits. Only a successful
signed addition proceeds to the four fold and seed visits. Each plus
call costs three more visits before its signed addition. No projection
is returned until all additions succeed. For one digit 9, a maximal
initial count faults at visit 51 even for the sum projection. With
initial count zero and maximal initial sum, count faults at visit 58.
One less visit in either case gives Limit. Sixteen digits cost 568
visits. Each successful record contains the packed scalar and both
unchanged map and filter slots. The same slots remain observable by
the probe on a fold fault.

## Scope and provenance

The [#205 job](https://github.com/Yuuzulight/Runelle/actions/runs/52537031197/job/162544824763)
tested `6520993fb52bb273724f3153ede9bb4a01ed6f93`, tree
`78715a6bd4bbf4b341347fd2e7be8dd290209f0c`. The base here is its
documentation-only successor `82fb9bbc37430077043510fce310c8bae5134ee7`,
tree `e21086c7415566abe201675e081c1b51a98a644a`. The prior 151
object fixtures retain their ordered hashes.

The Linux native comparison matched 19,448 records across 34 cases.
The Windows experiment still excludes runtime carry between blocks,
general callbacks, the full statistics program and text formatting.
It changes neither default compilation nor installation.

The [Windows x64 job](https://github.com/Yuuzulight/Runelle/actions/runs/52538190695/job/162548806081)
tested `50061de7c5f1ed384e5faeccddf6b14fc160b80a`, tree
`df757e0ce71d3898ee7c90f04f2a8bfa340ffdaf`. All 33 tests passed
with zero skips. Independent ML64 witnesses and COFF checks covered
both objects. Both linked code ranges were checked for exact bytes
and disjoint placement before fixed probe execution. Budgets 0 through
569, 9999 and 10000 with clean and dirty upper RCX bits gave 38,896
records and 4,576 malformed-frame refusals. The Windows CLI checked
both examples and returned 3 and 12.
