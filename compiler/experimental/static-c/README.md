# Static C arithmetic leaf

This opt-in experiment addresses one prerequisite for the deferred direct C
interop in [SPEC_1_0](../../../SPEC_1_0.md). A private backend calls one
reviewed freestanding C function for an existing pure division. Programs still
cannot name the helper. The public CLI uses its normal interpreter.

From the repository root, check the source and then run the separate probe.

```sh
node cli.js check compiler/experimental/static-c/division.runelle
node cli.js run compiler/experimental/static-c/division.runelle
node --test compiler/experimental/static-c/qualify.js
```

The example returns -3. On Linux x86-64 the probe checks 17 fixed programs at
0, 1, 2, 3, 4 and 10,000 visits. It requires 102 records including 51 completed
calls and 51 pre-call limits. The interpreter uses a pure padding repeat for
short budgets. The enclosing conditional, repeat, count and seed cost four
visits, then each identity body costs one. The unwrapped case runs at 10,000.

## Authority and ABI

- Only the exact versioned descriptor and target are accepted. The data planner
  checks verified scalar IR for one division of two signed Int literals. No
  argument can fault or observe evaluation order. Below three visits the caller
  exhausts the available prefix and returns Limit. Extending this shortcut to
  nested expressions could hide an earlier fault and is refused.
- Under [the SysV rules](../../../ABI_AND_INTEROP.md), edi and esi carry copies.
  The C11 result is two aligned 32-bit words returned in rax, status low and
  value high. Status 0 means success, 1 overflow and 2 division by zero. Both
  exceptional operands are guarded before idiv. Fault values must be zero.
  Only the caller produces status 3. Fuel stays private. There is no C-facing
  Runelle entry, exported frame, pointer, retained borrow or callback.
- The ABI planner checks locations and the 16-byte total marshaling budget.
  A separate BigInt reference passes through the checked JS FFI contract.
  C static assertions and independent assembly check the physical layout and
  instructions. The caller aligns rsp before each call and uses a 16-byte
  scratch record, cleared on normal completion. Only the test driver writes
  fixed records to stdout and exits. The leaf has no host effects.
- The runner accepts no external source, library, object, symbol or payload.
  It trusts the local checkout and system build tools. It checks pinned source
  fixtures, the sole relocation target, complete object digests, reference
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
