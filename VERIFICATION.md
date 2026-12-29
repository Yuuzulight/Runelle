# Scalar contract verification

This increment of issue #7 checks individual annotated functions in scalar source.
It makes no verified executable or whole-program claim.

Run from PowerShell with the same guarded offline Node environment as compiler/verify.ps1.

```powershell
node cli.js verify contract.runelle | Set-Content -Encoding ascii evidence.json
node cli.js replay contract.runelle evidence.json
```

Both commands exit zero only for a nonempty set of proved contracts. A refutation
or unknown exits nonzero. Parse errors, jobs, absent contracts and invalid proofs
also fail. Replay reads UTF-8 JSON up to 256 KiB and loads no search code.
Replay rebuilds each report from source declarations and checked evidence.
Its scope is the annotated function only. No root or caller guarantee follows.
A proved function can coexist with a root that raises Division. Extra report
fields and unchecked unknown reasons are omitted. Malformed trees and extra
witness fields are rejected. Unknown remains nonzero even without a reason.
Run compiler/verify.ps1 for negative, runtime and cross-target regression tests.

## Judgment

After the return type write zero or more requires (classic pure source) or
geis (themed pure source) followed by zero or more ensures, each followed
by a Bool expression. Geis occupies the same contextual precondition
position and uses the same checked requires AST, proof obligations and
evidence format. At least one clause selects a function. Parameters are in
scope. Only ensures adds result of the declared return type. An annotated
parameter cannot be named result. An empty conjunction is true. Clauses
are ghost expressions erased by run and code generation. A call outside
a geis/requires assumption still executes normally; it is not a runtime
guard, capability check or automatic fault. No caller precondition, program
root or unannotated function is certified. Raw requires and authority
remain reserved in themed files. This is still the existing scalar proof
subset, not a new proof system.

For all tuples of declared types, each requires must evaluate without fault.
At least one tuple must satisfy all requires. For every such tuple the body
must return without fault and each ensures must evaluate to true without
fault. Each clause and the body independently start with 10000 units. This
is a fresh function-body budget, excluding caller and argument costs.
Contradictory assumptions yield unknown, never vacuous success. A possibly
faulting requires also blocks proof. A refutation needs one tuple with all
requires true and a body fault, postcondition fault or false postcondition.

Int ranges from -2147483648 to 2147483647. Arithmetic is checked after each
operation. Division truncates toward zero, faults Division on zero and Overflow
on minimum divided by -1. Bool is false or true (0 or 1 in evidence).
lt and eq compare integers. not negates Bool. Each visited expression charges
one unit before evaluation, including parameters and literals. At zero remaining
units the next visit raises Limit. Arguments evaluate left to right and the
first fault stops evaluation. if charges itself and its condition and visits
only the chosen branch. A call evaluates arguments then its body on shared fuel.

repeat evaluates count then seed before validating 0 through 10000 inclusive.
It evaluates the step body for each index starting at zero with the previous
accumulator. There is no synthetic call charge. With s(x:Int,i:Int) returning
x, a root repeat(9997,42,s) spends three units on repeat and its literals and
9997 on x. Counts 9998 and 10000 therefore fault Limit. In
repeat(10001,div(1,0),s) the seed raises Division first.

## Evidence and trust

The generator emits obligations in declaration order and searches for a tree
of integer boxes. Replay reconstructs the full domain from types. Each internal
node [parameter index, cut, left, right] must partition one nonempty interval
at the cut into disjoint exhaustive intervals ending at cut and starting at
cut+1. Replay computes every leaf afresh. An excluded leaf needs total requires
and at least one definitely false. A safe leaf needs all definitely true,
a safe body and all postconditions definitely true. At least one safe leaf is
mandatory. Thus a split on a comparison can refine a branch without assuming
its condition. The example excludes the maximum input and splits at 99.

The interval rules enclose each expression by structural induction. Addition
and subtraction use monotone endpoints. Products and quotients use the four
corners, rejecting divisor intervals containing zero. Truncation is monotone.
Integer results within Int are exact for sums and products in JS, and larger
products cannot round back into range. For division the gap to an adjacent
integer for a nonintegral quotient is at least 1/abs(divisor), larger than
binary64 rounding error for a 32-bit numerator. Comparisons use certain and
possible truth. Unknown conditions union both ranges and charge both branches
as an upper bound. Definite conditions omit the dead branch. Reachable calls
and repeats have no proof rule. Concrete interpreter replay may still refute
them, including exhausted fuel. Witnesses record ordered parameter values,
the failing stage and fault or returned value. Endpoint probes only find
candidates. Replay recomputes the failure. No finite sample proves a contract.

Search allows 128 candidate tuples and 511 tree nodes per report with depth
at most 32. Unresolved correlations, mixed assumptions, unsupported reachable
operations and exhausted proof search remain unknown unless concretely refuted.
For example ensures eq(result,x) on the identity can remain unknown because
intervals lose correlations. Unknown entries have no certified explanation
and never count toward success. Evidence is checked against the supplied source,
without signatures or provenance guarantees. A valid partition can be reused
for another source only if all checks pass there.

Trust includes the tokenizer, typed parser, replay kernel, concrete evaluator
for witnesses, Node numeric behavior and local file handling. Search heuristics
are outside the proof kernel. Independent review and additional negative tests
remain necessary. The compiler, Rust toolchain, Wasm engine, host grants,
foreign calls, ownership, cleanup and scheduling are outside this proof.

## Next stages and bootstrap dependencies

1. Add explicit proof terms, relational facts, loop invariants with initialization,
   preservation, exit and fuel bounds, then call-site preconditions, summaries
   and cost composition. Extend the judgment to memory, ownership and concurrency.
2. Specify a typed intermediate representation with evaluation order, fault
   propagation, fuel and observable effects. Prove source lowering by simulation,
   then each optimization and each Wasm and native lowering separately. Check
   emitted artifacts and document runtime, ABI and host assumptions at each stage.
3. For issue #1 bootstrap, the lexer needs bounded byte/text buffers and indexing.
   Parsing needs recursive syntax representation via arenas, structs, enums and
   matching. Name resolution and typing need maps, collections, iterators and
   modules. Shared passes need generics and traits or specialized equivalents.
   Diagnostics and emission need formatting, interpolation, byte writers and
   a standard library with explicit file capabilities. Track compile-time
   evaluation separately for generated tables. Establish a reproducible seed,
   stage comparisons and independent validation before claiming self-hosting.

## Interpreter data boundary

Scalar proof search and certificate replay reject programs containing any
struct or enum declaration before constructing input domains. This includes
otherwise scalar annotations and unused data declarations. An UnsupportedData
error carries no proof status. Adding aggregate proofs requires domains for
products and tagged sums, evidence for exhaustive case splits, payload binding
and evaluation costs. The scalar backend uses the same admission check.

## Byte input boundary

A program declaring input Bytes fails scalar proof search, certificate replay
and native or Wasm source generation with UnsupportedBytes, even if input is
unused or appears alongside aggregate declarations. Verification would need
an explicit input domain, immutable snapshot assumptions, byte-index bounds
and a cost model. File acquisition is a separate host operation.
