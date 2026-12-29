# Private Linux x64 Bytes extraction experiment

Run from a trusted checkout with Node 24, GCC and GNU binutils (tested with
GCC 14.2 and binutils 2.44).

    node --test compiler/experimental/bytes-native-v1.test.js

The closed execution set contains 14 extraction programs, the pinned #83
PCM16 consumer and 67 programs for the reusable expression subset below.
The original fixture compiler accepts only internal fixture names. It lowers the corresponding source, validates the complete
canonical Bytes IR and separately compares it with a hand-built expected
tree for that name. Specializations such as the true conditional, division
by literal zero, and the positive repeat with an identity step rely on this
exact match. No caller-provided source, IR, machine code, object or executable
path enters execution.

## Private call

The C host reads exactly one 264-byte frame from stdin and requires EOF.
It copies into exclusive stack storage and checks version, signed length
and every padding byte. Invalid frames exit 2 with no output. Canonical
missing input returns MissingInput with zero counters before evaluation.
Only a present frame reaches the hidden function. Its address in RDI remains
live and unchanged throughout. The leaf uses only volatile registers, with
no calls or stack adjustment. Extraction fixtures make no stores. PCM16
uses only fixed red-zone spills as described below. EAX holds zero-extended values, ECX
is the repeat counter, EDX counts node visits and R8D counts completed loads.
Every payload load follows a signed nonnegative check and a strict upper
bound against the validated length. The effective byte offset is 8..263.

The private SysV integer pair returns the scalar word in RAX and diagnostics
in RDX (low 32 bits fuel used, high 32 bits reads). Positive words starting
at 2^31 reserve Overflow, Division, Limit, Bounds and MissingInput in order.
The host writes both little-endian words. This pair is local to the test.
The scalar execute(void) entry, aggregate ABI, ordinary CLI and profiles are
unchanged.

## Checks and scope

Before each link, GNU as assembles a separate symbolic program selected by
fixture name. The harness requires a relocation-free reference and checks
every byte of the direct ELF object, including metadata, hidden symbol,
padding and text. After linking in a private directory, it requires a unique
hidden or localized function within executable .text and compares its full
extent to the reference. Negative checks corrupt copies only. The trusted
checkout, host compiler, system linker and binutils are part of the test
environment. This does not authenticate an arbitrary executable.

Every extraction fixture runs in fresh host processes over all 257 present lengths and
five additional inputs including repeated and changed contents. Tests cover
signed extrema, dynamic indexing from a byte, lazy skipping, Bounds before
Division, exactly 10000 visits and one visit too many. Both interpreter and
IR check results and faults. Successful counters come from the IR. The IR
throws on faults, so the test independently counts the expected prefix for
those paths. Fourteen malformed frames per fixture check protocol rejection
against the frame receiver. Missing input is checked separately.

No general lowering, performance or production claim follows. The new
native test skips unsupported platforms. The earlier #104 linux-x64.test.js
still asserts Linux x64 at module load, so unfiltered test discovery elsewhere
can fail independently. That portability change belongs to the sibling work.

## Pinned PCM16 consumer

    node --test --test-name-pattern='PCM16|identity' compiler/experimental/bytes-native-v1.test.js

The included silent-pcm16-v1.runelle is byte-for-byte the synthetic source
examples/mana/silent_pcm16_chunk.runelle at #83 commit
1df08f91c66a961ee4c94b5b399b4c158306e880, Git blob
0e51c6b3570ad308e777dac89cfca8fc3fd81d1c. The emitter checks source SHA-256,
lowers it, verifies the typed wire, then requires its pinned SHA-256.
Only the fixed pcm16 selector enters this path. A separate hand-written
assembly reference needs GNU as with {disp32} support. The same complete
object and linked symbol checks run before execution.

The leaf inlines calls left to right using 4-byte temporaries at fixed
negative offsets from RSP (maximum 32 bytes used within the 128-byte SysV
red zone). No temporary aliases the owned frame. Checked signed add, sub
and multiply branch on overflow. Both divisions are nonnegative length
divided by literal two, implemented with a logical shift after charging
both operands. Repeat count is therefore at most 128. Every index is
checked before its byte load. A false accumulator still incurs three
visits per remaining step. Result words are exactly zero or one on success.

The PCM test checks 257 zero-filled lengths, 315 signed sample placements,
two all-ones inputs and two first/last loud cases. In addition to the IR
and interpreter it checks a signed little-endian oracle with independent
visit and load counts. A valid present frame cannot trigger Bounds, Division,
Overflow or Limit for this source. At most 4372 visits occur. Missing input
precedes evaluation and malformed frames precede missing-input handling.
First-fault and exhaustion tests remain in the extraction suite. No claim
is made that unreachable PCM fault branches were dynamically exercised.

## Reusable expression subset

    node --test --test-name-pattern=expression compiler/experimental/bytes-native-v1.test.js

The private in-memory compileExpression(source) in bytes-native-v1.js
lowers through the Bytes V1 frontend. It never links or runs anything.
The shared emitter in pcm16-native-v1.js independently verifies the wire
and checks every function and branch against the subset before emission.
It accepts Int and Bool literals and parameters, calls, if, lt, eq, add,
sub, mul, div, repeat, length and byte with their required input child. The emitted
code depends on the typed tree without fixture identity or hash checks.
Only the separate pinned PCM path may specialize div and repeat.
Boolean not remains excluded and is unnecessary for PCM16.

Calls inline with left-to-right argument evaluation. Emission stops at
64 KiB of text or 32 four-byte red-zone slots. Each visited node charges
one unit of the shared 10000 fuel budget. Successful results sign-extend EAX before the common return.
Fault words bypass sign extension. The frame host and ABI remain unchanged.

The expression harness runs only the 67 internal programs. A separate GNU as printer
traverses the checked source AST for these tests, independently of the IR
and byte encoder. Every program passes the same complete ELF and linked
symbol checks as the pinned fixtures. Inputs exercise nested calls, changed
constants, signed outputs, lazy branches, data-dependent indexes, checked
arithmetic and competing Bounds and Overflow faults in both argument orders.
The in-memory compiler has wider coverage than this finite execution set.

### Checked signed division

    node --test --test-name-pattern=division compiler/experimental/bytes-native-v1.test.js

Both operands evaluate left to right before the divisor check. Zero raises
Division. INT_MIN divided by -1 raises Overflow. These branches precede
CDQ and IDIV, which truncate the signed quotient toward zero. R9D saves
the fuel counter across the EDX clobber. R8D and RDI retain the read count
and snapshot address. Fault branches retain the exact visited prefix.

The 23 division programs include signed extrema, all sign combinations,
dead code, nested operations, competing faults, a runtime divisor, and a
length-derived byte index. Previously rejected division in unused functions
and lazy arms now compiles. Unsupported Boolean not still exercises both
rejection paths. The pinned PCM consumer keeps its original independent
assembly and specialization.

### Bounded repeat and reusable PCM16

    node --test --test-name-pattern='repeat|reusable' compiler/experimental/bytes-native-v1.test.js

The reusable path evaluates count then seed before testing count as unsigned
against 10000. Negative Int32 counts therefore fail alongside oversized
counts. Zero returns the evaluated seed. Each iteration visits the verified
step body with the previous accumulator and zero-based index, sharing the
same fuel and read counters. Three fixed slots hold count, accumulator and
index. Nested loops allocate distinct slots subject to the same spill limit.

The 34 repeat programs include exact fuel success and exhaustion, exhaustion
after 3332 reads, count and seed faults, dynamic counts, nested loops, and
competing arithmetic and bounds faults. The exact #83 source is also compiled
with compileExpression. The test requires the same source and IR as the
pinned fixture but different objects. It verifies the reusable text against
the source-tree assembler and runs all 576 PCM inputs plus missing and
malformed frames through the same host and signed sample oracle. The pinned
path remains a separate control. These are closed qualification runs only.

### Grouped visit accounting

The reusable compiler now accumulates visits during emission and emits
a single add and unsigned limit check for a straight-line group. The group
can span constants, verified parameter moves, fixed header length loads,
private spills and inlined argument setup. These operations cannot fault
or increment payload reads. It ends before arithmetic, comparison, byte
bounds checks and payload loads, before repeat count validation, at every
control-flow edge and before returning. Thus no charge crosses a fault,
read, branch or loop boundary. A step body pays again on each iteration.

An overrun clamps the reported visit count to 10000 before returning Limit.
An invalid repeat count uses a different exit that retains actual visits.
The largest possible sum is 10000 plus 10001, safely within uint32. Six
additional programs exercise exact and insufficient fuel on byte reads,
overflow and comparisons. The original accounting remains available to
the private benchmark and the pinned control is unchanged.

### First-fault review for grouped visits

The observable state here is the result or fault word, charged visits and
completed payload reads. The validated frame is immutable. Neither private
registers nor spill slots are observable. Protocol errors and missing input
are settled before entry. This argument assumes the verified V1 subset,
trusted host and private SysV convention. It makes no timing equivalence claim.

Take a reachable control-flow entry with matching charged count u, read
count and live values in the grouped and per-visit executions. Initially
u is zero. Consider the next straight-line sequence with k pending visits.

* A visit starts before its children. The only work allowed with unpaid
  visits is copying constants, parameters or the always-valid length word,
  bookkeeping for input, and private temporary storage. Each parameter
  is initialized by the caller, each fixed slot is checked at emission,
  and each call is inlined. There is no dynamic stack addressing, payload
  access, arithmetic fault, branch decision, callback or observable write
  within this unpaid work. An inline call can end inside the sequence
  because it has no runtime return edge or other effect.
* Byte settles after the index and before signed bounds and the payload
  load. Binary operators settle after their right operand and before
  comparison, overflow or division checks. Any nested child fault first
  settles its own prefix, including the pending parent. No later child
  has executed on that fault path. A read increments R8D only on success.
* If settles before testing and at the end of each arm. Repeat settles
  after count and seed, before count validation, and at the end of each
  iteration before the back edge. Thus both branch targets, loop entry,
  back edge and all joins have zero pending visits. An invalid count
  returns Limit with actual visits. It does not take the exhaustion exit.
  The zero-iteration path pays for both initial values. The root settles
  before success. The separate pinned path still charges one visit at a time.
* If u+k is at most 10000, all k visits succeed, including equality. The
  same live values reach the same next operation with u+k charged. If
  u+k exceeds 10000, the first insufficient visit is number 10001-u in
  this group. Only private infallible work could have run beyond that point.
  The grouped exit returns Limit with exactly 10000 visits and unchanged
  reads before any competing fault. The emitter flushes at k=10001, so
  u+k cannot exceed 20001. The short add uses positive immediates through
  127 only. Larger increments use imm32. No sign extension or wrap changes
  the unsigned comparison. A zero-size flush is an identity.

This reestablishes the entry invariant or returns the same first observable
fault. Induction on executed groups includes nested calls and all taken
loop iterations. bytes-fuel-proof.test.js independently enumerates the
100020001 nonempty (u,k) combinations against successive single charges.
It checks the local arithmetic, not machine-code correctness. The separate
native tests check the emitted code and include exact-budget competing
faults. Any new operation with an observable effect must be reviewed
against the unpaid-work list before this argument can be reused.
