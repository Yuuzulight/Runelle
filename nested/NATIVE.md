# Native harness compatibility

This topic contains interpreter and IR source only. Existing flat harnesses
can keep importing lowering/single.js without changing their row limits.
For an isolated native follow-up, use nested/bridge.js compile(bytes) and
check for a negative fault before any object emission. Pass its verified
ir directly to PR 9 object(ir). Keep the Int const, add and sub opcodes
and one parameterless entry. Preserve nested child order and source spans
in the diagnostic records. Use the nested adapter for subtraction and five-row input.

The native harness must accept up to five records, test both nesting
directions and compare executable results to the interpreter. Test malformed
input with zero emission attempts. Check fuel separately from the compiler
producer budget. The generated expression has three literals and two calls
at most, so this grammar cannot demonstrate runtime integer overflow.
No native execution, object equivalence or self-build is claimed.

Runelle emits opcode 12 for subtraction. The nested adapter maps this to
the existing verified sub operation, with the left operand first. A compiler
fault appears in the fault field and prevents emission. A valid signed
result may itself be negative. Test sub(add(1,2),9) = -6 and
sub(1,add(2,9)) = -10, then distinguish sub(sub(1,2),9) = -10 from
sub(1,sub(2,9)) = 8. Compare exact records as well as execution outcomes.

Native linking and execution require a separate checkout with the backend
and a cleared verification window. This frontend still needs the JS
interpreter, trusted source linkage, IR adapter and verifier. It has no
signed literal syntax or general expression nesting.
