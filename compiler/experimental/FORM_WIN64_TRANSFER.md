# Passing a statistics Sample by value on Windows x64

The [projection experiment](FORM_WIN64.md) passed its [Windows job](https://github.com/Yuuzulight/Runelle/actions/runs/52531932963/job/162527338753)
at `f386d90d1718d46b4bfe8092192d2f1d4319c484`, tree
`9d8aa4d2147ae28f56e6528c72cc23459f433006`. Its documentation-only
successor #197 is `03e2487b9a789c89eccfd8427565042d1c2dd49a`, tree
`1508108c6c4176933413b31df8b5d7a7ac5b9037`. The transfer tests pin
the ordered hash of all 20 original COFF objects.

Run from the repository root on a trusted checkout with Node 22 or later.
The native probe needs the x64 MSVC tools and SDK described in the
projection guide.

    node cli.js inspect compiler/experimental/form-win64-value.runelle
    node cli.js invoke compiler/experimental/form-win64-value.runelle
    node --test --test-reporter=tap compiler/experimental/form-win64.test.js

The first two commands exercise the interpreter and print OK and 7.
The fixture has the same Sample declaration and value function as
[digits.runelle](../../examples/statistics/digits.runelle). The test
checks both lines verbatim and uses the identical source for the native
probe. This is one direct call with code 55 and index 0. The enclosing
collection map, input and text code remain outside Windows support.

On Linux x64 with GNU tools, run the same 28 fixed programs against the
existing #183 backend with independent GNU assembly and linked-byte checks.

    node --test --test-name-pattern='Linux Forms1 and Windows transfer' compiler/experimental/form-native.test.js

## Limits and calling convention

Only the experimental compileTransfer entry accepts the new shape. The
source and canonical Forms1 wire must match. The root tail-calls a single
local routine with a flat constructor and an Int index. The routine returns
a checked subtraction of an Int field minus either an Int literal or the
index. The projection entry still rejects these programs. Wider operands,
nested calls, callbacks through collections and other profiles are refused.

The private calling convention follows Win64 register placement for a
four- or eight-byte integer aggregate of one or two 32-bit lanes. No
public struct ABI is introduced. ECX or RCX owns the value, EDX holds
the index and R8D holds the budget. Before the fixed internal tail jump
the constructor slot is cleared. The recipient stores a fresh copy for
the probe and computes from registers. No pointer, borrowed slot, extra
stack frame, imported routine or caller-supplied code is involved. RSP,
the return address and the last eight bytes of home space stay intact.
The packed result and ABI canaries follow the projection experiment.

The root call and construction consume two visits. Fields and the second
argument are evaluated in order, even when the routine ignores its index.
The body charges four visits before checked subtraction. For Sample(55)
and index zero a budget of seven yields Limit and eight yields 7. Cases
include unused arguments that fault, earlier constructor failures, both
signed overflow directions, Bool padding and high-lane extraction.

## Evidence

[Windows x64 job 162530288702](https://github.com/Yuuzulight/Runelle/actions/runs/52532784391/job/162530288702)
tested `3ab1878ff766528bc2ea46cfc712f2bfcfbe8ecb`, tree
`250ccb5910167f6b20e27cabb198b23f1864ee35`. All 15 tests passed with
zero skips. The CLI printed OK and 7 for Sample and OK and 250 for
Catalyst. The probe verified 28 transfers (1,176 records) and the
original 20 projections (840 records), each against independent ML64
bytes, linked PE bytes, original source evaluation and slot checks.

The Linux x64 run recorded 3,668 results for these same 28 sources,
including 232 Limit, 1,108 Overflow, 376 Division and 1,952 success
records. The original fixed Forms1 suite and the complete statistics
source test also passed on Linux. No full Windows statistics, macOS,
installation or release qualification is implied.
