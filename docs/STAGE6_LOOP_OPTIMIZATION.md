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
