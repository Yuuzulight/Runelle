# ER01 result transport and single-quartet ABI probe

Private experiment on #152. EB01 input, EBIR1 verification, scalar fuel
and scan rules remain unchanged. The result codec covers all EBIR1
programs. The native probe covers one fixed input shape and a restricted
alphabet only. It is a convention test, not an EBIR1 compiler.

## Layout and compatibility

One fixed 528-byte EB01 snapshot and one distinct 128-byte ER01 result.
All multibyte fields are little endian. Offsets are byte offsets.

| Offset | Width | Meaning |
|---|---:|---|
| 0 | 4 | ASCII ER01, exact version |
| 4 | 1 | 1 Complete, 2 ScanLimit |
| 5 | 1 | Active result count 0–4 on success, zero on fault |
| 6 | 1 | Program prefix cap 0–24 |
| 7 | 1 | Zero |
| 8 | 2 | Initial budget 0–256 |
| 10 | 2 | Spent 0 through budget, equal to budget on fault |
| 12 | 2 | On fault, u8 slot and u8 offset of first unavailable read. Otherwise zeros. |
| 14 | 2 | Zero |
| 16 | 112 | Four 28-byte item records. Unused records and all fault records are zero. |

Each item starts with tag 1 Absent, 2 Invalid or 3 Valid. Absent and
Invalid require all 27 remaining bytes zero. Valid holds u8 decoded
length 0–96 at +1, u8 prefix length min(cap,length) at +2, zero at +3,
then that many bytes and zero padding through +27. An empty string is
Valid of length zero. The last possible item starts at 100. Its maximum
prefix occupies [104,128). ScanLimit never exposes partial summaries.

result.prepare(wire,frame,budget) verifies IR, then owns the original
input via two independent decoders, then checks budget. Invalid IR,
frame or budget throws before any result. write() takes no external
result object. Each invocation runs the verified interpreter and writes
a fresh zero-initialized buffer. read(bytes) checks actual non-shared
Uint8Array storage length, snapshots independently, parses manually,
checks every reserved byte and compares the frozen value with the
reference model for the original snapshot and budget. This last step
detects plausible but incorrect prefixes, item kinds, counts and fault
coordinates. It is a test oracle and costs a full model replay. No
standalone record proves input provenance. Equal outcomes for different
inputs with identical caps and budgets may have identical bytes.

## Private Linux x64 SysV contract

The fixed test host builds and validates its own synthetic EB01 records.
There is no caller-provided address, code, input file or callback. The
host supplies an exclusive output disjoint from the input. Both objects
remain live through return. Compile-time C assertions check exact object
sizes and both guard offsets. The leaf takes four internal arguments.

| Location | Contract |
|---|---|
| RDI | Read-only address of exactly 528 validated EB01 bytes |
| RSI | Exclusive writable address of exactly 128 ER01 bytes |
| EDX | Unsigned initial scan budget |
| ECX | Unsigned prefix cap |
| EAX | 0 means a canonical ER01 result including ScanLimit. 1 means unsupported probe input, with all output zero. |

The implementation is a no-call leaf. It uses only volatile scalar
registers and XMM0, never adjusts RSP, and performs no indirect branch
apart from return. It clears exactly eight consecutive 16-byte blocks
with unaligned stores before testing any condition. No result fields
are written until the terminal decision. Only the test host validates
inactive length fields and EB01 padding. The leaf additionally checks
version, one active entry, length four, cap and budget. It never accepts
raw unvalidated frames as a public API.

For that quartet, R9D ranges from 0 to 3 at the load, so the only payload
read is a two-byte unit at 16 + 2*i within [16,24). The budget check
precedes every load. A reached exclamation mark is Invalid. A reached
unit outside uppercase ASCII A–Z and that marker returns refusal.
Exhaustion first produces ScanLimit even if a later unit is unsupported.
Four uppercase sextets fit in 24 bits. Only the selected first 0–3
decoded bytes are stored. General padding, other alphabet characters,
absent slots, variable spans and multi-entry rollback remain future
native work. The test host checks the input for mutation and 17 guard
bytes on each output side on every invocation, with output prefilled
with 0xa5. It transports status and bytes to the test only.

## Evidence

Run from the checkout root with the external source from README.md.

    d=compiler/experimental/encoded-batch
    node --test modules.test.js compiler/experimental/bytes-frame-v1.test.js "$d/"*.test.js
    node "$d/normalization-controls.cjs" < /path/to/analysis-results.js
    node "$d/compare.cjs" < /path/to/analysis-results.js
    node compiler/experimental/chart-witness/run.js < /path/to/analysis-results.js

All 17 targeted tests passed on Linux x64. ER01 controls include exact
hex vectors, repeated calls, output isolation, the last byte of the last
prefix, full 256-unit spend and all 5,120 one-bit mutations of five
results rejected against their calls. The original 105 schedules, 51
malformed programs, 16,896 frame mutations, 12,336 budgets and 2,425
prefix comparisons passed. The valid schedules, budgets, prefixes and
the 1,471 batches (5,684 entries) now also round-trip through ER01.
The original 26 controls plus nine profile rejections and the #149
502 output and 496 prefix comparisons passed.

The direct encoder builds one fixed 246-byte function in a closed
726-byte object. The test checks static identity, assembles the separate
leaf.s reference with GNU as, requires no relocations, checks all ELF
bytes and compares the full linked symbol before execution. Altered
objects and linked text must fail. Other hosts exercise deterministic
object checks and explicit execution refusal. The Linux test ran eight
quartets, all 25 caps and seven budgets. Of 1,400 calls, 675 completed,
575 returned ScanLimit and 150 refused with zeroed output. All 1,250
records matched the writer byte for byte and passed independent reading.
No other host was run. No performance, full native batch, full pipeline
or production compatibility claim follows from this experiment.
