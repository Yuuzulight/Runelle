# Borrow1 — closed callback frames on Linux x64

**Keep #185 as the performance baseline.** This opt-in backend demonstrates
checked borrowing on immediate callback edges in the complete statistics
source. Confirmation did not establish a consistent speedup. The default
compiler and the previous experimental entry points retain their ABIs.

The parent is #189, 95983e93653bdf0f407212f1581bc4737a0658f2. The
benchmark rebuilds #185's DirectTextSlots1 object and checks its SHA-256
before running either binary. No projection trial changes are included.

## What crosses a call

The encoder accepts a checked ModuleText1 bundle and derives its own
Borrow1 plan. It reuses Lifetime1 validation and the conservative
DirectTextSlots1 stack bound. A separate checked source traversal verifies
the entire plan, including calls in discarded arms. The only new entry is
`compileBorrowText` in the experimental emitter. Programs cannot supply
a location, a binding, machine code, or a callback address.

Offsets below are relative to the callee's RBP. The return address and
saved frame pointer occupy [0,16). Caller regions above that are
read-only throughout the call. Scratch spills and nested call frames
grow below the callee frame pointer. All stack changes at call sites
are multiples of 16, the call plus saved RBP restores alignment, and
all block loads use aligned offsets.

| Callback | Readable parameters | Other caller storage | Return |
| --- | --- | --- | --- |
| Repeat | State [16,16+w), index word at 20+w | Control block [16+w,32+w) | w/16 vectors |
| Filter or map | Word at 100+4i and index i | Builder [16,96), receiver [96,176) | One vector |
| Fold | Accumulator [16,32), word at 36+4i and index i | Receiver [32,112) | One vector |

* State width w is 16 or 96. The count and seed are visited before
  validating the count. Each live iteration spills its current state
  once, and the callee reads the index already in the control block.
  There is still a full state spill per iteration. This change removes
  the duplicate index argument. It does not forward arbitrary ancestors.
* A checked length comparison dominates each unrolled packed call.
  Only then does the caller set R9D to a constant i in [0,capacity).
  The write zero-extends to R9. The receiver stores its length in the
  first word and up to 16 elements at relative offsets 4 through 64.
  MOVD reads exactly four bytes and clears the high lanes. A one-field
  nominal form keeps its static identity. No vector load starts at a
  packed lane. Filter reloads the source word only after acceptance.
* The private static graph rejects ordinary uses of callback targets
  and conflicting callback conventions. R9 is volatile at the outer ABI.
  Within the closed code the only R9 writers are packed dispatches. A
  packed target cannot reach another such dispatch, even indirectly.
  Repeat callbacks can contain packed loops because their own index
  stays on the stack. Ordinary helper calls still copy their arguments.
* Constructors and projections operate on detached values. A successful
  callback leaves its complete result in XMM0 through at most XMM5.
  Only afterwards does the caller release the old stack generation or
  append to its private builder. The next spill may reuse the retired
  address. No location escapes, including on an identity return. This
  realizes Lifetime1's two simultaneous values with the old one in
  memory and its successor in registers. A fault jumps to the wrapper,
  resets RSP from R12 and clears text lanes without committing a result.
* R10D visit checks and R11D storage debits remain in source order. No
  guard, branch, callback or source operation is folded away. The old
  stack proof charges even omitted blocks at each call. Each concrete
  region plus its callee peak fits that bound. The root certificate
  for statistics is 624 bytes plus 40 wrapper bytes, below 65,536.
  The immutable 264-byte by-value input remains above the wrapper.

## Verification

The independent assembler traverses resolved parser objects, reconstructs
call roles and clobbers, and derives offsets from source widths. The
native harness checks relocation absence, exact ELF and assembled code,
linked symbol bytes and mutation rejections before running trusted
fixtures. The ABI probe checks preserved registers, stack, input and
canaries. The source and model comparisons include selected paths,
module calls, old-state survival, nonzero indices after calls, identity
returns, 10,000 visits, storage, capacity, EOF, overflow and division.
The frame tests audit 3,565 callback handoffs in the model traces and
reject designated writes, bad generations, wrong widths or types,
mixed calls and direct or transitive index clobbers. Native comparisons
check complete result bytes and spent fuel. They do not instrument native
registers at every callback. The new suite contributes 4,297 native records.

## Paired measurements

The [existing protocol](../stats-bench/README.md) applies. Both campaigns
used CPU 2 of one AMD EPYC 9V74 VM, Node 24.22.3, GCC 14.2, Rust 1.85.1
and GNU binutils 2.44. The exact statistics source, 36 runtime buffers
and 16 budgets per buffer matched before timing. There were 576 model
and interpreter checks including 468 Limit outcomes, 1,728 baseline/C/Rust
records and 576 candidate records per campaign. C and Rust implement the
bounded source-specific schedule. They do not implement general Runelle.

Prepared calls include the ABI probe and formatting. Full calls add
frame preparation, validation, output copy and consumption. Compilation,
linking and process startup are outside both. Each group combines text,
binary and digits over four lengths. Small covers 0–16, middle 17–64
and large 127–256. Seven quick rounds gave median paired full-call
savings of −4.98%, 14.54% and 11.46%, prompting 12 confirmation rounds.

Confirmation medians in ns per input follow. Savings use the median of
within-round 1 − Borrow1 / #185, so signs can differ from a comparison
of marginal medians. Wins count faster Borrow1 pairs.

| Group | Boundary | #185 | Borrow1 | C | Rust | Savings | Wins |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Small | Prepared | 470.9 | 528.6 | 151.6 | 159.5 | −9.30% | 4/12 |
| Small | Full | 721.4 | 718.4 | 375.3 | 453.9 | −0.56% | 6/12 |
| Middle | Prepared | 2023.2 | 2144.8 | 280.3 | 334.8 | −5.67% | 4/12 |
| Middle | Full | 2507.4 | 2551.5 | 471.6 | 426.8 | 1.98% | 7/12 |
| Large | Prepared | 8428.2 | 8561.7 | 822.9 | 769.6 | 6.10% | 7/12 |
| Large | Full | 9279.3 | 9442.6 | 891.2 | 901.2 | −6.11% | 5/12 |

Code size fell from 8,635 to 6,729 bytes. Full calls split 18/36,
and both checked controls remained faster by median in every group.
These results do not isolate a cycle cost for any specific operation.
The remaining representation gap is keeping state resident through
ordinary forwarded calls and repeat transitions without complete
rematerialization. That would require a distinct proof of ancestor
origins, overlapping lifetimes and commit points.

CSV labels direct and borrow mean #185 and Borrow1 respectively.
In the paired driver's existing JSON schema, object is the baseline
and directObject, directTextBytes and directRecords refer to the second
binary, here Borrow1. To reproduce from compiler/experimental, select
one allowed CPU and a fresh output directory to retain archived data.

    node --test form-borrow.test.js form-lifetime.test.js form-native.test.js
    python3 stats-borrow/report.py
    here=$PWD
    cd "$(mktemp -d)"
    taskset -c 2 node "$here/stats-bench/run.js" --borrow
    taskset -c 2 node "$here/stats-bench/run.js" --borrow --confirm
