# Generation1 — commit one append after a successful repeat callback

Private experiment on #193, e048dea46cb4d2ccc4e56839708b7717f3fd7c45.
The measured baseline is #185, 4305c92c58974ae504245b48b45c0915206ded61.
The existing public compiler, interpreter, source, input contract and older
experimental entry points are unchanged.

## Why target this transition

Valgrind 3.24.0 Lackey traced the unchanged statistics program with the
ABI probe on the same Linux x64 host as the trials. Tracing was separate
from timing. On each 256-byte input the existing readNext body executed
36,864 instructions across 256 calls, including 6,144 aligned stack
vector loads and 2,048 stores. Its caller also spilled the entire
96-byte state before each iteration. For an append, the old collection
prefix is already in the right place in an owned seed copy.

| 256 ASCII nines | #193 | Generation1 |
| --- | ---: | ---: |
| Instructions | 92,918 | 80,356 |
| Aligned vector loads and stores on stack | 14,763 | 9,591 |
| readNext instructions | 36,864 | 24,576 |
| readNext vector loads and stores | 8,192 | 4,096 |
| Routine entries | 1,592 | 1,592 |
| Visit guards | 9,176 | 9,176 |
| Payload byte reads | 256 | 256 |

The binary ramp also removed 12,562 instructions and 5,172 vector
transfers. These are executed instruction counts. They do not measure
cache traffic or cycles. The trace includes the cost of the empty tail
iteration group. Other scalar field reads retain their previous code.

## Checked transaction

Only a statically exclusive repeat callback returning a two-field form
of the following existing shape qualifies. Names are illustrative.

    State(newHead, old.items.push(item))

The second field must be the direct second-field projection of parameter
zero in the very same nominal type. The first and appended expressions
can read the old state and perform other checked operations. All other
accepted shapes use #193's existing return convention. Ordinary calls
to the same callback, incompatible call roles and potentially clobbered
packed indices still fail the Borrow1 gate. No arbitrary origin, callback,
address, external destination or executable input is accepted.

1. Evaluate count and seed in source order. Check the count and spill
   a complete private seed once, including for zero iterations. A seed
   from an older binding is copied, so that binding remains available.
2. Hold one aligned 96-byte owner below the 16-byte count/index block.
   At a call, the owner is at RBP+16, its length at RBP+32 and the
   iteration index at RBP+116. The callee can read these bindings.
   Its scratch space lies below its own RBP. The two views cannot overlap.
3. Charge the constructor, evaluate the head, save it, and charge push,
   field and parameter separately. The field and parameter are
   total after source validation. Their value is the pinned tail. Evaluate
   the item before checking capacity or debiting the original length+1
   storage charge. On failure unwind to the wrapper and clear output.
4. On success the detached pair in XMM0 and XMM1 contains the new head
   and appended element. No borrowed address escapes. Only after return
   can the caller retire the old generation. Recheck the unsigned private
   length n against the declared capacity before writing anything. With
   n < capacity <= 16 the four-byte store at 20 + 4n ends at or before
   byte 84. It cannot touch the control block at 96. The canonical head
   block [0,16), length [16,20) and new lane are disjoint. No faulting
   language operation intervenes during commit. Prefix and padding stay
   unchanged. Increase the index only after commit.
5. By induction, each iteration sees the exact previous value. Exit
   reloads all six blocks into detached registers before releasing the
   owner. The conservative stack certificate continues to charge the
   omitted 80-byte push copy and the old index argument. The 624-byte
   root bound plus wrapper allowance is unchanged.

The wire matcher and separate checked-source traversal agree on the
old-state origin, element type, capacity, cursor and returned registers.
The independent assembler derives its own eligibility and offsets. The
native tests compare the entire ELF and linked symbol to assembled bytes,
reject mutations and run the ABI probe. New cases include a live seed
alias, zero and final lanes, reads of earlier items, a replaced collection,
item failure before capacity, head failure before item, and a storage
failure after consuming 4,088 of 4,096 units. The source/model tests
reconstruct each complete 96-byte generation from the original input.

## Same-host comparison

The [benchmark protocol](../stats-bench/README.md) uses the complete
unchanged statistics example and imports. Runtime inputs include text,
binary and digits at 0, 1, 15 and 16 bytes (small), 17, 35, 63 and 64
(middle), and 127, 128, 255 and 256 (large). The checked C and Rust
implementations are specific to the source and this valid input domain.
Each campaign compares 36 inputs at 16 budgets to the original interpreter
and checked IR, including 468 Limit outcomes. Complete 80-byte outputs
agree across 1,728 #185/C/Rust records plus 576 #193 and 576 Generation1
records. The paired harness pins both prior object digests. No trace,
compile time, link time or process startup enters a timing sample.

Every group and boundary interleaves all five implementations in
pseudorandom order on CPU 2 of the same cloud AMD EPYC 9V74 host.
Prepared calls include the private probe and formatting. Full calls
also prepare and validate the frame and copy, validate and consume the
result. Quick rounds showed 13.61% median paired time savings for large
full calls against #185 (6/7) and 15.49% against #193 (5/7). That
motivated one 12-round confirmation with three times as many calls per
sample. JSON records include tool versions, corpus, object hashes and
host. CSV labels direct and borrow refer to #185 and #193 respectively.

Confirmation medians are ns per input. Percentages are medians of
within-round time savings, calculated before taking medians. The last
two columns include the number of faster pairs out of 12.

| Input | Boundary | #185 | #193 | Generation1 | C | Rust | vs #185 | vs #193 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Small | Prepared | 471.1 | 427.0 | 461.5 | 160.7 | 168.2 | 0.35% (6) | −3.36% (6) |
| Small | Full | 659.1 | 713.1 | 603.0 | 363.6 | 333.4 | 0.69% (7) | 8.32% (8) |
| Middle | Prepared | 2482.7 | 2051.0 | 2137.7 | 308.7 | 267.4 | 12.35% (11) | 2.48% (7) |
| Middle | Full | 2287.5 | 2316.5 | 2035.8 | 501.1 | 391.2 | 12.75% (8) | 7.40% (7) |
| Large | Prepared | 8165.7 | 8553.7 | 8561.8 | 758.3 | 698.4 | 4.13% (7) | 0.78% (6) |
| Large | Full | 8851.6 | 9603.5 | 7412.1 | 919.0 | 859.6 | 11.00% (10) | 17.77% (10) |

The strongest repeated signal is the large full boundary. Results on
this shared host vary substantially. Large full-call time ratios against
#185 ranged from 0.57 to 1.18. Small full calls showed little change
against #185. Large prepared calls split evenly against #193. Separate
samples can put the full median below the prepared median, so differences
between columns or boundaries cannot isolate a cost. On large full calls
the median paired Generation1 time remained 8.48 times C and 8.89 times
Rust. Keep this path experimental. The qualified pattern covers one
direct append and leaves general record replacement, multi-append and
ordinary call forwarding to the previous backend.

## Reproduction

From compiler/experimental, with the benchmark tools, Valgrind Lackey
and an allowed CPU, run the following in a disposable output directory.
Set RUSTC or VALGRIND for local installations when needed.

    node --test form-generation.test.js form-native.test.js
    python3 stats-generation/report.py
    here=$PWD
    cd "$(mktemp -d)"
    node "$here/stats-cost/trace.js" --borrow
    node "$here/stats-cost/trace.js" --generation
    taskset -c 2 node "$here/stats-bench/run.js" --generation
    taskset -c 2 node "$here/stats-bench/run.js" --generation --confirm
    cp "$here/stats-generation/report.py" .
    python3 report.py
