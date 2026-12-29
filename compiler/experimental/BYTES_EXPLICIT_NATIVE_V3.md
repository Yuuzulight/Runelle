# Bounded repeat on Linux x64

    node --test compiler/experimental/bytes-explicit-native-v1.test.js

The private compileRepeat entry verifies the entire [V3 schedule](BYTES_EXPLICIT_V3.md)
against canonical Bytes IR. The encoder consumes the verified rows. Its
only control targets come from the checked structure. The earlier V1 and
V2 entries still use their own checkers and pinned text digests. All
profiles retain the same frame owner and private scalar return convention.

## Entry, backedge and exit

1. Evaluate count and seed once, left to right, after visiting repeat.
   Settle pending visits before the range check. Thus a count expression
   fault preempts the seed, while a seed fault preempts an invalid range.
   An unsigned comparison with 10000 rejects negative signed counts too.
2. Save the enclosing location table. In a new table, allocate distinct
   stack homes for the private count, accumulator and index. Initialize
   the accumulator from the seed and the index to zero. EAX and the
   index home agree at the comparison. Zero iterations go directly to exit.
3. At iteration i the accumulator holds the fold of the first i steps.
   The verifier binds the two step parameters to this accumulator and i.
   Only a completed step reaches next. Load its exact result before
   replacing the accumulator, then increment the index in both EAX and
   its home. This restores the invariant for i+1. The largest resulting
   index is 10000. No increment can overflow.
4. Exit loads the accumulator, restores the enclosing table and gives the
   repeat result a fresh home. The step's bindings and temporaries cannot
   be referenced through the restored table.

Every static computed definition gets its own slot in the existing 224-home
budget, including both arms, joins and nested loops. No stack allocation
occurs on the backedge. A physical body slot is written again on each
iteration that reaches its definition. By checked dominance, each use
follows that write in the same iteration. A skipped arm cannot contribute a
value at a join. An alias names only its exact argument or return location.
Thus old body bytes need no clearing and cannot supply a later iteration.
Nested loop entry initializes all three control homes again. Even a
zero-count loop needs a statically valid body and bounded allocation.

## Fuel and input

As in [V2](BYTES_EXPLICIT_NATIVE_V2.md), only unobservable visits can
accumulate between checks. The encoder settles before operations, control
transfers and the step update. Each body has at least one visit. A completed
group leaves R9D at most 10000, and a pending group contains at most the
32768 static visits. Their sum fits without wrap even inside nested loops.
Exhaustion returns Limit with 10000 visits before the next observable work.
An arithmetic or bounds fault on the last available visit still wins.
A fault never commits a partial step. Successful byte loads alone increment
the read count. RDI stays fixed on the host-owned validated snapshot.

## Qualification boundary

The closed corpus contains the 34 earlier repeat programs, four additional
programs covering changing branches, distinct loop sites, nesting and
competing faults, and the exact pinned #83 scalar source. An independent
source AST walk generates GNU assembly. The harness checks relocation-free
reference text, full object layout, linked symbol bounds and exact bytes
before each executable runs. It checks the old reusable backend separately
and adds the independently assembled specialized backend for PCM.

Each present input compares native results or first faults, fuel and read
counts with V3 replay and the previous native record. The source interpreter
and recursive model check language outcomes. The independent signed PCM
oracle checks all lengths from 0 to 256, odd sizes, signed boundaries and
early or late loud samples. Missing input is handled by the host, and
malformed frames fail before entry. The scan continues visiting the false
arm after a loud sample. This experiment covers the inner scalar program
only. It supplies no WAV validation, application equivalence or timing data.
