# Branch directly on a comparison in the bounded pair emitter

Base 9002eb48d4d4dcd445c2aec919aaefebfee62c45. Experimental
`compilePairBranch(source,'linux-x64')` only. See [the calendar
contract](README.md) for the pinned Argos adaptation, domain and notices.

A direct lt or eq test of an if has exactly one use. Keep both operand
visits in source order, with their checked exits, through cmp eax,ecx.
Signed jge uses SF=OF, the inverse of setl. jne uses ZF=0, the inverse of
sete. No instruction intervenes. Neither arm uses the discarded Boolean
as an input. The selected arm produces its own value from literals,
immutable slots or expressions over those values. Other Boolean uses,
including call returns, retain materialization. No expression is moved
between arms. The full expansion still charges the comparison and both
arms against 1024 visits, retains the 20-slot cap and starts from the
verified fallback. The private ABI, capability exclusions and default
encoder are unchanged.

## Reproduce on Linux x86-64

From this directory in a trusted checkout, with a permitted CPU in
place of 2 if needed, run

    taskset -c 2 node qualify.js branch
    taskset -c 2 node qualify.js branch-triage >pilot.csv
    taskset -c 2 node qualify.js branch-confirm >confirm.csv
    python3 stats.py confirm.csv

Fixed trusted cases only. Independent GNU assembly rewrites the original
symbolic listing after checking its suffix. ELF, mutations and linked
bytes checked before execution. Both direct and ABI probe results checked.
4,776 calendar rows per implementation including 3,752 edges against
UTC dates and interpreter. 153 new held-out rows for signed order,
equality, competing faults, lazy arms and unchanged Boolean consumers,
plus 801 division, 87 leaf and 17 fault/fuel cases including fallback.
Original leaf qualification reproduced its entire prior log.

Linked pairi32 dropped from 1,231 to 1,129 instructions and 4,561 to 4,289
bytes. 34 of 49 setcc/movzx/test sequences disappeared. Interpreter
profiles count 2,830/2,845 direct conditions for mixed, 3,484/3,506
crossing, 632/633 ignored and 2,752/3,048 exterior. Both versions still
have 380 static rsp references and 15 idiv sites. GCC and Rust have
407 and 589 bytes respectively, no rsp references and no corresponding
movzx sequences. C uses a month table and Rust a match. They implement
the same transition on validated dates where arithmetic and the visit
limit cannot fail. They do not implement unrestricted Runelle faults.

## Measurements

Linux 6.18.64 x86-64 VM, Xeon Platinum 8573C CPU 2, Node 24.22.3,
GCC 14.2.0 -O3, rustc 1.85.0 -O overflow-checks=yes panic=abort,
binutils 2.44. Same pinned input and controls for all rounds. Seeded
shuffle then reverse pairs. Each fresh batch times 256 passes over 256
runtime records with per-call checks and checksum. No outlier removal.
Raw [six-round pilot](branch-triage.csv) and [12-round confirmation](branch-confirm.csv).
Confirmation median (min–max) ns per call. Wins count candidate faster
than prior within round.

| Distribution | Prior | Candidate | GCC | Rust | Wins |
|---|---|---|---|---|---|
| Mixed | 11.309 (10.031–14.984) | 9.961 (8.201–11.450) | 3.546 (2.623–4.891) | 2.949 (2.689–19.379) | 11/12 |
| Crossing | 13.564 (12.093–17.171) | 11.600 (9.829–31.324) | 3.632 (3.052–7.873) | 3.153 (3.057–6.376) | 10/12 |
| Ignored-heavy | 3.386 (2.784–6.268) | 3.361 (2.718–67.374) | 1.635 (1.615–3.862) | 1.432 (1.404–3.051) | 6/12 |
| Exterior | 13.498 (12.242–41.466) | 12.818 (10.685–15.857) | 4.579 (3.658–7.255) | 3.392 (3.348–6.312) | 10/12 |

Median separately sampled spawn/ready/exit ms across 48 observations
each in column order were 1.834, 1.815, 1.813 and 2.055. No startup
or ignored-key improvement inferred. Mixed and crossing median time
fell 11.9% and 14.5%. Exterior was weaker at 5.0%. Controls remain
substantially faster. No application, cache or cross-host inference.
