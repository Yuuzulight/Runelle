# Body1 closed nominal expression templates

Experimental branch on #163 f5617f0d19da6b495015822978c4d23779d3f583.
Run from a trusted Linux x64 checkout with Node, cc and GNU binutils.

    node --test compiler/experimental/form-*.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js
    node compiler/experimental/linux-x64.test.js

## What the experiment proves

A single typed expression tree can supply several nominal function
bodies, with different static call targets, while preserving the existing
interpreter's exact visits and faults. The public parser still stores only
slots for generic declarations. It rejects a generic square function.
This experiment requires ordinary checked concrete functions as witnesses
for the whole closed program. No new generic source syntax is accepted.

The main test uses two distinct forms with power and ready fields. One
grant prefers the larger power and the other prefers the smaller. In the
ready branch the shared body calls the granted selector, projects power,
calls a checked scalar helper adding 12 divided by a scale, negates a
flag and constructs the requested form. Otherwise it returns the second
argument. With inputs 8 and 4 and scales 2 and 3 the two instantiations
produce 14 and 8. The scalar root subtracts them, returning 6 in 75 visits.
Further cases observe both flag values, skip division in the unchosen
branch and force competing errors. A second template squares a field.

## How to read the private wire

form-body.lower(source, count) selects the last count concrete helpers
before the root, default two. Each must be ordinary with a distinct flat
nominal first parameter. Only the first body supplies code. Its first
parameter type becomes the variable $ throughout the signature, result,
tree and field owners. Fixed Int and Bool types remain concrete. All
family bodies are replaced by null slots in the wire.

Body1 stores layouts, the remaining concrete program, Mono1 metadata,
one symbolic function and a finite list of requested types. The expander
takes only that wire. It requires identical ordered field names and scalar
types for the requested forms. Each substitution restores the exact
nominal type. The symbolic apply operand carries a checked template key.
Resolving it requires exactly one earlier instance for that key and type.
Mono1 verifies its signature and grant. Fixed calls may only target earlier
scalar helpers. Family calls, recursion, new instances during expansion,
forward edges and unknown operations fail closed.

Each emitted instance goes through concrete typing, arity, dependency,
height and operation checks. This is verification by exhaustive expansion
over the closed set. No claim is made for other substitutions. The program
must exactly match the independently lowered concrete source before
evaluation or encoding. A valid alternative body can pass expansion
and still fail that source check. The compiled instruction stream comes
from the expansion. The independent assembler walks the original checked
source trees.

The model allows 2–16 distinct requests, sharing the sixteen-instance
budget with prior specializations. The existing 32-helper, 64-height,
1,024-node and 65,536-character wire limits apply. Native calls use
Slots1 with at most four fields. The harness validates assembly, full
ELF and linked symbol bytes, checks ABI preservation and executes only
fixed fixtures. Foreign hosts perform static checks only.

## Evidence and remaining work

All 29 targeted tests and 35 direct scalar executions passed. The new
suite checked 494 interpreter comparisons, 30 malformed wires, a
well-typed source mismatch, a hand-built 16-instance wire and the shared
budget boundary. Eleven programs at budgets 0–128, 9,999 and 10,000
produced 1,441 matching Linux records, including 494 successes, 461 Limit,
210 Overflow and 276 Division. All 12,052 earlier native records matched.

Broader source support would require the front end to retain and check
a typed generic body with field and call constraints independently of
concrete witnesses. This experiment has one nominal variable and one
family per wire. No dynamic dispatch, host access, public grammar, ABI,
default compiler or application changes.
