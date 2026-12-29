# Native EBIR1 scan for one active slot

The new private Linux x64 backend specializes the verified EBIR1 effect
chain to EB01 count exactly one. It supports absent or present input of
0–128 UTF-16 units, all 25 prefix caps, and the unchanged 0–256 scan
budget. It is independent of chart names and payloads. The four-slot,
256-unit aggregate contract stays intact. Zero or multiple active slots
are refused by this specialization. Use the existing interpreter for
those shapes. No automatic dispatch, public interface, language change,
benchmark or production integration is included.

## Lowering and semantics

single.compile accepts canonical EBIR1 wire only. It verifies every
definition and token before selecting the first returned Item and
resolving its Entry. With count one, the three later projections are
pure and their inactive scans have no reads or output. The result is
exactly the first scan's Item or its terminal fault. The prefix cap
is bound into the text and checked against ECX. All 105 legal schedules
generate identical objects at cap two. All 51 invalid programs reject.

The private convention is unchanged from RESULT.md. RDI addresses
528 bytes of validated owned input, RSI a disjoint 128-byte output,
EDX the budget and ECX the cap. EAX zero means ER01, including failures
of the scan budget. EAX one means refusal with a cleared output.
The test host uses only fixed synthetic data linked in a read-only
section. The host copies each input, validates the complete frame and
returns harness status two for malformed transport without invoking the
leaf. No address, executable code, external frame or callback is accepted
by that harness. Only the harness emits records for comparison.

* Length 65535 is absent. Empty is valid. Non-multiples of four reject
  without a semantic read. Lengths over 128 are outside the profile.
* R8D holds the logical length and R9D the number of units consumed.
  Each group starts at a multiple of four. With at least one group
  left, four units remain. The ordinary read loops until the fourth
  unit or a terminal decision. A second load site is reachable only
  after a pad in the penultimate position. Both compare spent against
  budget before reading exactly one 16-bit unit. The first unavailable
  position equals spent, with slot zero. No lookahead is charged or read.
* Unsigned full-width comparisons distinguish A–Z, a–z, digits, plus
  and slash. High code units, including surrogates, cannot alias ASCII.
  R10D accumulates at most four sextets or 24 bits. A complete group
  emits shifts 16, 8 and 0. A final single pad requires two zero low
  bits and emits shifts 10 and 2. A penultimate pad must consume a
  final pad before checking four zero low bits and emitting shift 4.
  Other padding positions immediately reject. No decoded suffix needs
  storing. The cap never stops validation of the remaining input.
* Each successful read index is below 128, so its last byte is at most
  271. R11D counts up to 96 decoded bytes without overflow. A store
  requires the old count below cap, so dynamic writes target bytes
  20–43 only. Output is zeroed in eight unaligned 16-byte stores before
  any refusal. Invalid and ScanLimit clear bytes 16–47 to erase every
  provisional prefix byte before writing the terminal record. No
  provisional result escapes. Only volatile registers are used.

## Evidence

Use the four commands in RESULT.md. The test glob includes single.test.js.
For the isolated native check from the repository root use

    node --test compiler/experimental/encoded-batch/single.test.js

All 19 targeted tests passed on Linux x64. Each cap's 620-byte direct
function was independently assembled from single.s using GNU as. The
gate requires no reference relocations, exact full ELF validation,
instruction checks against the disassembly, and exact linked symbol
bytes before running the binary. The instruction checks enumerate
memory operands, guard sequences and branch destinations. They also
enumerate span and prefix bounds for the documented loop invariants.
They supplement the reasoning above and do not constitute formal
machine-code verification. Altered listings, objects and linked symbols
must fail. Each invocation checks unchanged input and 17-byte output
guards on both sides, starting with poisoned output storage.

| New single-entry harness cases | Count |
|---|---:|
| Valid | 4,792 |
| Invalid | 6,843 |
| Absent | 226 |
| ScanLimit | 2,418 |
| Refused by the leaf | 175 |
| Malformed, rejected before calling | 150 |

All 14,279 ER01 results matched the IR writer byte for byte and passed
independent decoding with model replay. The 175 refusals and 150
transport rejections had no result bytes set. Cases include the
5,684 slot occurrences from the pinned Mana corpus, tested separately
at cap 24 and budget 256. The shared generator supplies the same data
to compare.cjs for the original 1,471-batch comparison. Native execution
does not yet cover a shared budget or rollback across multiple slots.
Further controls cover all lengths 0–128, a bad character at each
position with adjacent budgets, all budgets on five full-size inputs,
padding bits, invalid UTF-16, cap mismatches and oversized arguments.

The original 1,400 quartet probe calls, 5,120 result mutations,
16,896 input mutations, 12,336 budget and 2,425 prefix comparisons
passed. The preserved source controls and chart entry also passed,
including 502 output comparisons and 496 prefix records. The chart
entry only exercises its existing backend. No new application or
performance conclusion follows from these tests. Other platforms
were not run.
