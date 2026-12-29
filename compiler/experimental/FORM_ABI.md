# Slots1 private Forms1 call experiment

Based on #158 b7e0d87219caf6891a9e92f24bef5267b8bbd996.
Run from the trusted checkout root on Linux x64 with Node, GNU as,
binutils and a C compiler.

    node --test compiler/experimental/form-*.test.js data.test.js system.test.js compiler/scalar.test.js
    node compiler/experimental/linux-x64.test.js

Only the fixed fixtures in form-native.test.js are linked and executed.
The opt-in encoder produces a relocatable object. The existing default
compiler still rejects each native fixture with UnsupportedData. No new
source syntax, public ABI, host operations or production dispatch.

## Layout and calling convention

The native subset bounds every flat declaration to one through **four**
Int or Bool fields. The Forms1 model still accepts up to sixteen. The
existing wire verifier checks all definitions, even unused ones, and
prepare binds the wire to freshly lowered source. Slots1 derives a
canonical plan from this wire and checks it against independent AST
member indices, exact nominal names, parameter order and result types.
This also catches layout substitutions that preserve width.

Every scalar or form occupies 16 bytes. Int is signed two's complement
little endian and Bool is a 32-bit zero or one. Lane i starts at byte
4i. Scalars use lane zero. All unused lanes are zero. Type identity
is static in the closed program. Raw bits cannot distinguish equal
layouts. The test decoder needs the expected and actual static types
and never supplies dynamic inputs to generated code. The layout model
writes DataView fields, independently reads bytes with shifts and returns
frozen copies. Tests cover overlapping views, invalid padding and Bool,
wrong widths, shared storage, result bounds and forged plans.

* The trusted harness supplies only a uint32 budget in EDI from 0 through
  10,000. No pointers cross this boundary. The SysV return is a signed
  64-bit word in RAX and an unsigned visit count in RDX. Int and Bool
  results are sign extended. Words 2147483648 through 2147483650 indicate
  Overflow, Division and Limit in that order.
* Inside the object, private functions return by value in XMM0. Each
  argument is evaluated left to right and saved in its own aligned
  16-byte caller slot. After the call and saved RBP, parameter i of n
  is read at RBP + 16(n-i). Loads cover only those caller slots.
  The caller drops all argument slots after success. No borrowed
  references escape. A constructor initializes an aligned scratch slot
  to zero, evaluates fields in order, and writes only offsets 0, 4, 8
  or 12 before loading the completed value. A projection selects the
  statically verified lane and clears the high lanes of the scalar.
* The SysV wrapper saves RBP and R12 and aligns RSP before the root call.
  Each call and saved frame pointer consume 16 bytes together. Each
  temporary consumes 16 bytes. At most 16 arguments and one frame per
  expression level, 64 verified levels and the entry wrapper fit within
  18 KiB. Private calls use no red zone. Text is capped at 65,536 bytes.
* R10D counts successful visits. A pre-visit check branches to Limit
  before any effect if exhausted. Strict operands include unused fields
  and arguments. Only one conditional arm runs. Signed division guards
  both zero and MIN/-1 before IDIV. Faults restore the entry stack via
  R12, discarding partially built values and pending arguments.

## Independent evidence

The direct encoder uses Forms1 and the verified plan. An independent
parser-tree walk tracks balanced stack temporaries, computes parameter
and field offsets separately and emits GNU assembly. The harness checks
the reference for relocations, compares every byte of the direct ELF
including headers, section tables, symbols, strings, padding and code,
then checks the linked execute symbol size, section bounds and bytes.
Mutation controls exercise both gates before invoking the trusted host.
An assembly probe checks callee-saved registers, stack restoration and
a guard on every call, including fault unwinds. The system linker,
assembler, host and probe remain trusted. Foreign hosts check deterministic
object structure only and report zero executions.

Ten tests passed. The prior 201 interpreter comparisons, 10,000-visit
exhaustion, 40 malformed wires and two source mismatches remain intact.
The separate direct scalar suite matched 35 native cases.

The new Linux run compared 26 fixed programs at budgets 0 through 128,
9,999 and 10,000. All 3,406 records matched Forms1 including visits,
with 2,030 successes, 380 Limit, 371 Division and 625 Overflow. Each
full outcome also matched the ordinary interpreter. For the 25 short
programs the interpreter consumed a known prefix to check immediately
before and at the stopping visit. The remaining call tree exhausts
10,000 visits. Coverage includes the hash-pinned #150 Incantation
(returning 250 in nine visits), concrete Catalyst controls, all four
lanes, a 16-argument call, same-layout distinct forms and competing faults.

No generic or trait lowering, larger or nested forms, public aggregate
results, external form inputs, loops or performance claims. A wider
layout needs a separately verified multi-register or owned return slot
protocol, including fault cleanup and alias isolation.
