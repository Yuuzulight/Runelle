# Experimental offline normal-return summaries (v2)

This test-only proof experiment extends the independently validated Stage B
sidecar, not the production compiler and not Stage C. The original v1 solver
and checker remain the default; Stage C's v1 checker rejects v2 certificates.
No new executable is produced from v2, and no timing is claimed.

## Verification boundary

Only actual native stage2 and stage3 identical raw output of the exact pinned
compiler source, plus separately captured and independently validated trace
records, are accepted by the v2 checker through the private native anchor.
Every derived summary is keyed by the source/trace art ID and actual native
entry PC. Stage A validates every call's ID and compiled destination.
The solver processes each art in definition order, starts parameters at
full signed Int32, and considers prior completed normal-return summaries
only. The independent checker reconstructs each art CFG and verifies all
reachable initial, branch, normal and loop-back edges. It derives the result
from all reachable normal-return expression evaluations using independent
BigInt endpoint evaluation, and compares that interval to the certificate
before making it available to later arts. Art count (32), nodes (512 total)
and transfers (10000 total) are bounded; caps produce zero eligibility.

Self-recursive or no-normal-return arts publish full uncertainty. Unknown
parameters and unknown call results remain full signed Int32; calls always
invalidate the caller's mutable interval facts, retain every argument and
effect, and never imply termination. Explicit abort only terminates its
verified normal CFG edge; it is not a caller termination assumption.
All existing loop and arithmetic guard semantics remain in native code.

The eight generic fixture programs test interval-fed loop induction, signed
normal branch join, parameters, recursive unknown, explicit abort, caller
mutable invalidation, distinct art/local identities and actual overflow.
No v2 certificate may authorize compaction yet. The generic byte/word
fixture is eligible for three arithmetic proof records; independent native
qualification executes the unchanged checked program only, never a
compacted v2 program. Malformed certificates/anchors/raw/events, caps and
missing traces are inert controls.

All benchmark performance remains unchanged at this milestone. Separate
native proof qualification of exact representative workload sources is
needed before even considering v2 compaction or timing.
