# EBIR1 private typed scan program

This is a bounded interpreter for the EB01 contract in README.md. It
adds a checked wire format and independent evaluation path to #151.
No source parser, CLI, production profile, native ABI or global fuel
setting changes. Only the test harness loads external source.

    const ir=require('./ir');
    const {pack}=require('./model');
    const program=ir.lower(2);
    const exec=ir.prepare(program,pack(null,'','AQID','AB=='));
    exec.run(8);   // Complete. Absent, empty, 3 bytes with prefix [1,2], Invalid
    exec.audit(7); // ScanLimit at slot 3 offset 3 plus seven read positions

## Validation and execution

Only canonical JSON strings of at most 512 code units are executable.
The wire is a closed array [version,cap,rows,terminator]. Version is
"EBIR1". Cap is an integer 0–24 fixed per program. There are exactly
eight definitions. The zero-based row index is its unique value ID.

| Row | Meaning |
|---|---|
| ["entry",id,"Entry",slot] | Bind a slot handle 0–3. Pure, no text access. |
| ["base64",id,"Item",ref,in,out] | Scan an earlier Entry. Consume token in and produce token out. |
| ["return","Outcome",4,ids] | Return all four Item IDs in effect order, restricted at execution to the actual count. |

Token numbers and value IDs have separate namespaces. At each scan
the referenced slot and input token must equal the number of previous
scans. The output token is its successor. Each projection is unique.
Four scans therefore require four distinct earlier Entry definitions.
A scan cannot borrow an Item, skip a slot, duplicate a scan, alias a
different slot or reset the budget. Projections can move ahead of scans.
There are 105 legal schedules, since appending each scan in slot order
allows 1, 3, 5 and 7 positions respectively for inserting its projection
before that scan. Every legal schedule is tested. Inactive slots advance the
static chain without a read or a returned item. Active absent slots
yield Absent. An exhausted scan exits immediately without a return row.

prepare verifies the full wire before touching the transport. Parsed
objects from verify cannot be supplied as executable programs. The
decoder uses intrinsic typed-array metadata, rejects shared, detached,
wrong-size or wrong-type storage and exclusively copies 528 bytes.
It checks the literal header, count and all lengths and trailing padding
without the reference model's DataView decoder. No external offset or
address is accepted. Each active span starts at the previous end, has
at most 128 units and ends at or before byte 528. A read of j below
that span's length uses exactly two in-range bytes. At most four slots
and 256 UTF-16 units are admitted.

run validates its explicit 0–256 scan budget after preparation. Each
call starts at zero spent. Only payload reads consume scan units.
audit additionally reports frozen pairs [slot,offset] for completed
semantic reads, including on ScanLimit, without payload or partial
results on failure. Transport validation does not count as a scan.
Budget exhaustion is checked before reading the next unit. A length
not divisible by four is invalid without reads. Padding is legal only
in the final two positions with no subsequent alphabet character.
The bit accumulator consumes six bits per digit, retains at most
seven bits between steps and emits at most one byte per digit.
For zero, one or two padding characters, the remaining bit counts
are 0, 2 or 4 respectively and all remaining bits must be zero. Thus
only canonical encodings succeed. K=0 still scans the tail. Valid
length equals three times the quartet count minus padding, at most
96. The frozen prefix contains exactly min(cap,length) bytes. Invalid
discards provisional bytes. No result stores a handle into the input.

## Checks

From the repository root with the same external source and toolchain
as README.md, run

    d=compiler/experimental/encoded-batch
    node --test modules.test.js compiler/experimental/bytes-frame-v1.test.js "$d/"*.test.js
    node "$d/normalization-controls.cjs" < /path/to/analysis-results.js
    node "$d/compare.cjs" < /path/to/analysis-results.js
    node compiler/experimental/chart-witness/run.js < /path/to/analysis-results.js

All 12 tests passed with no skips. The four new tests include 51
malformed wires, all 105 schedules at 11 budgets, snapshot mutation and
16,896 single-bit frame changes across four seeds. Both decoders rejected
12,562. The other 4,334 remained valid frames and matched at three
budgets. The independent lexical and Node round-trip oracle now also
checks the IR, including 12,336 scan-budget comparisons with ordered
traces and 2,425 prefix comparisons.

The unchanged source controls passed 26 checks and nine expected
rejections plus a successful 256-byte input. The IR matched #151 and
the pinned external normalizer on 1,471 batches with 5,684 entries
and 107 accepted charts. The unchanged #149 gate passed 502 complete
comparisons and 496 prefix records with 17 invalid controls.

The result is scoped to selected synthetic strings. It does not handle
application-scale input, URL selection, file policies or table output.
The existing scalar native result cannot directly represent a batch
of tagged prefixes or a scan fault position. A future native experiment
needs a private bounded result layout with canonical unused fields,
owned buffers, an independently verified calling convention and full
object and linked-code checks. No native EBIR1 execution, exhaustive
proof over all possible strings, full regression matrix or timing claim.
