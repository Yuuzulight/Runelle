# Stage 6 scoped cleanup and interpolation

## A single scoped buffer owner

[owned.runelle](../examples/stage6/ergonomics/owned.runelle) uses an
ordinary string literal or a fresh allocation with a `u64` length.

```runelle
using bytes = "AB" {
  using copy = r6_alloc(bytes.len()) {
    for i in 0u64..copy.len() { copy[i] = bytes[i] }
    return copy[1]
  }
}
```

Declare the runtime functions you use with their exact source signatures.
The drop always requires `extern fn r6_free(h:Handle)->i64`. Allocation
and length require `extern fn r6_alloc(n:u64)->Handle` and
`extern fn r6_len(h:Handle)->u64` respectively. Use a fresh local name.
`using` is contextual, so calls to a function named `using` still work.

The owner exposes only checked byte projections, byte stores and
`.len()`. It cannot be passed, copied into a record, captured, rebound,
cast, explicitly freed, tethered or returned. A byte or length can be
copied out. An [owned closure factory](STAGE6_BOUND_METHODS.md#returning-an-owned-closure)
can take ownership via an explicit final `move` in a nested `using`.
This rule applies to the scoped binding only. Ordinary
Handle locals retain the previous explicit lifetime and alias rules.

Register one release after acquiring each buffer. Inner defers run
before that buffer drops and earlier defers run afterwards. A failed
`?` during allocation size evaluation releases only previous owners.
Loop exits dispose of owners inside the iteration and keep surrounding
owners live. Fatal process termination never runs these cleanups.

## Moving and borrowing scoped buffers

[transfer.runelle](../examples/stage6/ergonomics/transfer.runelle) uses
the same two operations on a one-field buffer record. For an ordinary
scoped buffer, write

```runelle
using source = "ab" {
  using view = borrow(source) {
    geis view[1] == source[1]
  }
  source[1] = 99
  using sink = move(source) {
    geis sink[1] == 99
  }
  // The buffer has been released. Neither name is available here.
}
```

* A shared borrow permits byte reads and length queries through both
  names. Nested borrows keep all views read-only until their respective
  scopes end. The last borrow restores the owner's write permission.
* A move consumes the source permanently. Use it as a direct statement
  inside the owning block, while the owner's release is still the top
  cleanup. A pending inner defer, branch, loop or borrow between owner
  and move is rejected. You can acquire and move a fresh owner inside
  a loop. Chained moves transfer the same release to the last owner.
* Both operations take a bare scoped name and preserve its full nominal
  type. Neither allocates, copies buffer data nor creates an extra drop.
  Returning, propagating an error with `?`, breaking or continuing still
  follows the [cleanup rules](#a-single-scoped-buffer-owner). A successor
  runs its own defers before releasing the buffer. Ordinary Handle
  values cannot be promoted into either contract.
* The names `borrow` and `move` are contextual in a `using` initializer.
  Ordinary calls keep their meaning. A record type with the same name
  takes precedence in that initializer.

These are compile-time checks. Within the existing eight-cell local
entry, slot 5 stores the registered cleanup depth in its low ten bits
(the stack holds 768 entries). For fresh acquisitions the upper bits
hold the direct enclosing owner ID plus one, or zero when absent.
Slot 6 tracks exclusive, shared, consumed or consumed together with
the parent. Slot 7 distinguishes
buffer bindings from ordinary locals and scoped receivers. No new
arena range, runtime field or public ABI is involved.

Run `node tests/stage6-transfer.js <compiler> <runtime.o>` on Linux x64.

## Scoped buffer records

A private record declared directly in this source with one or two
fields, all of type `Handle`, can own fresh buffers for one lexical block.

```runelle
struct Packet { data:Handle }
struct Payload { bytes:Handle }

using p = Packet { data:"abc" } {
  using q = Payload { bytes:r6_alloc(p.data.len()) } {
    q.bytes[0] = p.data[1]
    geis q.bytes[0] == 98
  }
}
```

For two fields, separate the initializers with a comma. Give each field
exactly once, in either order. For fresh acquisitions, use an ordinary
literal or a direct `r6_alloc` call for each field. For existing owners,
use [two explicit moves](#combining-independent-owners). The compiler evaluates initializers
in written order, registering a release immediately after each succeeds.
The binding becomes visible only after both acquisitions. If the second
size expression exits via `?`, the first buffer is released. Normal exits
release in reverse acquisition order, after any inner defers.

```runelle
struct Copy { input:Handle, output:Handle }

using pair = Copy { output:r6_alloc(1u64), input:"abc" } {
  pair.output[0] = pair.input[1]
  using view = borrow(pair) { geis view.output[0] == 98 }
  using sink = move(pair) { geis sink.input.len() == 3u64 }
}
```

Move and borrow apply to the entire record. A borrow prevents writes
through either name to either field. A move transfers both releases.
An [owned closure factory](STAGE6_BOUND_METHODS.md#returning-an-owned-closure)
can consume this entire record as its final argument and borrow both
fields read-only during calls. An unnamed adjacent compiler local holds the second field's register.
Both fields share the named binding's access state. No field can be
moved individually, copied out as a handle, captured, passed, explicitly
freed or returned. Only checked byte reads, stores and `.len()` are
available. A record exported by the current unit, a mixed or nested
record, or a record with more than two fields remains ineligible.
Ordinary records retain their existing by-value semantics.

On Linux x64, run `node tests/stage6-owned-records.js <compiler> <runtime.o>`
and `node tests/stage6-owned-pairs.js <compiler> <runtime.o>` to check
ownership, partial acquisition, early exits and nominal field access.

## Combining independent owners

Two separately acquired scalar buffers can become one nominal record.
[Joined channels](../examples/stage6/ergonomics/modules/joined.runelle)
uses the `Stereo` declaration imported from `meter`. Run the
[separate compilation example](#importing-a-buffer-record) below with
`joined.runelle` in place of `readings.runelle`. Both print `397`.

```runelle
using left = "AB" {
  using right = "CD" {
    using raw = Stereo { right:move(right), left:move(left) } {
      using read = reader(move(raw)) {
        r6_print_i64(read(0) + read(1))
      }
    }
  }
}
```

Acquire the inner buffer directly in the outer owner's block. Transfer
both directly in the inner owner's block. The two distinct names must
be exclusive and hold the top two releases. A completed shared borrow
is fine. An intervening branch, loop, active borrow or pending defer
prevents the transfer. A loop may contain the entire sequence.

Each field takes one bare `move(name)`. Both names become unavailable
together, including after the new block. Mixing a fresh initializer
with a move, splitting a record, using ordinary Handle locals and
moving the same buffer twice are rejected. Field names determine
placement. The compiler reuses both original release registrations, so
release order stays the reverse of acquisition, independent of field
order. No buffer is copied or reallocated by the transfer.

If the outer release occupied slot N, the inner occupied N+1. The
record and any successor now unwind to N. The inner block also ends
at N because its enclosing release was consumed. This keeps later
defers in that block from resurrecting the outer release. Structured
errors before the transfer release only the acquired prefix. Fatal
traps still terminate without unwinding.

Run `node tests/stage6-owner-composition.js <compiler> <runtime.o>` on
Linux x64 to check nominal identity, rejection cases and release order
through a test-only linker wrapper around the real `r6_free`.

## Importing a buffer record

[Meter](../examples/stage6/ergonomics/modules/meter.runelle) exports a
two-field `Stereo` declaration and a scalar function.
[Readings](../examples/stage6/ergonomics/modules/readings.runelle) says
`import meter` before its factory, constructs the buffers in a local
`using` block and consumes both with `reader(move(raw))`. The closure
passes only checked byte values to the separately compiled function.
The example prints `397` and checks for zero remaining handles.

From the repository root on Linux x64, set `rc6` to the self-hosted compiler
and `runtime` to its Stage 6 runtime object. Run

```sh
set -eu
src=examples/stage6/ergonomics/modules
out=$(mktemp -d)
"$rc6" "$src/meter.runelle" --lib --emit-rmi "$out/meter.rmi" -o "$out/meter.o"
"$rc6" "$src/readings.runelle" --import-rmi "$out/meter.rmi" -o "$out/readings.o"
cc -no-pie "$out/readings.o" "$out/meter.o" "$runtime" -Wl,-z,noexecstack -o "$out/readings"
"$out/readings"
```

Supply the matching `--import-rmi` file and declare the module in the
source before using its type. Both are required for scoped ownership.
The compiler checks the RMI1 header, payload checksum, module name,
ABI line and terminator. The checksum detects stale edits. Use trusted
interfaces and matching object files from the same build. The checksum
does not authenticate a provider or identify its implementation.

The unqualified record name must resolve uniquely across loaded
interfaces. Two providers of the same name are ambiguous in either
order. Two different names with identical fields remain distinct.
The imported record must have one or two distinct `Handle` fields.
The client acquires fresh buffers in initializer order, moves the
whole record, borrows it read-only during calls and releases it in
reverse acquisition order on structured exit.

The client does not re-export imported declarations. A library can keep
this ownership local and export an ordinary scalar wrapper. RMI1 still
has no transfer contract for passing live owners, destructors or closure
environments between modules. General imported functions keep their
existing flattened parameter convention.

## Cleanup on a lexical exit

[scoped-cleanup.runelle](../examples/stage6/ergonomics/scoped-cleanup.runelle)
allocates a byte buffer, registers its release, pins it and validates a
value. An early error from `validate(b)?` releases the pin before freeing
the buffer. Success uses the same order.

```runelle
let buf = r6_alloc(1u64)
defer r6_free(buf)
tether buf as p, n {
  let value = validate(b)?
  return Read::Ok(value + i64(n))
}
```

* `defer cleanup(value)` evaluates the argument once when control reaches
  the statement. Registration occurs after successful argument evaluation.
  Reassigning a local later leaves this saved value unchanged. A copied
  Handle refers to the same allocation. Release it once and avoid returning
  it or using it after the block. The compiler does not infer ownership.
* Use a named, directly declared function taking one exact-type `i32`,
  `i64`, `u64`, `Bool` or `Handle` parameter, or a source-defined
  nullary function such as `defer done()`. The return type must be
  `i64` (discarded) or omitted. An imported flattened RMI signature,
  an indirect call, a block and a multi-argument call are unsupported.
  Existing functions named `defer` can still be called as `defer(x)`.
* Cleanup runs in reverse registration order, interleaved with lexical
  tether exits and service restoration. A normal exit ends the current
  block. A loop exit via `break` or `continue` ends only scopes inside
  the nearest loop. Each iteration registers fresh values. An explicit
  return evaluates its value first. A propagated enum error via `?` also
  exits the function, running all active cleanups.
* Fatal traps such as a failed contract, out-of-bounds access or checked
  overflow terminate the process. They do not unwind. A trap during
  cleanup terminates it too. Use a returned enum for recoverable errors.
* At most 768 cleanup entries may be active, including pins and individual
  service overrides. Each exit emits its own cleanup sequence within the
  existing IR, register and 4,096-call limits. Explicit cleanup disables
  automatic region conversion for that function.

## Interpolating local values

[interpolation.runelle](../examples/stage6/ergonomics/interpolation.runelle)
formats `f"{{queue}} items={count} ready={ready}"`. The `f` must touch the
opening quote. Ordinary literals retain their bytes, including braces.
Use doubled braces for literal braces in a formatted string.

The template evaluates up to eight substitutions from left to right.
A hole accepts one to eight local names (including parameters) separated
by arithmetic operators. For example, `f"due={base + units * price - credit}"`
multiplies `units` by `price`, adds that product to `base`, then subtracts
`credit`. The operators `*`, `/` and `%` bind more tightly than `+` and
`-`. Operators of equal precedence group left to right. ASCII spaces
are allowed around operators, but not adjacent to the braces.

Every arithmetic operand must have the same integer type. A lone Boolean
name remains valid. Each occurrence counts toward the eight-name limit,
even for repeated names. One name may contain at most 512 bytes.
Bind literals, calls, field accesses and parenthesized or longer expressions
to local names first.

Each term evaluates eagerly, and a completed addition or subtraction
runs before the next term. Signed overflow, zero divisors and signed
minimum divided or reduced modulo negative one trap with exit 3. For
example, `{max+one-one}` still traps when the first sum overflows.
Unsigned arithmetic wraps. All arithmetic runs before allocation of the
hidden template handle.

Values render in decimal for `i32`, `i64`, `u64`
or as `true` and `false` for `Bool`. Invalid names, unpaired braces,
unsupported types and templates
over 4,096 decoded bytes fail at compile time. The closure capture scanner
uses the same decoded hole parser as the emitter. For example,
`let show = || -> str { f"count={count} {{units}}" }` captures the
current value of `count` directly. Ordinary strings and doubled braces
create no captures. Each distinct captured name uses one capture slot,
even when several terms or holes refer to it.

Link the matching Stage 6 vheap runtime. Its private format helpers consume
the hidden literal handle and return one owned string. Templates with
zero through four substitutions keep the existing `r6_fmt4` call. Five
through eight use `r6_fmt8` and require the updated runtime. No format bytes
are treated as a C format string. Release the returned handle like any
other string, for example with `defer r6_free(line)`.

## Reproduce

On Linux x64 run `node --test tests/stage6c-lang-parity.test.js` from the
repository root. This builds the compiler from source, compares rc6_2.o
with rc6_3.o, exercises all fifteen passes and checks repeated emission on
four targets. The foreign object checks are static. To run just the
scope cases use `node tests/stage6-cleanup.js <rc6_3> <runtime.o>`.

Run `node tests/stage6-format.js <rc6_3> <runtime.o>` to check the eight-slot limits, captured values and malformed templates.

Run `node tests/stage6-format-expr.js <rc6_3> <runtime.o>` on Linux x64 for arithmetic, capture, rejection and pre-allocation trap checks.
