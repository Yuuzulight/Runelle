# Mapping literal samples on Windows x64

This private experiment takes the Sample, Samples, Values and value
declarations directly from [digits.runelle](../../examples/statistics/digits.runelle).
It supplies three samples at the point immediately after the filter.
The callback subtracts 48 from each code. Codes 55, 51 and 57 yield
7, 3 and 9. Reading index 1 returns 3 after 25 visits.

From the root of a trusted checkout with Node 22 or later, run

    node cli.js inspect compiler/experimental/form-win64-map.runelle
    node cli.js invoke compiler/experimental/form-win64-map.runelle
    node --test --test-reporter=tap compiler/experimental/form-win64.test.js

The CLI exercises the interpreter and prints OK and 3. The last command
runs the native probe on x64 Windows with MSVC and the SDK described in
[the projection guide](FORM_WIN64.md). On Linux x64 use the reference
suite with its GNU toolchain to exercise the same 26 sources natively.

    node --test --test-reporter=tap --test-name-pattern="Linux Sixteen1 and Windows bounded map" compiler/experimental/form-native.test.js

## Representation and lifetime

Only compileBoundedMap with an explicit windows-x64 target accepts this
shape. The existing Sixteen1 verifier binds the exact wire to the source
and derives the slot layout. Both collections require capacity 16 with
four-byte elements. The compiler proves a literal push chain of length
zero through three and refuses longer inputs. Its maximum copy charge
is six pushed elements plus three mapped elements.

The receiver never escapes. Each unrolled callback sees its own immediate
code and zero-based index. Only checked subtraction of a literal or that
index from the sole Int field is supported. There are no nested calls,
pointers or imports in the leaf. It uses the existing caller home space
with a four-byte length followed by three four-byte lanes. These are
the first 16 bytes of the Values layout. The probe checks every byte,
then zero-extends the observation for the full slot decoder. This compact
prefix is private and cannot be passed as an 80-byte collection.

The terminal, map and empty constructor cost three visits together.
Each push with constructor and literal costs three more. These steps
are total except for fuel exhaustion. Each callback costs four visits
before its overflow check. Only successful subtraction commits a lane
and increments length. The terminal size reads this length. A literal
index costs one extra visit after all callbacks and must compare below
the committed length as an unsigned integer before the indexed load.
An overflow in the last element therefore precedes even an invalid index.

## Evidence and limits

The [transfer guide](FORM_WIN64_TRANSFER.md) records the exact #197
history. The [#198 job](https://github.com/Yuuzulight/Runelle/actions/runs/52532784391/job/162530288702)
tested `3ab1878ff766528bc2ea46cfc712f2bfcfbe8ecb`, tree
`250ccb5910167f6b20e27cabb198b23f1864ee35`. Its documentation-only
successor `66b7f53d587ed2bb17cecea3259fc375d36190c4`, tree
`78c53222ae481889e0a46405bfdf2f00a40c9a92`, is the base here.
Ordered SHA-256 tests preserve the prior 20 projection and 28 transfer
objects. The Linux x64 reference matched 3,406 records for the new sources.

The [Windows job](https://github.com/Yuuzulight/Runelle/actions/runs/52534010616/job/162534468175)
tested `ff2c7e77bb567d5cdf060f84a92c330927265b3c`, tree
`704d8fd431973fb6bddd16597293507c732ca393`. All 21 tests passed
with zero skips. Each fixed object matched the independent ML64 witness
and the linked PE code before execution. The 26 maps produced 1,612
native records with budgets 0 through 26, 127, 128, 9999 and 10000,
each with clean and dirty upper RCX bits. The caller checked stack,
canaries and preserved registers. Results matched the source model and
the independent visit and lane oracle. The previous transfers produced
1,176 records and projections produced 840.

Windows support here excludes dynamic inputs, general callbacks, filter,
repeat, full-width collection passing, text output and the complete
statistics program. The default compiler, CLI and installed package
remain unchanged.
