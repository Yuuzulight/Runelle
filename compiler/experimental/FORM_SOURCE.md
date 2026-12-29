# SourceBody1 checked generic source experiment

Draft on #164 at 0862f9ea7a7fd971430975b205210905333c7fb9.
Run from a trusted checkout root on Linux x64 with Node, cc and GNU binutils.

    node --test compiler/experimental/form-*.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

## Source boundary

The new private entry form-source.lower(source) accepts one ordinary
program. It takes no helper range, exemplar, alternate source or explicit
instance list. The parser already checks generic signatures, declaration
slots, grants and specialization requests. It retains no general generic
expression tree. Its accepted bodies are identity, selection on a Bool
and selection by a statically granted comparison. SourceBody1 recovers
each used template's symbolic tree from these slots once. The parser's
instance objects supply identity and concrete types for scheduling.
The producer never copies their cached signatures or bodies.

The richer checked expressions are ordinary callers and concrete grant
implementations. For a used nominal grant the implementation signature
identifies the type to abstract. Body1's shared substitution code lifts
that method's expression, including conditionals, field reads, form
construction, scalar arithmetic and earlier scalar helper calls. Each
nominal grant still requires the actual explicit implementation in source.
No extra concrete implementation of the generic function is required.
Scalar comparators stay concrete.

## Closed expansion and checks

The wire stores layouts, ordinary functions and symbolic methods, used
generic declarations, ordered requests and used grants. Every generic
instance slot starts null. Requests carry the function slot, declaration
index, exact concrete type and optional grant index. Unconstrained
instances occupy their template's position in parser first-use order.
Constrained instances follow their granted comparator. Grouping preserves
declaration order even when the template precedes that comparator.

Expansion checks the symbolic flag and data slots before substituting
Bool, so equal runtime representations cannot hide a slot mix-up. A
bound call resolves only through its exact trait, method, concrete type
and earlier function. Mono1 then checks the complete concrete graph,
including signatures, order, distinct instantiations, grant ownership
and bounds. Source binding repeats lowering and compares against the
existing Mono1 path, which independently reads the parser's specialized
bodies. The emitted instructions come from the expanded wire.

The opposite-grant test uses one generic best declaration on distinct A
and B forms. Both carry power and readiness. Two explicit comparators use
a conditional, a checked helper, construction and projection. A prefers
the higher boosted value and B the lower one. The result is 8 minus 4
in 61 visits. The expanded function table matches a separate concrete
program confined to form-source.test.js. A false condition avoids division
by zero. Other inputs exercise strict argument faults and comparator faults.

## Evidence

All 34 targeted tests passed without skips. The separate scalar suite
matched 35 Linux executions. The new suite covered 385 interpreter
comparisons, 24 malformed wires and a valid alternative rejected by
source binding. Sixteen instances are accepted and the seventeenth fails.
A 10,000-visit program succeeds at full fuel. A 10,001-visit program
faults with Limit after 10,000 visits.

The fixed native harness checks independent source-tree assembly, full
ELF and linked symbol bytes before execution, with a stack and register
probe on every call. The 16 programs at budgets 0 through 128, 9,999 and
10,000 yielded 2,096 matches including 1,036 successes, 735 Limit,
204 Division and 121 Overflow. Incantation, choose and strongest each
returned 250 in 9, 12 and 18 visits respectively. All 13,493 prior native
records and the 494 Body1 interpreter comparisons passed again.
Foreign hosts only perform static object checks.

## Remaining dependency

Arbitrary expressions in a generic declaration still fail the existing
parser. Supporting them directly requires retaining a checked parametric
body with field, construction and call constraints in the front end.
SourceBody1 does not infer missing grants or synthesize trait semantics.
It retains the flat native four-field limit, prior node, depth and
instance limits and the private scalar-root convention. No general
modules, recursive templates, dynamic dispatch, host effects, public
grammar, production API or default compiler changes.
