# Bytes V1 value lifetimes before inlining

    node --test compiler/experimental/bytes-values-v1.test.js

This diagnostic consumes only canonical verified wire. No compiler, emitter
or execution path reads the output. It neither accepts a snapshot nor
materializes a payload or address. The existing V1 frame receiver remains
responsible for copying and checking immutable input before the root.

## What the first analysis computes

Each function gets its own scalar argument IDs followed by one fresh ID
per expression occurrence in preorder. Identical expressions remain distinct.
Each value retains its type, operation, operand, definition event and static
use sites. Parameters are defined at entry (-1). A parameter expression
visits and reads its argument, then defines its own value. An input node
is an opaque Bytes token excluded from scalar pressure. Its lifetime never
authorizes reuse of a payload read or release of the underlying frame.

Each visit marks a fuel obligation before children. Apply follows left to
right evaluation and is the point of the operation's checks, read or call.
A fault ends the path immediately. Normal successors only are modeled.
The branch consumes its condition, and only one arm yields its value on
the incoming edge of a merge. No arm result is live in the other arm.
Calls and repeats remain opaque. Repeat consumes count then seed before
checking the bound. The step is analyzed separately, once, with accumulator
and index parameters. This graph is not an execution schedule for a loop.

For each event the backward pass unions successor live-in sets, removes
the local definition, then adds the operands. The size excluding Bytes is
the scalar live-in count. At calls and repeats the set after removing the
definition but before adding operands is reported as liveAcross. A value
that merely supplies a call argument need not survive the call as a caller
temporary. This is local may-liveness. It omits loop-carried state, physical
register constraints, callee temporaries and fixed ABI registers. It cannot
predict an allocation by itself. Never infer dead-code removal from zero
uses: an unused argument may consume fuel, read input or fault.

## Independent checks and cost evidence

The tests share the same 95 reusable source fixtures as native qualification.
For each small function a separate IR walk enumerates both possible arms,
compares visit and operation order with every local graph path, and checks
definitions, uses and branch edges. A forward sweep marks each path from
definition to last use, then unions those marks to check the backward pass.
Path enumeration is restricted to tests. No loop iterations or call trees
are unrolled in either analysis. Across 142 functions there are 674 IDs
including arguments and tokens, 47 call or repeat sites, and two sites
with live caller values. No speedup or native transformation is implied.

The #83 source and verified wire retain their pinned identities. The test
checks wire SHA-256 ba939c94634cb25f5bb167245b3e40a93a795c0deca756adda836aa73afcfd07.

| Function | IDs | Argument use counts | Peak local live scalars |
|---|---:|---|---:|
| decode | 18 | 2, 3 | 4 |
| nearZero | 9 | 2 | 3 |
| step | 19 | 1, 2 | 3 |
| silent_pcm16_chunk | 20 | 4 | 3 |
| root | 3 | none | 1 |

All three PCM call sites and the repeat have empty caller liveAcross sets.
This does not make the step's count, accumulator or index dispensable.
On the grouped baseline, GNU objdump 2.44 with -d -Mintel --no-show-raw-insn
on compileExpression(source).object shows 1046 bytes, 249 static instructions,
zero call instructions, 20 fuel comparisons and two byte loads. Of 59 RSP
references, 24 are stores, 34 read memory and one increments a memory slot.
These are static references including parameter homes and loop state, not
59 dynamic spills per invocation. All source calls already inline. The
remaining question is which values need a home after each inline boundary.

## Ordered gates for future work

1. Extend this graph with fresh IDs per inlined call site. Preserve visit
   events, argument order, the current expansion limit and step signatures.
   Add explicit loop edges for count, index and accumulator. Independently
   replay chosen paths against the existing IR model including successful
   reads, exact fuel exhaustion, missing input and competing first faults.
2. Only then propose an allocation over live ranges. Reserve RDI for the
   snapshot, EDX for fuel and R8D for reads, model IDIV and its fuel save,
   and verify every spill against the existing 32-slot red-zone budget.
   Check interference, branch-edge copies and nested loop state separately.
   No load merging, arithmetic reordering or implicit visit deletion.
3. Require independent source-tree assembly, complete ELF and linked-symbol
   equality, then differential execution of trusted fixtures against the
   unchanged compiler, interpreter and IR. Include invalid frames and
   budget boundaries. Keep the current emitter until all gates pass.
