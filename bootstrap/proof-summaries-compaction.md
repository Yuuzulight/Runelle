# Test-only anchored v2 summary compaction

This diagnostic extends the separate Stage C exercise to the independently
validated prior-art proof version 2. It is not the production compiler,
runtime, standard dialect, or a benchmark. The original v1 entry points
continue to accept only v1 certificates. V2 compaction and its separate
layout checker accept only v2 certificates with the private pinned native
stage2/stage3 source/bytes/trace anchor and independent normal-return proof.

The same exact scalar instruction grouping and strict relocation rules apply
in both paths. Only verified retained six-byte JO guards are omitted.
No other non-relative instruction bytes, services, fuel checks, call
boundaries, cache wrappers, first-fault order, or capabilities may change.
Any invalid hash, trace, proof, certificate version, control destination,
instruction group, unsupported byte, cap or missing anchor yields original
bytes unchanged. No altered candidate or malformed mutation is executed.

Qualification packages only candidate raw bytes that passed the independent
summary and correspondence checks, with byte-identical candidate raw/PE
from both ordinary native compiler stages. It differentially runs selected
generic fixtures and exact unchanged source snapshots from the benchmark
branch commit 6f0c83a7d1e46c561f4d38c6814fbeaa41936495; every snapshot's Git
blob SHA is independently checked before compilation. The fixed recurrence,
branch and RGB565 workloads are included for correctness only, with
independent arithmetic oracles, bounded runtime-input counts, EOF,
truncated/trailing/oversized input, and no recorded execution timings.
Separate generic tests cover signed MAX/MIN later overflow, fuel exhaustion,
non-EOF inherited read error and the prior output, explicit abort and unknown
call fallback, exact entry/call relocation, and effectful selected branch.
The expected two hot guards each in recurrence/branch and zero hot guards
in RGB565 are asserted from exact source span and retained JO identities,
not assumed from instruction count or benchmark behavior.

V2 remains test-only. No performance assertion, production compiler
integration or stable language change is made.
