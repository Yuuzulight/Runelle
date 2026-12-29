# Forward1 — read-only aggregate arguments across an ordinary call

Private Linux x64 experiment on #196, 2752a4bb4318ce0d7678e11205b57b16843576fd.
Keep Generation1 as the statistics baseline. The new profile reduces
copies when a helper receives an existing immutable parameter. It showed
a repeatable full-call benefit on the synthetic meter. The unchanged
statistics program showed no consistent timing benefit.

## Which copies can be removed?

In statistics, collect calls combine with old Stats and a computed Values
collection. The old 16-byte record is a direct parameter. The collection
requires an independent owner. Charging the original parameter visit and
letting combine read the existing Stats avoids one vector load and store
per block. That is only 34 transfers across 17 calls on 256 bytes.

The separate [two-rate meter](../form-forward-cases.js) uses the same
input bound and ModuleText1 grammar. Input length determines the number
of intervals. The first two bytes set alternating rates, defaulting to
zero for missing positions. An imported pure function selects the band.
The expected charge is the first rate times ceil(n/2) plus the second
times floor(n/2). Each tick passes a 96-byte record to update and
returns a replacement. The record stays live across a call to period
before update begins. Neither the source names nor the rate rule occur
in the compiler.

Valgrind 3.24.0 Lackey on 256 ASCII nines, outside all timing runs,
counted the following dynamic operations. Transfers count aligned stack
vector loads and stores. They do not measure cache traffic.

| Program | Profile | Instructions | Transfers | Entries | Fuel checks | Byte reads |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Statistics | #196 | 80,356 | 9,591 | 1,592 | 9,176 | 256 |
| Statistics | Forward1 | 80,288 | 9,557 | 1,592 | 9,176 | 256 |
| Meter | #196 | 55,434 | 13,356 | 772 | 5,408 | 2 |
| Meter | Forward1 | 51,850 | 10,284 | 772 | 5,408 | 2 |

For the meter, tick loses exactly six loads and six stores per iteration.
Trace files also cover empty input and a binary ramp.

## Proof and scope

* The caller's entire body must be one ordinary call. Its target must
  have one static incoming use and a constructor body. Count uses in
  unselected branches and unreachable routines too. A target therefore
  cannot itself be a forwarding caller. A caller has its original
  incoming layout, either ordinary or the checked repeat ABI. Other
  callback conventions remain excluded.
* Only a direct parameter of a declared aggregate type can borrow.
  The original nominal binding, type, width and argument position must
  agree. A visit still checks fuel and charges exactly once in argument
  order. A read of a valid parameter is total. No computed argument
  is skipped. Remaining arguments evaluate and spill from left to right.
  Their calls, branches, input reads and faults all precede callee entry.
* With the callee's RBP as origin, the linkage header occupies [0,16).
  Let D be 16 plus the sum of retained widths. Retained arguments occupy
  [16,D) in reverse argument order. The caller's RBP is at D and its
  linkage header occupies [D,D+16). A forwarded argument starts at D
  plus its positive incoming offset. This is at least D+16. The checked
  width fits entirely inside that incoming owner. In a repeat callback
  only argument zero can qualify, starting at D+16. The index and count
  block lies outside the borrowed region.
* For statistics D=96 and old Stats starts at 144. For the meter D=32
  and Meter occupies [48,144). All blocks are 16-byte aligned. The
  compiler retains the #196 conservative peak certificate by charging
  omitted widths in its logical depth while emitting no spill or drop
  for them. No caller scratch slot exists at this root call before the
  first argument. Nested calls return at balanced depth. No register
  containing a borrowed address must survive a helper call.
* The caller and owner stay active until return. Two arguments may
  name the same immutable slot. Callee spills stay below its frame,
  and the new parameter accesses are loads only. Constructors still
  return all fields in detached vectors before the caller retires
  anything. A fault unwinds the wrapper without publishing a record.
  In particular, forwarding an argument never licenses an in-place
  replacement of its fields.
* The wire planner is checked against a separately resolved source
  graph and independently reconstructed stack blocks. The source
  assembler performs its own eligibility and displacement derivation.
  Native tests verify complete ELF and linked bytes, register and stack
  preservation, input immutability, canonical outputs and spent fuel.
  Controls include same-owner aliases, shifted ordinary arguments,
  collections, replacement with a fresh tail, division before a bad
  index, overflow, bounds, malformed plans and 1,113 fuel comparisons.
  Computed arguments and a second incoming site reproduce #196 bytes
  on the fallback fixtures.

General replacement remains by value. Reusing the original destination
would require proving the last read through every alias, including
arguments evaluated later, and staging all potentially faulting field
expressions before publishing any writes. Non-root calls would also need
a verified outstanding-spill map. Multiple origins would need compatible
frame layouts or separate checked entry points. None are assumed here.

## Same-host evidence

Both baseline objects were independently rebuilt from an untouched
archive of #196 and matched the recorded hashes. Each campaign checks
36 buffers at 16 budgets for two sources and two compilers (2,304
native output records) against the model, plus full-budget interpreter
results. The private single-implementation host runs one linked program
at a time. Timings use the large group only, with text, binary and digit
buffers of 127, 128, 255 and 256 bytes. Each pair uses equal counts,
randomized order and verified checksums. Prepared calls include the ABI
probe and formatting. Full calls add frame preparation, validation,
output copying, checking and consumption. Compilation, process startup
and tracing are outside the timers. No timing from a previous host or
campaign enters a pair.

On CPU 2 of one AMD EPYC 9V74 VM the seven quick pairs showed 10.46%
median full-call savings on the meter (5/7). Statistics lost 4.73%
(2/7 wins). This prompted one confirmation with three times the calls
per sample. Confirmation medians are ns per input, and paired savings
are the median of 1 − Forward1 / Generation1 within each round.
Marginal medians can differ in direction from the paired statistic.

| Program | Boundary | #196 | Forward1 | Paired savings | Wins |
| --- | --- | ---: | ---: | ---: | ---: |
| Meter | Prepared | 4358.1 | 4417.7 | 5.20% | 7/12 |
| Meter | Full | 4693.3 | 4162.4 | 13.75% | 11/12 |
| Statistics | Prepared | 8572.3 | 7882.1 | 8.71% | 9/12 |
| Statistics | Full | 6997.8 | 6850.4 | −8.87% | 5/12 |

Full-call ratios ranged from 0.77 to 1.01 on the meter and 0.57 to
1.45 on statistics. The meter result applies to this synthetic source
and boundary. It cannot establish a general speedup or isolate cycles
saved by a particular instruction.

Run from compiler/experimental, with GNU build tools, Valgrind and an
allowed CPU. The archived JSON includes tool versions and source,
corpus and object digests.

    node --test form-forward.test.js form-native.test.js
    python3 stats-forward/report.py
    here=$PWD
    cd "$(mktemp -d)"
    node "$here/stats-cost/trace.js" --generation
    node "$here/stats-cost/trace.js" --forward
    node "$here/stats-cost/trace.js" --meter --generation
    node "$here/stats-cost/trace.js" --meter --forward
    taskset -c 2 node "$here/stats-forward/run.js"
    taskset -c 2 node "$here/stats-forward/run.js" --confirm
    cp "$here/stats-forward/report.py" .
    python3 report.py
