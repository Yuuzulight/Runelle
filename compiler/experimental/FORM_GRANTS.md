# Grant1 closed trait selectors

Experimental branch on #160 at 317ad88158aace3aa86651558ff5c22cfe6e4375.
Run from the trusted checkout root on Linux x64 with Node, GNU binutils
and cc.

    node --test compiler/experimental/form-*.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

## Resolution and representation

The opt-in form-ir.grants profile accepts the parser's constrained
two-argument selector. Each instance has one concrete scalar or flat
nominal type T. The trait declares one (Self,Self) -> Bool comparison.
The parser checks the selector's slot permutations and requires an
explicit, unique, already visible implementation for T at specialization.
The template may precede the comparator. A later grant cannot repair a
missing implementation at an earlier use.

The scheduler looks up the trait implementation by exact type and checks
object identity against the parser's specialized call. It places concrete
selectors immediately after their comparator in declaration order within
each group. A grant must exist before use and its function must already
be defined. Thus this placement preserves backward-only calls, including
from ordinary helpers. No comparator search or dispatch happens at runtime.

Grant1 retains the Forms1 layout and function tables and adds two tables.

* A used grant records trait, method, concrete type and ordinary comparator
  function index. Unused grants are checked at parse time.
* A concrete instance records function index, template, grant index,
  first comparator operand and true-arm slot. The second operand and
  false-arm slot are the respective complements.

The verifier checks grant uniqueness, comparator signatures, actual call
targets, instance ownership, grouping, slot order and both branch results
independently of parser objects. The usual concrete checker enforces types,
arity, height and backward calls. Source binding rejects otherwise
well-typed substitutions, including exchanging traits with identical
method signatures. The model evaluates ordinary calls with checked BigInt
arithmetic. Both selector arguments are evaluated left to right before
the comparison. The comparison receives the declared permutation and
only the selected return parameter is visited. Resolution consumes no fuel.

## Native witness and limits

form-native.compileGrant reuses Slots1 by-value transport and the direct
encoder. The AST layout walk independently enumerates selector calls by
method identity. The GNU assembly oracle sorts checked AST instances by
the actual comparator's declaration index. Only fixed synthetic fixtures
are linked and run after object, full ELF and linked instruction checks.
The stack and register probe covers normal returns and fault unwinds.
Foreign hosts only perform static object checks.

The SHA-256 checked examples/system/strongest.runelle from #150
8599fe06dd256b8a1c2a31b0045cec81ea879a38 returned 250 in 18 visits
on Linux x64. Projection, selector call and both constructors consume
eight visits. The conditional, comparator call, two parameter reads,
five comparator-body visits and one selected return read consume ten.
With equal potency the strict comparison is false. Swapping equal-potency
inputs changed the returned stability from 60 to 80 as the second input
changed. Other controls cover reversed comparisons, swapped arms, Int
and Bool grants, same-layout distinct types, competing faults, duplicate
and missing grants, declaration order and exhaustion at 10,000 visits.

All 20 targeted tests passed with no skips. Grant1 added 484 interpreter
comparisons, 21 malformed wires and one source mismatch. Across 28
programs and budgets 0 through 128, 9,999 and 10,000, all 3,668 native
records matched the model. There were 2,038 successes, 533 Limit,
487 Division and 610 Overflow results. Choose1 retained 321 interpreter
comparisons and 2,358 native matches. Forms1 retained 201 comparisons,
full exhaustion and 3,406 native matches. The separate Linux scalar suite
matched 35 cases.

The parser limits remain eight traits, sixteen grants and sixteen
instances. Forms1 bounds and the four-field native limit still apply.
Grant1 requires at least one constrained instance and excludes mixed
unconstrained templates, modules, loops, nested layouts and host inputs.
Default paths still reject traits with UnsupportedTraits. This adds no
public grammar, production dispatch, application changes or performance claim.
