# ModuleText1

Private Linux x64 experiment based on #182 at
1f65bc8a9f724750ae24b8e9b6f6bfde0c8aed30. Run with Node, cc and GNU
binutils from the repository root.

    node --test compiler/experimental/form-text.test.js
    node --test --test-name-pattern='complete statistics source and canonical' compiler/experimental/form-native.test.js
    node --test compiler/experimental/form-*.test.js collections.test.js iterators.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js modules.test.js compiler/module-profile.test.js
    node compiler/experimental/linux-x64.test.js

## Complete statistics program

The native test compiles the exact examples/statistics/digits.runelle
entry with the two original library units from form-module-cases.js.
All three sources are digest checked after line ending normalization.
The entry digest is
038b5b97cf6e3fc495fddd664e049931744cda60b2a374eaa5d8449f54e53062.
The native entry retains the input and strings header, both repeats,
the filter/map/fold reduction, format, report and summary. Only the
interpreter oracle introduces a padding expression for reduced budgets.
Full-budget interpreter runs use the original source directly.

| Synthetic input | Exact output | Visits including bytes |
| --- | --- | ---: |
| Empty | `bytes=0 digits=0 digitSum=0` | 83 |
| 35-byte ramp | `bytes=35 digits=23 digitSum=93` | 1,244 |
| 256-byte ramp | `bytes=256 digits=160 digitSum=720` | 8,537 |
| 256 ASCII nines | `bytes=256 digits=256 digitSum=2304` | 9,210 |
| 256 bytes of 255 | `bytes=256 digits=0 digitSum=0` | 7,413 |

The ramp repeats codes 48 through 63. At length 35 the earlier scalar
projection still takes 1,203 visits. The full source spends 1,214 visits
before charging all 30 encoded bytes. Any budget from 1,214 through
1,243 returns Limit with 1,214 spent and zero payload. The fuel ceiling
is still 10,000. The prior by-value snapshot, 256-byte limit, static
module bindings, call order and collection copy budget are unchanged.

## Why this subset fits

The typed wire requires one template and a String root. String values
only appear as entire routine returns. Calls that return them must target
earlier routines, so one execution can reach the template at most once.
Each hole is a direct checked Int parameter. There are at most three.
The verifier checks canonical lowercase hex segments, UTF-8 round trips,
arity, types and the source binding. The compiler rejects any template
whose literal byte count plus 11 bytes per hole exceeds 64. The actual
statistics template uses 24 literal bytes and three holes, at most 57
bytes for any signed arguments. General Boolean holes, text parameters,
text fields, conditional strings and larger templates are out of scope.

The interpreter visits the template and each reference in order before
checking its remaining text allowance and then charging the whole UTF-8
size. The single bounded result cannot exhaust the 4,096-byte allowance.
Controls check interpreter success at 4,096 and StringLimit above it.
The private profile refuses those oversized templates without truncation.
The model formats signed BigInt values after evaluating the arguments.
It charges the actual encoded size atomically. Ordinary faults in earlier
arguments still win, even when a later argument is the only hole used.

## Private return and bounds

Text1 consists of 80 bytes. The first little-endian 64-bit word is a
length 0–64 or one of the six existing fault words 0x80000000 through
0x80000005. The second is unsigned spent visits. The final 64 bytes
hold well-formed UTF-8 with zero padding. All fault payloads are zero.
An empty success has length zero. An embedded zero and a leading BOM
remain data. The independent decoder checks the width, tag, spent bound,
padding and fatal UTF-8 decoding on an owned copy.

The emitter saves up to three visited parameters in XMM5–XMM7. Only
parameter loads intervene. Five zeroed 16-byte stack blocks provide one
digit scratch area and four output blocks. Unsigned division by ten
extracts at most ten digits into the scratch area, including one digit for
zero. Modular 32-bit negation yields magnitude 2147483648 for INT_MIN.
The optional sign and reversed digits consume at most eleven bytes per
hole. The monotonically advancing cursor stays within the proven template
bound. The last possible store is at stack offset 79. No terminator is
written. Source and IR stack audits include all five blocks. The complete
statistics root peaks at 656 bytes below its frame pointer.

After a successful byte charge, XMM0 carries length and XMM1–XMM4 carry
the entire payload through return-only calls. The private entry returns
length or fault in RAX and spent in RDX. It clears all payload registers
on fault, including failures before formatting begins. Generated code
receives no output address. The single-threaded fixture probe captures
the four lanes in a fixed hidden test symbol that the host poisons before
each call. Only the test host serializes records. It also verifies the
existing input copy and preserved registers.

Independent source-tree assembly, complete ELF and linked symbol byte
checks and rejection of mutations precede execution. Every native record
is compared byte-for-byte with the model encoding and independently
decoded. Controls include signed limits, repeated and reordered holes,
a 64-byte output, escaped and multibyte text, malformed wire and transport,
empty results, arithmetic and read faults, and tight fuel. These checks
cover the fixed synthetic corpus. They make no performance or general
string support claim. Public syntax, ABI, defaults and production paths
are unchanged.

## Linux x64 results

All 135 tests passed with zero skips. Eleven complete statistics inputs
and ten controls gave 810 interpreter comparisons and 3,055 new native
matches. All 81,477 prior records matched again, including the 5,205
input-profile records, for 84,532 total. The earlier 1,025 input
comparisons and the separate 35 direct scalar executions also passed.
