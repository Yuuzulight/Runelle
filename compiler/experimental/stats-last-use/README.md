# LastUse1 — replacing a scalar field after the last borrow

Private experimental Linux x64 profile on #199,
7b6b05d666f622e7de8c8bd5284d72e0a6616433. Statistics retains #196,
2752a4bb4318ce0d7678e11205b57b16843576fd, as its measured baseline.
The existing compiler entry points, public ABI, grammar and defaults
are unchanged.

## Eligibility and last use

The operation applies to an owned repeat state with a scalar head and
an unchanged collection tail. The body can construct the state directly
or make one root call to a single-use constructor helper. For example,
`State(expression, old.items)` can qualify. The implementation uses
checked ModuleText1 node kinds, ordinal fields and concrete identities.
No fixture names, source hashes or measured values select the operation.

1. Borrow1 checks the closed call graph, nominal signatures, immutable
   sources, bounded transfers and absence of competing ordinary uses of
   the callback. Forward1 checks any helper's frame displacements and
   unique use. The callback receives its state at parameter zero. Every
   helper formal bound directly to that same parameter is an alias.
   Another same-type argument may hold an entirely different value.
2. The wire pass enumerates uses by function, argument path, alias index
   and projected field or forwarding edge. It includes later arguments
   and both arms of every conditional. Every old-state occurrence must
   be a projection or a direct binding on that one edge. Projected values
   are ordinary detached values. Other whole-state uses, including an
   extra call that could pass a record on, conservatively disqualify
   the edge. The final collection expression must project field one of
   a proved alias, with no computation or substitution.
3. The source audit independently reconstructs incoming uses, aliases,
   expression paths, final projection and commit region from resolved
   parser objects. The planner and checker require exact canonical
   agreement. The independent source assembler also checks closure
   without consuming the wire certificate. The emitted object is compared
   with its assembled reference before executing any trusted fixture.
4. The safe last-use boundary is successful return to the repeat owner.
   No commit is attempted at a syntactically last read. Every dynamic
   read is within argument evaluation or the constructor, and all its
   containing frames have returned by that boundary. On each path the
   source visits the call arguments in order, charges the constructor,
   evaluates the complete selected head expression, then charges both
   the tail field and its parameter separately. An exhausted final
   charge still faults. The original head, collection and padding stay
   intact through every possible failure. A fault goes straight to the
   existing wrapper with its original spent count and cleared payload.

## Physical contract

The count and seed are still evaluated before the count check. The
owner takes a private 96-byte aligned seed copy. A seed borrowed elsewhere
therefore survives even when an older caller reads it after the loop.
The iteration index is at owner RSP+100, the count at +96. The callback
can read the owner at RBP+16. An optional helper reaches the same owner
through a checked Forward1 displacement. Scratch and linkage regions
stay disjoint. The original conservative stack certificate retains the
omitted spill widths.

For this closed return path only, the constructor stages a canonical
detached first field in XMM0. The optional forwarding call returns
without modifying it. No reference or partial aggregate is available
to ordinary callers. After the callback returns, the owner stores
exactly [0,16) and advances the index. The old generation is then
retired. The tail [16,96) is already exactly the requested value.
Inductively this represents the same immutable record as fresh
construction on every iteration. At loop exit, including zero trips,
all six vectors are detached before releasing the owner.

A new collection, a tail from another instance, an indirect origin,
shared helper or unproved escape uses the existing backend. The new rule
does not support arbitrary in-place replacement. That would require a
proof for each changed region and a way to stage all potentially failing
computations before any overlapping write. There are no user pointers,
new host operations or changes to copy budgets.

## Controls and dynamic evidence

The two-rate meter exercises a forwarded return. The new threshold
counter reads every input byte, branches on whether it exceeds 127
and updates a record directly. The alias control passes the same state
twice, reads it in a later argument and through different aliases on
both arms, then takes the tail from the second alias. Other fixtures
retain an original seed across the loop, distinguish a different
same-type owner, attempt a whole-record escape, or hit bounds, overflow,
division, negative count, tight fuel and the 10,000-visit limit.

Valgrind 3.24.0 Lackey traced fixed validated binaries separately from
timing. Counts below use 256 ASCII nines. Transfers count aligned stack
vector loads and stores. They are instruction counts, not cache traffic.

| Program | Version | Instructions | Transfers | Entries | Visit guards | Byte reads |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Meter | #199 | 51,850 | 10,284 | 772 | 5,408 | 2 |
| Meter | LastUse1 | 44,952 | 6,968 | 772 | 5,408 | 2 |
| Threshold | #199 | 42,164 | 9,496 | 514 | 4,364 | 256 |
| Threshold | LastUse1 | 35,266 | 6,180 | 514 | 4,364 | 256 |

Both eligible programs eliminate 3,316 transfers on each 256-byte trace.
On empty input the seed spill and exit reload add 12 transfers in each
eligible program. Small-input timings were not measured.
The complete statistics source uses an append and a two-scalar
update. Neither qualifies. Its candidate object is byte-identical to
#199. The 34 fewer transfers against #196 come from prior forwarding.

## Same-host measurements

Each campaign validates 36 synthetic buffers per program at 16 fuel
budgets through both compilers (3,456 complete native records). The
full-budget interpreter checks the source, and the checked model supplies
fault and spent records. The native qualification suite separately
checks source cutoffs, ABI canaries, immutable frames, object mutations,
exact independent assembly, ELF layout and linked symbol bytes. Both
#199 comparison objects were rebuilt from its untouched archive and
their hashes pinned. The statistics baseline is pinned to #196.

Only the large group is timed, with text, binary and digit inputs of
127, 128, 255 and 256 bytes. CPU 2, AMD EPYC 9V74 cloud VM, Node 24.22.3,
GCC 14.2 and binutils 2.44. Within each round the program, boundary and
implementation order are shuffled. Prepared calls include formatting
and the ABI probe. Full calls also prepare and validate the frame and
copy, validate and consume the output. Build, startup and tracing are
excluded. Seven quick pairs gave median full-call savings of 33.53% on
the meter, −7.96% on the threshold counter and −4.47% on statistics.
Prepared calls on the threshold counter saved 27.20% in the quick trial.

The 12 confirmation pairs used three times as many calls per sample.
Times are marginal medians in ns per input. Savings are medians of
1 − candidate / baseline within pairs. Wins count faster candidate pairs.

| Program | Boundary | Baseline | Candidate | Paired savings | Wins |
| --- | --- | ---: | ---: | ---: | ---: |
| Meter | Prepared | 3878.7 | 3296.2 | 16.70% | 11/12 |
| Meter | Full | 3848.0 | 3449.7 | 15.66% | 11/12 |
| Threshold | Prepared | 3383.7 | 2624.8 | 25.29% | 10/12 |
| Threshold | Full | 3162.5 | 2594.7 | 18.67% | 10/12 |
| Statistics | Prepared | 7628.1 | 7746.2 | −3.16% | 5/12 |
| Statistics | Full | 7452.3 | 7372.4 | 1.82% | 7/12 |

Full-call ratios ranged from 0.58 to 1.27 on the meter and 0.56 to
1.37 on the threshold counter. The quick and confirmation full-call
results disagree on the threshold counter. This is one noisy shared
host. No statistics speedup or general application gain is established.

## Reproduce

Run from compiler/experimental. Choose an allowed CPU. Keep new
artifacts in a separate directory. VALGRIND can point to a local
installation.

    node --test form-last-use.test.js form-native.test.js
    python3 stats-last-use/audit.py
    python3 stats-forward/report.py stats-last-use
    here=$PWD
    cd "$(mktemp -d)"
    node "$here/stats-cost/trace.js" --generation
    node "$here/stats-cost/trace.js" --last-use
    for source in --meter --scan
    do
      node "$here/stats-cost/trace.js" "$source" --forward
      node "$here/stats-cost/trace.js" "$source" --last-use
    done
    taskset -c 2 node "$here/stats-forward/run.js" --last-use
    taskset -c 2 node "$here/stats-forward/run.js" --last-use --confirm
    python3 "$here/stats-forward/report.py" .
