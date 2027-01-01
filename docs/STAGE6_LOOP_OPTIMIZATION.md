# Stage 6 loop optimization review

The production entry here is the Stage 6 self-hosted compiler on top of
`e98869b1a2b1d29daa6fb685ebefdeb685814f08`. No new syntax, external
capabilities, calling convention or optimization flags are required.

## Eligibility and order

* An earlier private function can supply a summary only if the complete
  checked IR is a binary operation on its two i64 arguments in parameter
  order followed by return. No external, exported, generic, indirect,
  recursive or effectful definition qualifies. A lexical loop provides a
  hotness hint. At a matching direct call, the two contiguous argument
  records follow their source evaluations. Replace those records and the
  call after dead-code elimination. The signed operation still traps even
  for a discarded result. The callee itself stays available.
* For functions with one structured loop, count definitions again after
  lowering, escape rewriting and coalescing. Only immutable inputs with
  no definition inside the loop qualify. Move up to four single-definition
  u64 additions, subtractions, multiplications or bitwise AND/OR/XORs in
  order. A moved result becomes eligible for the next operation. These are
  total wrapping operations, safe even on zero trips. No memory operation,
  signed arithmetic, division, service or call is speculated.
* A first-body guard on two invariant operands moves before the header
  only behind a copy of the original simple integer condition. It branches
  to the same exit on zero trips. Subsequent identical guards are redundant
  because neither operand changes. Loads and stores stay in their original
  order even through aliases. Require two spare IR records and one virtual
  register. Update structured loop boundaries before register allocation.
* A separate case uses the original unsigned `geis count <= cap` with the
  exact successful branch, trap and fresh label. Between that label and the
  loop only constants, copies that leave both operands alone, and NOPs
  qualify. The same unsigned `i < count` makes the immediate `i < cap`
  check redundant. Later accesses require their own proof.
* Counted-loop facts expire at the step and exit. The old unscoped relation
  could elide a check after an increment. Mutable homes cannot carry a
  constant interval through joins. Conservative fallbacks can grow code.

The pipeline preserves the Stage 6 failure contract (safety exit 2 and
arithmetic exit 3). The older experimental Module16 fuel model does not
apply to these Stage 6 programs.

## Reproduction

Use Linux x86-64, Node, GCC and GNU binutils. From the repository root run

```sh
node --test --test-concurrency=1 tests/stage6b-full-foundation.test.js tests/stage6c-lang-parity.test.js tests/stage6-runtime-dispatch.test.js
node tools/ci/stage6-cross-verify.js --target linux-x64 --json
node tools/verify/stage6-fuzz.js --json
```

The foundation test builds the three compiler stages and compares the final
two objects. The language test recompiles one aliasing and guard fixture twice
per target and compares AArch64 text across formats. Cross-emission tests
do not establish native execution outside the host. The Linux runtime byte
dispatch is a separate limited use of AVX in string conversion. User loops
do not gain a general AVX vectorizer.

## Linux x64 instruction selection after #386

Two post-allocation rules share the existing x64 scratch register convention.
Neither changes the source language, object ABI, runtime or machine features
required by an executable. See [paired measurements](../tools/bench/opt381/loop386/README.md).

* For an i64 or u64 equality or inequality immediately consumed by a
  branch on false, the complete arm must be one rematerialized u64 literal
  one, one coalesced wrapping self-add in a register and a NOP before its
  exact join. Only functions containing a loop qualify. Argument evaluation
  and comparison stay in place. SETE or SETNE produces an 8-bit indicator,
  MOVZX clears all high bits, and adding zero or one gives the same result
  modulo 2^64. Signed increments, weighted counts, effects, spills and
  different arm shapes keep the branch. Predictable branches can be cheaper.
* The paired load requires an explicit two-lane f64 construction, two
  same-base, same-capacity accesses, index i and a fresh unsigned i+1,
  and contiguous instruction records. The lane temporaries end at the
  constructor and the increment ends at the second load. The selector looks
  back at most 64 records for the same tether's pointer and byte length,
  divided by eight, stopping at intervening calls. It preserves both
  unsigned guards in order. The first success establishes i < cap, so
  i+1 cannot wrap. The second establishes that all 16 bytes fit. There
  is no store, call, conversion, or arithmetic trap between the reads.
  Unaligned MOVUPD copies exactly the lower-addressed lane followed by
  the higher one. This preserves signed zero, subnormal and NaN bit
  patterns. The arithmetic order, horizontal reduction, rounding, tail,
  and scalar fault behavior are unchanged.
* Target dispatch selects the packed instruction only for x64 ELF, where
  SSE2 is part of the architecture baseline. Other targets and ineligible
  access patterns use the existing lowering. No optional AVX instruction
  or runtime CPUID probe is needed for this operation.

Reproduce independent semantic and machine-code checks with

```sh
node --test --test-concurrency=1 tests/stage6-event-filter.test.js tests/stage6-pair-loads.test.js
```

The tests compile trusted fixtures through the three-stage compiler and link
to the existing runtime with independent C oracles. They cover wraparound,
effects, checked overflow, aliasing stores, bit patterns, missing second
lanes, differing buffers or bounds, and competing arithmetic and bounds faults.
