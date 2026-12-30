# Runtime integer input boundary for static Linux module images

At [#353](https://github.com/Yuuzulight/Runelle/pull/353) the existing
static module profile has no compatible runtime input transport. This
review adds diagnostic tests only. From a trusted Linux x64 checkout
with Node 24 and GNU binutils run

```sh
node --test compiler/experimental/module-graph/input-boundary.test.js
node compiler/experimental/typed-slots/module-image-proof.js --linux-x64
```

## Smallest useful existing input

The [module interpreter](../../../MODULES.md) accepts an entry declaring
`input Bytes`. An existing byte operation gives an unsigned 0–255 value
of type Int. The test uses the same 15 libraries as 5-3-2-int with this
entry.

```runelle
program input Bytes
import Left.west
import Right.east
return add(sub(west(),east()),byte(input(),0))
```

In a separate CLI check, run-modules with --input and one synthetic byte
0, 15 or 255 returned -15, 0 or 240 respectively. The interpreter copies
a non-shared Uint8Array up to 256 bytes. An empty snapshot faults at the
first byte read. Missing, wrong-type and oversized inputs fail before
evaluation. A bare integer argument is not an input snapshot. No signed
integer wire format is inferred.

The original [5944-byte static example](STATIC_LINUX.md) was also run
in isolation with decimal process arguments 0, 15 and 255. All three
runs exited 0 with empty stderr and two identical observations of -15
and 9934 remaining. These were controls on the original closed program.
The dynamic entry above produces no executable. The unmodified full
replay checks all 33 programs, 66 builds and 66 native observations.

## Independent constraints

* [Module16](../typed-slots/index.js) uses the closed module parser.
  It refuses the entry with UnsupportedBytes. The separate Rust
  [Bytes V1](../../BYTES_V1_EXPERIMENT.md) parser refuses imports with
  UnsupportedModules. [ModuleInput1](../FORM_INPUT.md) uses a private
  by-value frame and its library audit rejects Seed with
  UnsupportedConstants. Its C probe supplies that frame externally.
  The [statistics trial](../../../tools/statistics/README.md) admits a
  pinned statistics program and uses a host to prepare its input.
* The [typed IR](../../../ir/validator.js) requires zero entry parameters.
  Its scalar instructions cannot read a snapshot. EDI in runelle_slots
  is the fuel budget. Substituting a value there would change execution
  limits. Parameters of earlier functions are internal call arguments.
* The [verified driver](../typed-slots/IMAGE.md) sets EDI to 10000 twice,
  checks the stack, writes 32 bytes and exits. It never loads argv or
  reads stdin. The whole-image check pins that behavior. Its three fault
  tags cover Overflow, Division and Limit only.

**Prerequisite.** A separately verified input-capable driver and compiler
contract must agree on ownership, input validation and failures, checked
scalar lowering, expression charges and fault order. Even the one-byte
example needs defined handling for missing, oversized and out-of-bounds
input without repurposing the existing fuel or result words. No source
substitution, new syscall, ABI or grammar is introduced here.
