# Private bounded byte leaf proof

Base #288 dcb958a66f968f84afa7c7f7924cb63a376a5055. From a trusted checkout
on Linux x86-64 with Node 24.22.3, GCC 14.2 and GNU binutils 2.44, run

    node cli.js check scan.runelle
    node cli.js run scan.runelle digits.txt
    node bytes.test.js
    node compiler/experimental/scan-leaf/qualify.js

The ordinary CLI still interprets the source and gives 5. Only the last
command runs the isolated native proof. It accepts no source, object or
file arguments. The source is the original [scanner](../../../scan.runelle)
with normalized SHA-256
`aa356f52d1186c221d343b444d410c3d9496eea3bbbed9893625977c7feb91bc`.
Its ELF object is 2,660 bytes including 2,180 bytes of code, SHA-256
`3d80710b2599fb85bd27ef4696debe252fe2c8cda773b2b571a96148bf0d1ad9`.

## What runs

The private compile(source, 'linux-x64') consumes the existing pure parser's
typed tree. It checks all functions and both branches before expansion.
The scanner's repeat, digit predicate, lazy branches, construction,
projection, classification and match are all lowered. No source names,
classifier constants or scanner logic are built into code generation.
Even after the first non-digit the remaining repeat steps run and consume
fuel. The independent prefix oracle is used only to check results.

The leaf inlines at most eight functions with at most two parameters,
depth 48 and 256 expanded expression visits at compile time. It supports
an Int result, direct length and byte on input(), Int/Bool scalar leaves,
checked add/sub/mul, lt/eq, if, calls, Int or two-Int state repeat,
and local construction/projection of two-Int structs. Enums have at most
eight alternatives with zero or one such pair as payload. At most two data
definitions. Match arms bind the selected payload only. Local word vectors
are compiler-private, with no record layout shared with other functions.
There are no native calls or pointers in the source language. Modules,
contracts, division, collections, escaping Bytes, nested records, strings,
generics and general aggregate ABIs remain outside this proof.
The unchanged scalar compiler still refuses this source with UnsupportedBytes.

## Private SysV interface and invariants

The harness makes a non-shared snapshot from internal Uint8Array storage.
Missing, detached, shared, wrong-kind and oversized inputs are rejected.
The trusted host calls read256 with a 260-byte by-value struct, uint32
length followed by 256 octets. No address, handle, callback or capability
is accepted. Truncated records are refused. After a fixed 3072-byte stack
reservation the length is at rsp+3080, followed by data at rsp+3084.
Length above 256 faults before evaluation. Every load of a byte checks
its zero-extended 32-bit index against length using unsigned comparison,
also excluding every negative signed index. The largest accessed offset
is 3339. Only aligned locals at offsets 0 through 3068 are written.
Each loop stages the full new state before updating the old words.

RAX returns a sign-extended Int32 or positive 2147483648 through 2147483652
for Overflow, Limit, Bounds, InputLimit or impossible invalid tag, in order.
RDX returns charged visits. Every node checks the 10000 budget before
charging one visit, including input and parameter nodes. Repeat checks its
count after both arguments and executes the body once per index. Only the
chosen conditional/match arm is visited. A count outside 0..10000 faults.
All exits restore the frame. The test probe checks nonvolatile registers,
stack restoration and the entire outgoing snapshot after the call.

## Evidence and limits

GNU as independently encodes the instruction list. The harness checks
every object field, the absence of relocations and exact linked bytes
before execution, with negative mutation tests. This encoding check
shares the lowering plan. The pure interpreter, separate profiler and
scanner-specific value/fuel oracle independently test semantics.

The unchanged 769 cases cover lengths 0..256, a first non-digit at each
possible position in a sliced view, and each possible first byte. The
oracle counts eight initial visits, 24 per accepted byte, 16 or 18 at
the first rejected byte, six for each later step and 7/14/18 for empty,
digits or other classification and match. All matched. Sixteen additional
programs on five views cover signed bounds, overflow order, exact and
exhausted fuel, dead arms, field swaps and byte accumulation. All 849
valid-length cases and 34 malformed lengths passed through both callers.

This is a correctness gate. The C host only marshals and probes results.
No C or Rust scanner control was timed. A comparable trial would need
the same snapshot boundary, charged visits, lazy reads, fault order and
remaining loop steps, with snapshot cost distinguished from execution.
