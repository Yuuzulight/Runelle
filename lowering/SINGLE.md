# Single-evaluation lowering checkpoint

This topic imports the detached result API from Firefish commit
6f80b18a839c49405ae962dfb2dd6da5d0061f34. The [scalar reference](bridge.js)
remains unchanged. In CommonJS use
`const { compile } = require('./lowering/single')` with the same nonshared
Buffer or Uint8Array input as the reference.

The linked root is `return lower(tree())`. Runelle consumes the byte input,
constructs Parse, checks its negative fault before accessing the nodes and
folds valid postorder nodes into Code. One runResult call requests nominal
Output. No intermediate Parse crosses the host boundary. The bridge checks
the detached fault before accessing code. It copies already lowered fields
in [op,ty,imm,l,r,start,stop] order and passes the rows to the existing
adapter and verifier. Success yields {records,ir}. A negative diagnostic
yields only {fault}. Input and interpreter exceptions propagate as Fault
objects with detail.code. The reference wrapper instead throws plain errors
for invalid byte containers and lengths above 256.

The detached Output record, its Code array and null-prototype instruction
records are frozen. The reference-compatible rows and nested IR returned
by compile are fresh ordinary JS arrays. Revalidate after any mutation.

One producer shares 10000 expression units and 4096 collection slots
across the entire compiler evaluation. Detachment retains depth 8, 512
visits and 4096 compact JSON bytes. Three instructions require 27 visits
(Output, Code, three groups of one record and seven integers, and fault).
The grammar still accepts at most 32 bytes and 16 non-EOF tokens. The
byte-input container limit remains 256. No new aggregate types, expanded
grammar, native emission or self-build are part of this checkpoint.

## Guarded verification

Run these separately under fresh serial offline guards. The standard
compiler/verify.ps1 list also includes lowering/single.test.js. For a
focused Node-only replay use the last command alone. Check for the
single producer success message and a zero exit code. Each of the 13
diagnostic codes has an explicit expected byte span independent of the
reference bridge. The focused guarded replay passed all 13 codes and spans.

    node --permission --allow-fs-read=. collections.test.js
    node --permission --allow-fs-read=. result.test.js
    node --permission --allow-fs-read=. parser/parser.test.js
    node --permission --allow-fs-read=. lowering/lowering.test.js
    node --permission --allow-fs-read=. lowering/single.test.js

The standalone comparison instruments the real detach producer and counts
reference run calls. It expects one producer and zero scalar calls versus
8 scalar calls for a literal, 22 for addition or 1 for a diagnostic. It
checks exact records, IR, negative faults, invalid input, frozen shapes
and shared fuel. The earlier guarded run passed six successes and eight diagnostics with
exact parity. The linked source measured 6965 characters. For the 32-byte
addition fixture the identity repeat around lower(tree()) passed at 4349
extra steps and raised Limit at 4350. These counts include the wrapper.
