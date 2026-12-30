# Static C bindings for checked scalar operations

This opt-in experiment addresses one prerequisite for the deferred direct C
interop in [SPEC_1_0](../../../SPEC_1_0.md). A private backend selects between
two reviewed freestanding C functions. Programs cannot name either helper. The public CLI uses its normal interpreter.

From the repository root, check the source and then run the separate probe.

```sh
node cli.js check compiler/experimental/static-c/division.runelle
node cli.js run compiler/experimental/static-c/division.runelle
node cli.js check compiler/experimental/static-c/negate.runelle
node cli.js run compiler/experimental/static-c/negate.runelle
node cli.js check compiler/experimental/static-c/compose.runelle
node cli.js run compiler/experimental/static-c/compose.runelle
node --test compiler/experimental/static-c/qualify.js
```

The first two examples return -3 and true. On Linux x86-64 the original probe checks 19 programs at
0, 1, 2, 3, 4 and 10,000 visits. It requires 114 records including 59 completed
calls and 55 pre-call limits. This preserves the original 102 division records
and adds both Boolean inputs across six budgets. The interpreter uses a pure padding repeat for
short budgets. The enclosing conditional, repeat, count and seed cost four
visits, then each identity body costs one. The unwrapped case runs at 10,000.

## Composed calls

The third example returns 14 after ten visits. Negation selects the true arm.
The two inner divisions return 42 and 3 before the outer division runs. At
nine visits only negation and the first division have returned. The unused
division by zero never runs.

A second independently pinned caller image uses the same two C objects.
It requires the exact ordered pair of descriptors and a single verified
scalar root of at most 128 source code units, 15 nodes and eight static
calls. Only Int and Bool constants, div, not and typed if are admitted.
Both branches are checked. The caller charges one visit on node entry,
evaluates arguments left to right, and executes only the selected arm.
Each fault or exhausted budget branches directly to the common return.

The 72-byte aligned-call frame reserves 12 bytes for counters and trace,
then one four-byte slot per node at offsets 12 through 68. No slot is
reused. A child defines its slot before the parent reads it, including
when the other operand calls C. Branches pass only their selected result
through eax to the join. The caller clears the frame before returning.
Neither the frame nor fuel crosses the C boundary.

The fourth record word in this image is the ordered sequence of returned
call sites, including a faulting call. Each site is its nonzero preorder
node number in four bits. Eight sites fit exactly. A separate scalar IR
evaluator predicts this trace and visits, with the interpreter checking
each result or fault. Eleven fixed programs at every cut from 0 through 15
and at 10,000 give 187 records, 346 calls, 84 limits, 58 arithmetic faults
and 45 successes. The two original object hashes and original caller and
image hashes remain unchanged.

## Authority and ABI

The immutable table binds each existing operation to one exact versioned
descriptor. Selection checks the target, descriptor, verified IR operation,
arity, result type and argument types before emitting a direct call.
Only the closed test corpus can reach code generation. A descriptor identifies
a signature and conveys no authority to a source program.

| IR | Fixed symbol | C result | Literal visits | Marshaled bytes |
| --- | --- | --- | --- | --- |
| div(Int, Int) | runelle_demo_div | RunelleStatusResult | 3 | 16 |
| not(Bool) | runelle_demo_not | bool | 2 | 2 |

- In the original image, literal operands cannot fault or observe evaluation order. Below the required
  visits the caller exhausts the available prefix and returns Limit. That shortcut
  is refused for nested expressions.
- For negation, dil carries a canonical Boolean. The caller zero-extends al,
  rejects values above one and packs the result into the probe record. It
  ignores unspecified upper return bits. No C pointer or buffer crosses.
- Under [the SysV rules](../../../ABI_AND_INTEROP.md), division takes copies
  in edi and esi.
  The C11 result is two aligned 32-bit words returned in rax, status low and
  value high. Status 0 means success, 1 overflow and 2 division by zero. Both
  exceptional operands are guarded before idiv. Fault values must be zero.
  Only the caller produces status 3. Fuel stays private. There is no C-facing
  Runelle entry, exported frame, pointer, retained borrow or callback.
- The ABI planner checks locations and each marshaling budget.
  A separate BigInt or Boolean reference passes through the checked JS FFI contract.
  C static assertions and independent assembly check the physical layout and
  instructions. The caller aligns rsp before each call and uses a 16-byte
  scratch record, cleared on normal completion. Only the test driver writes
  fixed records to stdout and exits. Both leaves are pure.
- The runner accepts no external source, library, object, symbol or payload.
  It trusts the local checkout and system build tools. It checks pinned source
  fixtures, ordered relocation targets, complete object digests, reference
  instruction bytes, static link headers, direct calls and complete stripped
  image equality and digest before executing. Byte mutations are rejected
  without execution. These checks apply only to this closed image.

Qualified on Linux x86-64 with Node 24.22.3, Debian GCC 14.2.0-19 and GNU
binutils 2.44. Other architectures and operating systems exercise data checks
and target refusal only. Different tool output fails closed and needs a fresh
independent review. No binary is distributed.

A future source-level binding would need explicit authority and identity
checks for each reviewed implementation, a verified argument evaluation
schedule and target-specific wrapper tests. Dynamic loading, strings, user
libraries, reentry, borrowed memory and a C-callable fuel wrapper remain out
of scope. No application integration or performance claim follows from this
probe.
