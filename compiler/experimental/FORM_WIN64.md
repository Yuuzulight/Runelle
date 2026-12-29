# Windows x64 flat Forms projection

This private experiment starts at #183, commit
`0d304e9e9bf838bd79e940ebb80715051eded983`. Run from a trusted checkout
root with Node 22 or later. Windows x64 needs Visual Studio x64 build tools
including ML64, LINK and an installed Windows SDK. The existing tool
discovery helper also accepts RUNELLE_LINK and RUNELLE_KERNEL32.

    node cli.js inspect compiler/experimental/form-win64-catalyst.runelle
    node cli.js invoke compiler/experimental/form-win64-catalyst.runelle
    node --test --test-reporter=tap compiler/experimental/form-win64.test.js

The CLI interpreter prints OK and 250. The last command checks the same
Catalyst projection as the Linux fixed Forms1 test. On Windows x64 it also
assembles, links and invokes the checked fixture set. Other hosts check the
encoder, model and rejection rules only. A successful native run reports
20 projections and 840 records.

## Why a separate leaf

The #183 native path emits ELF, takes its budget in EDI and returns a
signed or fault word in RAX with visits in RDX. Its private SysV stack
slots and direct calls have no Windows home area or Windows unwind
metadata. The statistics path also uses collection carriers, owned input,
callbacks and a multi-register text result. Changing the object header
alone would violate the calling convention.

The experiment adds one private object encoder. It accepts a verified
Forms1 root field projection of a single flat constructor with one to
four Int or Bool fields. Values are literals or one checked Int add,
subtract, multiply or divide of two literals. Fresh lowering, the canonical
wire and the AST-derived Slots1 plan must agree, including the nominal
type and every lane. Even fields following a known fault must pass the
shape check. No other profile, callback, function, nested form, module,
byte input, collection, loop, statistics or text compilation is enabled.
The existing native and scalar entry points retain their prior refusals.

## Private ABI and fault order

The leaf reads ECX from a trusted caller (budget 0 through 10000).
It makes no calls, does not adjust RSP, and uses only volatile registers.
The first 16 bytes of the 32-byte Windows home area at entry RSP+8
hold four little-endian lanes, initially zero. The next eight bytes
assemble the success result. The last eight bytes stay untouched.
RAX bits 0–31 carry the result or zero on failure, bits 32–47 carry
visits and bits 48–63 carry 0 for success or 1, 2, 3 for Overflow,
Division and Limit. This keeps INT_MIN distinct from fault values.

Projection and construction cost two visits. A literal costs one and a
binary field costs three. Its operands are total literals, so a single
budget test immediately before each field can charge the whole field.
An insufficient budget returns Limit with the entire budget spent.
Arithmetic checks occur before storing the lane, including for fields
outside the projection. Division by zero and INT_MIN divided by -1 are
classified before IDIV. The first failing field stops all later work.

Only the closed test harness executes code. The single RX COFF section
has no relocations or imports. Before execution the harness compares it
byte for byte with an independent ML64 assembly from fixture data, checks
the mapped symbol in the linked PE and rejects byte mutations. The caller
exercises 21 budgets with clean and dirty upper argument halves, verifies
the stack and nonvolatile GPR and XMM registers, and returns all four
lanes including zero padding. Each record must match the BigInt field
model and the original source-bound Forms1 evaluator.

## Recorded checks

[Windows x64 job 162527338753](https://github.com/Yuuzulight/Runelle/actions/runs/52531932963/job/162527338753)
tested `f386d90d1718d46b4bfe8092192d2f1d4319c484`. All 14 tests passed
with zero skips. The CLI printed OK and 250 and the native probe verified
840 records. The separate Linux check ran the fixed Forms1 suite and
complete statistics source test (3,406 and 3,055 records respectively).
This draft has no Windows statistics execution or macOS native evidence.
