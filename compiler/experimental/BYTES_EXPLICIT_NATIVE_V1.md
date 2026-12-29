# Explicit V1 native proof on Linux x64

    node --test compiler/experimental/bytes-explicit-native-v1.test.js

The private compileExplicit(wire, plan) entry uses the existing closed ELF
writer. The new encoder takes scalar instructions from the independently
checked [V1 schedule](BYTES_EXPLICIT_V1.md). It does not walk the source
tree or select code by fixture identity. V2 branches and V3 loops are
excluded. The production compiler and earlier experimental encoders are
unchanged. Only the closed test file links or runs programs.

## Locations and ordering

Checking the entire plan against verified wire precedes code generation,
including any suffix past the visit budget. Each use must name the exact
earlier definition for that argument or binding. A constant is an immediate.
Each parameter or return aliases the immutable location of its actual or
body result. This drops no argument evaluation, including unused arguments.
Other scalar results receive consecutive four-byte homes at offsets
128 through 1020 in a private 1024-byte stack frame. Starting at 128 keeps
all displacements in the same encoding. The 225th home is a compile error.
No slot address, offset or register comes from an input frame or plan row.

RDI always denotes the validated host-owned 264-byte snapshot. An input
token has no scalar location. A byte index is loaded through EAX, clearing
the high half. One unsigned comparison rejects both negative signed indices
and indices at or above the validated length. The successful load increments
R8D. The host handles missing input before entry and rejects malformed frames.
Arithmetic checks signed overflow, zero divisors and INT_MIN divided by -1
before signed division. The common return restores RSP, sign extends successful
scalars and keeps the positive fault tags distinct from negative values.

There is exactly one visit sequence until the first fault. Therefore every
execution reaching a given operation has completed the same number of visits.
The encoder counts visit rows in order and writes that count to R9D before
each potentially failing operation and on success. An earlier fault branches
straight to its return path. Visit 10001 emits Limit with 10000 completed
visits and ends emission before the next operation. A fault at visit 10000
still wins. This argument would fail at a join with unequal path costs.

## Independent checks

The reference traverses the checked source AST with its own call bindings,
visit counter and stack assignment. GNU as produces relocation-free text.
The tests validate every byte of the ELF object against the closed layout
and reference text, then check the linked symbol, section bounds and exact
bytes before execution. Corrupt object and linked copies must fail. The
previous backend uses its own reference and the same checks. A size-prefixed
text digest covers the entire ordered corpus on foreign hosts, which also
must reject native execution.

The two native paths share 64 programs. Comparisons include the result or
first fault, completed visits and successful loads. Six extra programs stress
the visit limit with large inlined calls, including division at the boundary
and a byte fault before a long suffix. These are checked against the explicit
model, interpreter and recursive IR oracle, without a previous-backend claim.
The fixed slot policy is a correctness baseline. No timing, full native
explicit PCM or application wrapper result follows.
