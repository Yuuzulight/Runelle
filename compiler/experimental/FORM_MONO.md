# Mono1 closed specialization

Opt-in compiler experiment on #161, 32e4499d9c3c09100b425cf6fbff63a0ac263512.
From a trusted Linux x64 checkout with Node, GNU binutils and cc, run

    node --test compiler/experimental/form-*.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

## Scope

The existing genericDefinition parser checks one variable and stores
parameter ordinals and an optional trait. It permits identity, Boolean
selection and selection by one explicit trait method. specialize caches
a checked concrete body per template and exact type. The new private
form-ir.mono profile allows these three shapes together, including calls
inside ordinary functions, comparators, constructors, branches and other
calls. It also accepts the existing concrete spell examples. No source
rewriting, runtime dispatch or syntax changes are needed.

For example, the mixed scalar test calls identity and Boolean selection
inside a comparator. A constrained selection using that comparator feeds
an identity call inside an ordinary helper. The outer Boolean selection
evaluates both helpers and returns 9 in 59 visits. Its concrete function
table equals the scalar compiler's lowering of a separately written
nongeneric program. Renaming all three templates preserves that table.

## Checks

Each closed unit has one function numbering. Unconstrained instances
occupy their declaration's position in first-use order. A constrained
instance follows its granted comparator. The parser requires a visible
implementation before use. The scheduler checks that the implementation
is the same function object as the specialized condition's target.
Each concrete call must point backward. No instance is shared across
source units or distinct nominal types.

Mono1 stores layouts, concrete functions and four metadata tables for
identities, ordinary choices, bound choices and used grants. An identity
row contains the function index, template name and concrete type. Its
signature must be T to T and its body must read parameter zero. All
three kinds share the sixteen-instance limit. The verifier checks
ownership, operand types, call references and branch permutations.
A helper without metadata can be a valid ordinary function. Execution
and compilation both require equality with fresh checked lowering of the
source to detect removed metadata or well-typed substitutions.

Each call and identity parameter read retains its own visit. Arguments
run left to right, including discarded arguments. Only the selected arm
runs. The independent interpreter comparisons include tight fuel cutoffs,
competing faults, ties distinguished by stability, same-layout distinct
forms and a call tree that exhausts all 10,000 visits. Fourteen identity
instances plus both selector kinds succeed. A seventeenth instance fails
with InstantiationLimit. Calls in unused helpers count toward the total.

## Linux x64 evidence

form-native.compileMono uses the existing private Slots1 value ABI.
The independent assembly walk ranks parser objects by source declaration
or comparator order. The fixed harness checks the entire ELF, reference
instructions and linked symbol bytes before execution and probes stack
and preserved registers at runtime. Foreign hosts report static checks only.

All 25 targeted tests passed with zero skips. The separate scalar harness
matched 35 Linux executions. Mono1 added 338 interpreter comparisons and
20 malformed wire controls. Twenty fixed programs at budgets 0 through
128, 9,999 and 10,000 produced 2,620 matching native records, including
1,594 successes, 411 Limit, 373 Overflow and 242 Division results.
The prior 9,432 native records also matched. All three hash-pinned #150
sources returned 250 through Mono1, using 9 visits for Incantation, 12
for choose and 18 for strongest.

The model still limits flat forms to 16 fields, native transport to four,
helpers to 32, expression nodes to 1,024 and height to 64. General generic
expressions inside templates would need a typed template body beyond the
parser's slot representation, with substitution and dependency checks.
Recursive templates, modules, loops, nested forms, external inputs and
aggregate entry results remain outside this profile. Default compiler
rejections, grammar, host capabilities and public ABI are unchanged.
