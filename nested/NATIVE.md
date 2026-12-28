# Native harness compatibility

This topic contains interpreter and IR source only. Existing flat harnesses
can keep importing lowering/single.js without changing their row limits.
For an isolated native follow-up, use nested/bridge.js compile(bytes) and
check for a negative fault before any object emission. Pass its verified
ir directly to PR 9 object(ir). Keep the checked Int const and add opcodes
and one parameterless entry. Preserve nested child order and source spans
in the diagnostic records. Do not pass five rows to the flat adapter.

The native harness must accept up to five records, test both nesting
directions and compare executable results to the interpreter. Test malformed
input with zero emission attempts. Check fuel separately from the compiler
producer budget. The generated expression has three literals and two adds
at most, so this grammar cannot demonstrate runtime integer overflow.
No native execution, object equivalence or self-build is claimed.
