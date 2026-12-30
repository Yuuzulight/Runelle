# Private scalar session boundary

This is a refusal and parity gate above #242 at
b7296ac76596274d19a9b04aa0be8d3bb046ab4f. It adds no module compilation,
persistent storage, runtime feature or integration with the CLI.

## Why the boundary matters

The [module linker](../../../runelle/modules.js) accepts explicit source
texts. It indexes up to 16 libraries by their declared module or domain
name. Each unit has an 8192-code-unit parser limit, with 32768 code units
across the entry and libraries. The resolver checks duplicates, missing
references, visibility, cycles, and unused units. These checks include
the supplied graph, even when only part of it contributes to a result.
The [CLI](../../../cli.js) has separate check-modules and run-modules
commands with a 32768-byte file read limit. Optional Bytes input belongs
to the interpreter. Profile trace and fuel settings and prelink target
flags are separate commands' settings.

The [private object API](../linux-x64.js) uses compilePairInline, a fixed
Linux x64 ELF/SysV pairi32 profile. [Scalar lowering](../../scalar.js)
uses [parseScalar](../../../runelle/pure.js) with a rejecting resolver.
Library headers, imports and themed access are refused before encoding.
The root witness binds two Int parameters and returns Int, with two
zero literals at the call. The private entry has 10000 fuel. No external
libraries, toolchain arguments, versions, ABI flags, optimization toggles
or source resolution participate in this API.

The distinction is observable with [the examples](../../../examples/modules).
Under the checked linker, the original main yields 41. Changing just
scoring's bonus yields 42. Changing only arithmetic's private helper
instead yields 24. A pair-shaped entry with the same imports yields
1, 2 and 4 respectively. Its entry function map assigns both imported
score and local key index 1. The private twice and imported scale are
absent from that map. Simply switching parsers would produce ambiguous
call targets and omit reachable bodies. A dependency digest alone cannot
make the native backend support the graph.

## Exact supported key

Session-local compiler instance + fixed compilePairInline profile + fixed
linux-x64 target + exact JS source string. No normalization, digest
collisions, options, mutable shared IR or cross-process reuse. Process
and loaded compiler lifetime are implicit. Discard the session and start
a fresh compiler process after a code, runtime or toolchain change. Live
module replacement and mutable compiler hooks are outside the contract.

At #242 JavaScript dropped extra arguments to both functions, even when
a caller supplied libraries or a different profile alongside an already
cached source. This draft requires exactly one argument at each boundary,
including refusal of extra undefined arguments. Supply only a plain,
same-realm array with 1..16 own string data slots and no other own keys
apart from length. Frozen arrays work. Accessors, proxies, inherited
slots and attached metadata are refused. No extra argument is consulted
and the validated input shape precedes cache lookup. These restrictions
are intentional changes to the opt-in API. The old getter-based reentry
test now checks that no accessor runs. The gate tests reentry separately
during an actual compiler miss.

Native module support would first need a verified, closed, globally
indexed call graph including private transitive callees and a validated
mapping of diagnostics and entry signatures. Validate the full bounded
graph before any future lookup. A future identity must distinguish
compiler and IR versions, ABI, target, checked semantics, options, exact
entry content and the complete supplied module graph including edges,
visibility and transitive contents. Keep input order when diagnostics
depend on it. Preserve refusal precedence, exact fuel, independent object
parity, generation rollback and immutable buffers. No graph key is
implemented here.

## Reproduction

From compiler/experimental/rebuild in the trusted checkout.

    node module-gate.js
    node test.js
    node isolation.js

The [gate](module-gate.js) uses only fixed sources and temporary CLI
fixtures. It checks 12 CLI outcomes, themed and reversed-order resolution,
eight linker failures and seven unsupported forms. It exercises 170
session refusals including extra parameters on hits and misses, graph
edits, config metadata and staged failures in 1/4/16 source batches.
294 rows match the standalone compiler byte for byte. Compiler call
counts verify exact whitespace misses, retained prior generations and
no publication of staged results. Existing tests add 1034 parity rows,
96 malformed placements and a 128 KiB pressure test with 14 of 16
recompiled. No emitted object is executed.

## Validation overhead only

Use a clean trusted sibling checkout named rebuild241 pinned to the
exact #242 SHA above. From the current repository root, if absent.

    git worktree add --detach ../rebuild241 b7296ac76596274d19a9b04aa0be8d3bb046ab4f
    cd compiler/experimental/rebuild
    taskset -c 2 node contract-study.js > /tmp/contract.csv
    python3 stats.py /tmp/contract.csv

[Six alternating pairs](contract.csv) on Linux 6.18.64 x86-64, Xeon
Platinum 8573C VM CPU 2, Node 24.22.3. Both arms use the same session
worker and first six confirmation sequences from [the prior study](README.md).
Here baseline means #242 with reuse enabled. Session means this stricter
boundary with the same reuse. All 996 measured outputs matched standalone
type and object digest. Peak RSS covers the worker through final hashing.
Worker timing includes process launch, the sequence and exit.

| Units | Unchanged ms, old / new | One edit ms, old / new | Worker ms, old / new | Peak MiB, old / new |
|---|---:|---:|---:|---:|
| 1 | .017 / .023 | 5.844 / 5.986 | 68.273 / 63.269 | 35.270 / 35.328 |
| 4 | .086 / .039 | 1.817 / 2.121 | 75.235 / 73.186 | 37.703 / 37.645 |
| 16 | .060 / .069 | 2.380 / 2.423 | 147.525 / 146.597 | 52.414 / 52.568 |

These are medians. The 16-unit one-edit MADs were 2.194 and 2.136 ms,
with only two faster pairs for the stricter API. Small hits can cost
more. No consistent speed or memory gain was established or pursued.
