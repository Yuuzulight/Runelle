# Comparison results in the bootstrap compiler

The first pair in results.json isolates overlap/reject/system/result.runelle
from its valid Int neighbor. Expectations use native process status and hex
stdout. These cases do not change the historical overlap matrix.

Cell 60 carries Int (0), a form (1..32) or Bool (63). Only eq and lt
produce Bool. The emitted comparison still computes 0 or 1. A direct root
can return either scalar. It returns the bit as native status. Typed Int
arguments, form payloads and non-entry Int art results require Int.
Field access requires a form. Statement if and while retain Int truthiness
alongside Bool, including the direct-root pick(x) local fixture.

The bootstrap source uses comparisons as operands of add, band and put.
Native main units retain numeric conversion for builtin operands and may
return a comparison as main status (cases.json and strict.json). Cell 72
marks main during declaration parsing. Cell 71 records a comparison used
as a numeric builtin operand anywhere in the unit. Since the final entry
style is unknown while compiling earlier arts, a direct root checks this
flag after parsing its own expression and before any blob output.

This compatibility rule permits conversion through a numeric builtin in a
native helper. A call to main still has its declared Int status type.
Bool is reserved as a type name. Bool declarations, literals, value if
and general Bool parameters are outside this patch. Keep scalar() for
Int local initializers and clear cell 60 on Int local loads.
