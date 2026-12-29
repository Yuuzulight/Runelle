# Choose1 closed generic selection

Private experiment on #159 (432b8dbe932d1d7de6ba9882b9777734bc94bc68).
From a trusted Linux x64 checkout with Node, GNU binutils and cc, run

    node --test compiler/experimental/form-*.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

## Source to concrete calls

The existing parser checks a single type variable and the signature
(Bool,T,T) -> T. Its selector body tests parameter 0 and returns parameters
1 and 2 in either order. The parser specializes each explicit call in
source scope, caching a concrete function object by declaration and
concrete type. Those objects have no backend index. Declaration indices
also count templates, so reusing them after expansion could misroute an
ordinary call.

The opt-in form-ir.selectors profile assigns indices by function object
identity, in declaration order and then first instantiation order within
each template. Each instance becomes one ordinary concrete conditional
function. Direct calls require earlier targets. This includes instantiations
in dead branches and unused helpers. No cache survives across sources.
The parser rejects forward references, recursive selector bodies and
more than 16 templates or 16 total instances. At least one instance is
required. The combined helper limit remains 32 plus one scalar entry.

Choose1 adds a fourth wire element to the Forms1 structure. Each row
records function index, template name, nominal or scalar type and the
true-arm parameter number. The verifier checks ordering, uniqueness,
actual call references, signature, flag identity and both distinct arm
slots. These checks matter even when all three parameters are Bool.
Fresh source binding also catches a well-typed swap between declarations.
The original Forms1 profile continues to reject generic programs.

Calls still evaluate the flag and **both** arguments in order, even if
an argument will be discarded. The body charges one conditional visit,
one flag read and only the selected parameter read. No extra fuel is
charged for specialization. The exact #150 examples/system/choose.runelle
from 8599fe06dd256b8a1c2a31b0045cec81ea879a38 is hash checked. The
native result is 250 in 12 visits, including projection, call, flag,
two three-visit constructors and the three body visits.

## Native evidence

form-native.compileSelector uses the existing private Slots1 convention
and concrete encoder. Arguments retain their static nominal types and
owned 16-byte copies. A separate AST walk independently derives the
layout. The assembly oracle uses checked parser bodies and searches its
own concrete routine list by object identity. The harness validates the
entire emitted ELF against the independent assembly, checks linked symbol
size, bounds and bytes, and probes stack and preserved registers. Only
the fixed synthetic programs run. Foreign hosts perform structural checks
without executing generated Linux objects.

All 16 targeted tests passed. The 18 selector programs produced 321
interpreter comparisons including every tight cutoff on short programs
and a separate expanding call tree exhausting 10,000 visits. Controls
include both flags, Int and Bool, same-layout nominal forms, reversed
selectors, strict competing faults, exact instance limits, 17 malformed
wires and one well-typed source mismatch. Across budgets 0 through 128,
9,999 and 10,000 the new native records matched all 2,358 times, with
1,338 successes, 400 Limit, 374 Division and 246 Overflow.

The prior 26 programs retained all 3,406 native matches, 201 interpreter
comparisons, full exhaustion, 40 malformed wires and two source mismatches.
The separate Linux scalar command retained 35 matches. Default native
rejections remain UnsupportedData and UnsupportedGenerics.

The profile allows scalar-only selectors and flat Forms1 types. The
native limit stays four fields, with up to sixteen in the model. Identity
templates, trait dispatch, nested forms, modules, repetition, aggregate
entry results and external inputs are outside this experiment. No grammar,
public ABI, application or production compiler changes.
