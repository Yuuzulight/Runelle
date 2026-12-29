# Stage C — test-only guarded-byte compaction qualification

No production compiler, grammar, stable profile, runtime, decoder or
benchmark changes. Stage A records the bounded source trace; Stage B
independently checks the offline interval certificate. This experiment
may build a *separate* native candidate only after the exact source and
trace are tied to existing, independently compiled native stage2 and stage3
raw bytes from the pinned #86 compiler, and those bytes match.

The test harness captures a private immutable anchor containing exact
source, raw bytes and diagnostic events. Both compactor and correspondence
checker require that anchor, not merely a matching user-controlled digest.
The Stage A source/trace validator does not prove every literal encoding
against source; therefore this is deliberately **not** an external binary
certification API. The harness obtains the inputs by compiling trusted
repository fixtures with the two pinned native stages. Forging a certificate
digest for altered raw/trace cannot bypass the captured anchor. The
independent Stage B checker revalidates the exact trace and certificate,
CFG closure, guard IDs, source identity and candidate list.

## Bounded exact compaction

Decode only the concrete experimental scalar x64 subset. The fuel/depth
header, entry edge and exact status-3 overflow stub are required.
Cache-declaration save/move, complete cache-preserving service wrappers
(including explicit abort), bounded call-depth/fuel decrement+short skip+
abort, materialized and fused comparison/test groups are indivisible.
Register/aligned-frame operands and other scalar encodings are explicit
whitelists; unsupported, detached, truncated or malformed groups fail.
Every relative edge must target a decoded group boundary; overflow
edges target exactly the original shared trap, bounded short skip edges
target the exact end of their guard, other branches/calls cannot alias
the reserved header/trap.

Only approved retained JO rel32 groups (six bytes) are eligible for
omission, with exact certified semantic/PC identity and immediate
matching arithmetic predecessor. No edge may target a removed group.
Map every kept group start to the candidate start, copy to a separate
bounded buffer and remap only the recorded signed relative operand of
each kept group. Check signed rel8/rel32 range. No arithmetic, load/store,
effect, literal, register, cache spill, trap, depth/fuel instruction or
other nonrelative byte is rewritten; no speculative arm evaluation or
other optimization is performed. Original Buffer stays untouched.

A separate regex-driven decoder/correspondence checker independently
reconstructs the complete old/candidate group sequences and mapping.
It revalidates the captured anchor and Stage B certificate, exact removed
JO set/predecessors, candidate length, all nonrelative bytes and every
mapped relative branch/call/overflow target. Unsupported/cap/identity/
certificate/decode/relocation/candidate mismatch or no eligible guard
returns untouched raw fallback. No candidate is packaged/run absent both
complete validations. Altered raw/trace/candidate test inputs are inert,
never packaged or executed.

## Qualification

Compile both actual pinned native stages for a supported fixture; validate
the shared diagnostic trace; independently solve/check/compact both
stage outputs; require exact candidate raw and linked PE equality.
This establishes deterministic **separate candidate artifacts**, not
production compiler self-hosting of an optimizing path. Compare native
baseline output, status and stderr to candidate on the same inputs.
Generic checksum, zero/one/max/EOF, loop budget/exhaustion, signed later
MAX/MIN overflow, nested/multiple loops, conditional output order,
direct call relocation and a real non-EOF inherited write-only stdin
error are tested. The later overflow checks must remain; only the
independently safe counter decrement may disappear there.

Malformed certificate, foreign/missing anchor, forged raw immediate/
target or trace digest, output cap and candidate mutations of a valid
branch target, interior target, literal/unsupported byte, exact short
skip, extra instruction and retained overflow target must reject or
return byte-identical fallback. Existing Stage A raw/rejection parity
and Stage B proof controls remain.

There is no native compiler integration or performance claim. Until a
separate production-equivalent architecture is reviewed, the offline
candidate is a test artifact only. No timing rerun on workloads with
zero additional eligible hot guards.
