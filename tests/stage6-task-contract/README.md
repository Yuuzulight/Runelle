# Checked task admission decision record

Branch point fa6f7574ffb85682c23cdfb0f6d39ce7d30e7f24. The versioned
wait call is private to the [wait experiment](../stage6-wait-v1/README.md).
The only installed task API pinned there is the trusted #433 RMI1 interface.
A synchronous wait does not establish the identity of a callback or its
ownership contract. No new ABI, compiler flag or syntax is assigned here.

## Compiler evidence

From this checkout, use a trusted Linux x64 #433 installation.

```sh
python3 -B tests/stage6-task-contract/verify.py "$PREFIX"
python3 -B tests/stage6-wait-review/review.py "$PREFIX" --require-enforcement
```

The first command characterizes this exact baseline. The second is the
unchanged strict gate and **fails** on all eleven proposed refusals.
Only trusted positive programs run. The check-only mutations never reach
the linker. No source prefilter or callback rewriting is involved.

[The positive program](snapshot.runelle) uses a local typed forwarding
function. It transfers a scoped owner locally, takes a read loan and copies
one byte. The owner is mutated and dropped before loop_run. The step yields
and tests the original scalar. This establishes lexical transfer and
snapshot independence only. No owning Handle crosses the task boundary.

| Trial | Cleanup output | Group result |
| --- | --- | --- |
| Original A changed to X after admission | 0 | 0 |
| Cancel before admission | none | 0 |
| Cancel after admission | -1 | -1 |
| Zero child budget | -2 | -2 |
| Copy B | 23 | 23 |

Both runelle2 run and the built executable must emit this sequence and
recover the initial vheap count after every trial. Three local signature
mismatches and four scoped access violations fail check. A raw u64 callback,
swapped roles with the same signature and a frame-to-integer escape still
pass check. A typed forwarding function cannot certify a task.

The test builds three inert providers differing only in the declared
parameter of receive. The cases fn(Handle)->i64, fn(u64)->i64 and u64
emit identical RMI1 files (SHA-256
`122dca3b3f3422fef5722cb174915a9227655b8fc4cc0a17831720ddc4692e27`).
The import hash therefore cannot select a checked calling convention.
The wait patch also deliberately maintains the old RMI while changing
private frame width. Never infer admission authority from width or name.

## Requested agreement before editing shared sources

Runtime and release owners need to bind the following decisions to one
reviewed installed target and provider revision.

1. Identify a separate opt-in checked contract for direct task operations
   and specify how check, build and link all select it. Keep legacy trusted
   calls available outside the profile. Require authenticated provider
   identity, matching target, exact interface and component object identities
   from the trusted kit. Reject substitution, missing evidence and mixed
   checked/trusted dispatch. Pin v1 synchronous disarm, one worker owner,
   non-retained wait scratch, no ignored readiness revalidation and
   cancellation before deadline at dispatch. Keep persistent waits out.
2. Specify whether contexts are copied data or transferred resources.
   Start with scalar snapshots. A successful index includes zero. A failed
   admission leaves the caller's release armed. A committed admission
   transfers an owned context's cleanup even if no step ever runs. Require
   a type-specific non-failing drop and no post-commit caller access.
   Generic #433 i64 context words do not encode this distinction.
3. Confirm step, cleanup and helper roles independently of native signatures.
   Specify how rejected transitions report diagnostics. Keep helpers and
   socket transfer disabled in the first checked slice. Preserve approved
   toolchain and target limits. No new task-specific storage allocations
   until the compiler storage owner assigns space.

## Compiler pass plan and acceptance

In [rc6](../../bootstrap/linux/x64/stage6/runellec6-selfhost.runelle):

* **Provider.** Capture roles and full source signatures in parse_fn_decl
  before scalar replacement. rmi_emit_ty explicitly serializes functions
  as u64. Preserve old bytes. Load signed-off role and effect information
  via a separately versioned contract bound to the provider, with unknown
  or omitted entries rejected. Do not use process-local signature numbers
  as portable identifiers.
* **Caller.** At emit_call_by_fid, before coerce_vr, require an exact
  direct definition ID for each role. Check unflattened source arity,
  nominal parameter and result identity against the contract. Do not infer
  identity from a word, a cast, a bare signature or the first eight lanes
  observed by intern_fnsig_from_fn. Reject extra lanes and unresolved,
  indirect, generic or imported callbacks until separately proven.
* **Effects.** Before optimization or dead function removal check every
  admission site, including unused functions in the eleven probes. Track
  the frame as an invocation-only loan, including aliases and hidden cleanup
  operands. Permit only role-specific accessors. Reject storage, free, cast,
  return and helper capture. Require a terminal success or error or exactly
  one direct tail transition, never bare 1. Cleanup cannot yield or reenter.
  Start with acyclic direct callees, no unmanaged foreign calls, no ambient
  budgets, regions, service undo or tether across suspension. Check the
  call graph transitively. Disallow raw alternate bindings to the provider.
* **Transfer.** Track facts by owner and admission operation, never by a
  user-selected index variable alone. Separate the negative and nonnegative
  successor edges immediately. Reject reassignments, ignored results,
  ambiguous joins, partial moves, outstanding loans and original-owner
  defers after acceptance. A rejected owner unwinds once. The committed
  owner unwinds exactly once after wait disarm and helper publication.
  Ordinary lexical consume_owner mutates a single state unconditionally,
  so applying it before the rejection split would lose the caller cleanup.
* **Gate.** Check the actual positive driver and the original eleven cases
  through the same selected compiler mode, diagnostics before object output.
  Add role swap, word conversion, dead function, imported identity mismatch,
  result rebinding, alias-through-call and cancellation-before-first-step
  controls. Exercise checked kit selection through run and build, verify
  linked identity, then repeat fixed point and existing size assertions.
  The legacy characterization above must stay separate from strict acceptance.
