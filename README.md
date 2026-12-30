# Runelle
A programming language for bounded, typed workflows and local applications. Developed by Mashiron Labs.

## Released baseline and supported profiles

The public **v1.0.0** release points to commit
`fc568f752a98d31c1ed78c643219c28623324f89`. The repository contains several
separate execution profiles, not one compiler that accepts the entire language.
See [Supported profiles and targets](SUPPORTED_PROFILES.md) for the current
release-bound support matrix, exact qualification evidence, command forms and
limitations. [Integration staging](INTEGRATION_STAGING.md) tracks proposed
post-1.0 work separately; open draft PRs are not released capabilities.

## Getting started (standalone interpreter)

With Node 22.23.4, from this directory, no install or application required:

    node --permission --allow-fs-read=. foundation.test.js
    node cli.js check example.runelle
    node cli.js run example.runelle

Expect OK and Hello, Runelle! The demo grants only read against a fixed string.

### Check this source copy

Run `node cli.js doctor` or `node cli.js doctor --format=json` on this
draft to inspect command requirements without running any tools. After
source installation use `runelle-cli doctor`. This command is absent from
the v1.0.0 release. It reports the current Node host, interpreter files,
the checkout formatter, host-specific scalar commands, pinned statistics and
the separate `node compiler/verify-pure.js` Rust/Wasm verification script.
No automatic backend fallback occurs. Choose `run` or `run-modules` explicitly
for interpreted execution.

A successful report exits zero even when a profile is unavailable. In JSON
inspect `result.profiles[].status`. An unsupported host, missing or unreadable
entry files, an invalid setting or a tool outside the observed search paths
appear as `unsupported-host`, `missing-files`, `invalid-configuration` or
`tool-not-observed`. The `files-present` status covers selected files only.
A `candidate` can be a Rust proxy. Neither status confirms a working toolchain,
a complete installation or compatibility with a particular program.

The command checks file metadata for absolute search directories, the
scalar Rust override where applicable and fixed Linux statistics tools in source mode.
It prints no environment values, performs no MSVC discovery or target
installation and does not test linkers, SDKs or Wasm targets. Limited file
permissions can hide tools. Windows scalar `native` uses COFF. Linux x64 and
macOS scalar `native` and `build` use Rust on this draft.

### Released scalar commands

For the closed Int/Bool scalar subset, macOS supports `node cli.js build sum.runelle ./sum-app` and `node cli.js native sum.runelle` via Rust. Windows x64 supports `node cli.js native sum.runelle` via direct COFF/MSVC (explicit linker/SDK paths may be required). Linux has no direct `build`/`native` CLI on the released revision; the Rust/Wasm verification paths are separate. See [supported profiles](SUPPORTED_PROFILES.md) for toolchain prerequisites.
For embedding see runelle/index.d.ts. Bind trusted callbacks and explicitly
authorize each operation. Host.Read<Snapshot>, Host.Read<Text>,
Host.Transform<Compare> and Host.Notify<Completion> grant snapshot, read,
compare and cue respectively. Legacy grant names remain syntax aliases;
the legacy snapshot still requires the Folio backend marker. Hosts must
validate targets and consent themselves. There are no bundled integrations.

Source is capped at 8192 UTF-16 units. The interpreter caps elapsed time
at 10 seconds, live UTF-8 reservations at 2 MiB, calls at 16 and comparison
tokens at 512. These are logical limits, not process isolation. Hosts must
honor cancellation and report usage honestly. Await drained after cancellation
before reuse. A stuck host can hold the runner indefinitely.

## Provenance and compiler boundary

Adapted from Yuuzulight's Runelle sources in Mana revision
dff0a1458a3fa89458016d2f6925e26d66f49031 (core `check.js`, `index.js`, and
`index.d.ts`). Repository files are authored by Yuuzulight / Mashiron Labs;
see `MIGRATION_AND_VERSIONING.md` for the documented versioning and licensing policy.
The published tag alone does not change that policy.
Tests and demonstration are standalone. Only local modules and Node
built-ins are required.

Phase 2 imports `check(source)` and `Fault` from `runelle/check.js`.
The checked steps, result, required operations and budget fields retain
their original meanings. The additional `legacyPage` flag identifies the
backend check. Compare against `createRunner` from `runelle/index.js`.
The pure interpreter, scalar Rust/Wasm emitter, direct Windows x64 scalar
emitter, macOS Rust-backed CLI, host-job emitter, and native bootstrap are
separate profiles. The v1.0.0 CI run passed the scoped Linux, Windows and both
macOS lanes (Intel is advisory); the Windows bootstrap replay was skipped in
that run. See [the exact support matrix](SUPPORTED_PROFILES.md) rather than
inferring native target support from a successful Node or Rust parity test.

### Windows x64 native scalar CLI

With Node 22, the Visual Studio x64 C++ build tools (Community, Professional,
Enterprise or Build Tools) and Windows SDK installed, open PowerShell from
this directory and run:

    node cli.js native sum.runelle

Expect `10`. This path compiles and runs a supported scalar program through
the Windows x64 MSVC linker. Runelle discovers the toolchain via Visual Studio
Installer's `vswhere` and standard installation roots. For custom toolchains,
you can set `RUNELLE_LINK` and `RUNELLE_KERNEL32` to the absolute paths of the
x64 linker and matching Windows SDK import library. The scalar native CLI is
distinct from the interpreter, Rust/Wasm backend and platform self-hosting
bootstrap; it does not yet support every language feature.

### Checkout formatting and installed statistics

Use `node cli.js format --help` for [checkout formatting](tools/format/README.md).
The formatter prints by default. Only explicit `--write` replaces the selected file.
Installed statistics prefixes omit the formatter. Their doctor command reports
the [statistics layout](tools/statistics/README.md) as `source` or `prelinked`
on supported hosts. Source mode needs local build tools. Prelinked packages
need no build tools at runtime. Doctor infers the layout from the presence
of the image or its companion source helper and checks for both if either
is present. A damaged or mixed tree can mislead metadata inspection.
Only the actual native command enforces image integrity.

See the [offline library check and removal guide](tools/offline-libraries/README.md)
for the CPU tensor and WAV examples and the contents of each prefix.

### Experimental Windows x64 statistics CLI

This draft adds a [native statistics command](examples/statistics/README.md#experimental-windows-x64-checkout-command)
for the exact digit statistics example and its two libraries. The existing
`run-modules` interpreter and scalar `native` command are unchanged.

### Experimental Linux x64 statistics CLI

The [Linux statistics command](examples/statistics/README.md#experimental-linux-x64-checkout-command)
provides a separate source invocation for the same pinned program
with GNU binutils. It leaves the portable interpreter as the default.

## Roadmap

See [issue 1](https://github.com/Yuuzulight/Runelle/issues/1) and
`SPEC_1_0.md` / `COMPATIBILITY_1_0.md` for the historical phase plan and specification. The phase labels below are
historical, not a release chronology or a claim that every listed item shipped:
- Phase 1 (0.1) Extract the typed interpreter, grants, budgets and cleanup. Run examples without Mana.
- Phase 2 (0.2) Verify deterministic code generation, GC-free native execution, structured concurrency and WebAssembly against interpreter results.
- Phase 3 (0.3) Add functions, modules, collections, generics and bounded control flow.
- Phase 4 (0.4) Build CLI, formatter, language server, tests and package tooling.
- Phase 5 (0.5) Specify native ABI, ownership, interoperability and portability.
- Phase 6 (0.6) Research tensors and GPU scheduling under measured memory budgets. Aether remains paused.
- Phase 7 (0.7) Validate opt-in integrations across the five Mana engines.
- Phase 8 (0.8) Support machine-readable diagnostics, isolated generated programs and reproducible evaluations.
- Phase 9 (0.9) Bootstrap the compiler and establish reproducible builds.

The [published v1.0.0 release](https://github.com/Yuuzulight/Runelle/releases/tag/v1.0.0)
is distinct from the historical 1.0 RC specifications. It provides source
archives and a `SHA256SUMS` release asset; it does not ship a universal
prebuilt compiler executable. Use the supported commands below or the exact
profile-specific build instructions.

### Host-job identity experiment (historical)

Prefix a job with this typed identity function:

    fn pass(x: Owned<PrivateText>) -> Owned<PrivateText> { return move x }

Inside the job use `let next = pass(move greeting)` and return
`Ok(move next)`. The old binding becomes unusable. The checker retains
the original slot and operation type, so there is no new opcode, allocation
of text, call charge or runtime recursion. Only unary identity bodies are
accepted. Captures, effects, composition inside these host-job identity bodies and other
types remain unsupported by this identity subset. The current pure interpreter's
broader functions and data features are listed in the support matrix.

## Phase 2 preview (historical verification record)

The standalone checker now accepts a parallel block containing exactly
one snapshot and one read in either order. Both reservations must fit
before dispatch. A plain invalid result prevents the next dispatch.
A promise counts as pending even when already fulfilled. The first
observed fault stops the scope. Outstanding reads retain their reservations
and the runner lease until both settle. Typed moves outside the block
still lower to existing slots.

With installed Node 22.23.4, rustc 1.99.0, the native MSVC toolchain and
wasm32-unknown-unknown, run from the root on Windows:

    powershell -NoProfile -File compiler/verify.ps1
    node cli.js check compiler/parallel.runelle
    node compiler/aot.js compiler/compare.runelle

The last command prints Rust. The CLI demo host only grants read. The
verifier supplies synthetic hosts, uses temporary build directories and
runs stages serially with strict rejection handling, one codegen unit and
offline toolchain settings. Each stage requires at least 4 GiB free RAM
and at most 80 percent sampled CPU load. No dependencies are installed.

Historical PR #5 evidence covers 18 Node tests and 60 three-way comparisons of
operation order and fault code or delivered text. The four programs are
serial (14), paired (23), reversed paired (9) and serial with reuse after
compaction (14). Each rebuild compares Rust library and Wasm bytes twice
on the same toolchain. This does not establish cross-toolchain or native
executable reproducibility. The examples exercise typed moves before
drop and return. The verifier checks arena cleanup and fixed 5 MiB Wasm
memory. The generated no_std job forbids unsafe code and uses a caller
arena and 16 fixed slots. The mock, JS runtime and host may allocate.
The separate Wasm bridge uses unsafe foreign calls in the runelle namespace.
Hosts must enforce target consent and legacy snapshot attestation when
requested, respect borrowed buffers, avoid reentry and acknowledge stops.

The expanded `node compiler/verify-aot.js --wasm` matrix adds adapter
faults and a fifth program, `compiler/reads.runelle`. It checks a 32-byte
join, rejection at 31 bytes, and revocation after joining with either
read pending first or both immediately ready. It compares emission across
LF, CRLF and art/bind aliases and repeats both artifact builds. Wasm dispatch
returns -5 for Unavailable and -6 for Denied in addition to -1 pending,
-2 Missing, -3 Engine and -4 Limit. Other negative values mean Protocol.

Parity assumes matching readiness and authority observations. Rust polls
synchronously through drain. JavaScript can deliver a fault before drain.
A pending host that never cooperates can block native or Wasm execution.
The invalid-result fixtures use wrong JS types versus malformed UTF-8.
Oversized static jobs can fail during emission instead of execution.
Real adapters, arbitrary schedules, trap recovery and stable ABI guarantees
remain unverified.

Ported from Yuuzulight's committed Runelle sources and lifecycle test suite at
6c75eb82144767e7efac40b88473a0d01ee718df. The imported files carried no
license or copyright headers. No application adapters or history included.

## Phase 3 first increment (historical scalar boundary)

Run `node cli.js check sum.runelle` and `node cli.js run sum.runelle` with Node alone.
The [example](sum.runelle) sums indices below five and prints 10. A smaller program is
`program return if lt(-1, 0) { true } else { false }`.

The Phase 2 checker accepts unary private-text identity functions only. A call moves
the existing slot and marks the old binding dropped. Those jobs retain their grants,
budgets and cleanup. Standalone scalar programs share the tokenizer and Fault format
but have no job calls, owned values or host access.

- Declare functions before use with 0 to 16 named Int or Bool parameters and one
  typed return expression. Calls evaluate arguments left to right. Recursion and
  forward references fail checking. Both if branches must agree in type. Only the
  selected branch runs.
- Int is signed 32-bit. add, sub, mul and div check overflow. Division truncates
  toward zero and faults on zero. lt and eq compare integers. not negates a Bool.
- repeat(count, seed, step) folds indices from zero up to count exclusive, calling
  step(accumulator, index) with the seed type as its result type. Counts outside
  0 through 10000 fault after evaluating count and seed. Each evaluated expression
  costs one of 10000 shared units, including every step body. The checker caps
  source at 8192 UTF-16 units, expression nesting at 32 and expanded depth at 64.
- Run `powershell -File compiler/verify.ps1` with the existing Rust and Wasm
  prerequisites. The scalar harness uses runelle/pure.js and compiler/pure.js
  to compare values and faults. Native stdout and import-free Wasm execute()
  encode results as signed i64, with Bool as 0/1 and Overflow, Division and Limit
  as 2147483648 through 2147483650 respectively. The caller knows the static type.
  This internal test convention is provisional.

### Current scope after the early phase record

Pure interpreter modules, bounded collections, restricted generics and traits,
scalar constants, strings/interpolation and offline standard-library/package tools
are integrated in their documented subsets. This is not evidence that these
features lower through the scalar compiler or bootstrap. The typed IR, ownership,
wide numeric and ABI libraries are independently tested JavaScript components;
see the [support matrix](SUPPORTED_PROFILES.md) for integration boundaries.
Scalar functions are not general host-job functions.

## Scalar contracts

See [the verification guide](VERIFICATION.md) and [a checked example](contract.runelle).
Contracts are static specifications. Running a program does not enforce them.

## Interpreter data types

The two examples use the standalone CLI. Expected outputs are shown below.

| Command | Expected value | Bootstrap use |
| --- | --- | --- |
| `node cli.js run span.runelle` | 13 | Compute the end of a source span from its start and width |
| `node cli.js run token.runelle` | 5 | Dispatch on lexer tokens and extract a word span |

Declare data types after `program` and before functions. Each definition has
1 to 16 members. Types are nominal and may mention only Int, Bool and earlier
definitions. Structs use positional construction in declaration order and
named projection, as in `Span(8,5).width`. Enum variants carry zero or one
value. Use `Token.End()` or `Token.Word(Span(8,5))`.

A match names each variant of its subject exactly once in any order.
The subject determines the enum. Payload bindings are local to the arm
and cannot shadow existing bindings. Every arm is checked and must have
the same result type. There are no wildcard, guard or nested patterns.
In programs declaring data, match is reserved for expressions and type
names cannot be reused for functions or local bindings.

A constructor evaluates its arguments left to right. Projection evaluates
the complete receiver. Match evaluates the subject once and then only the
selected arm. Each constructor, projection and match consumes one fuel unit
in addition to evaluated subexpressions. Tag selection and binding are free.
Values are immutable and may pass through functions and repeat accumulators.
The program root must still produce Int or Bool.

The interpreter uses internal JavaScript objects with no stable layout or
byte-level allocation accounting. Recursive trees need an arena or another
bounded representation. Mutation, aggregate equality, generic
types, text input, exported aggregate types and integration with job ownership
remain open. Pure scalar native and Wasm emission, proof search and replay reject any
program declaring data with UnsupportedData, even for unused types,
unless a more specific Bytes or collection diagnostic takes precedence.

See [bounded collections](COLLECTIONS.md) for typed immutable sequences,
checked indexing and ordered folds.

## Read-only byte input for a lexer

Run `node cli.js run scan.runelle digits.txt` to print 5 for the leading
digits in `12345+6`. Use `node cli.js check scan.runelle` without an input
file. The CLI reads raw bytes from one explicitly supplied regular file,
reads at most 257 bytes to detect overflow and closes it before evaluation.
No path, stream, file operations or host callbacks are available to the program.

An embedding can call `require('./runelle/pure').run(source, bytes)` with
a Buffer or non-shared Uint8Array view. The interpreter snapshots the view
once before evaluation. The exported MAX_BYTES is 256. Empty input is valid.
A missing argument raises MissingInput, an unexpected argument raises
UnexpectedInput, an invalid view raises InputType and 257 or more bytes
raise InputLimit. Input is never silently truncated or UTF-8 decoded.

Declare `program input Bytes` before any types and functions. In this mode
Bytes, input, length and byte are reserved. Ordinary scalar programs keep
their existing names. Bytes can pass through parameters, returns and fields.
The program root remains Int or Bool.

| Expression | Meaning |
| --- | --- |
| `input()` | The same immutable host snapshot on every call |
| `length(b)` | Int byte count, 0 through 256 |
| `byte(b,i)` | Unsigned Int from 0 through 255, or Bounds if i is negative or at least length(b) |

Indices are zero-based byte offsets. Even index zero faults for empty input.
Arguments run left to right before bounds checking. Each primitive costs one
fuel unit plus its evaluated arguments. The 10000-unit budget is unchanged.
For an identity step, `repeat(9996,length(input()),f)` uses all 10000 units
and 9997 iterations raise Limit. The byte cap does not guarantee sufficient
fuel for an arbitrary scanner.

[scan.runelle](scan.runelle) folds a Span state over byte indices. It stops
extending the leading digit span at the first non-digit and skips later byte
loads while the remaining repeat steps still consume fuel. The result is a
typed Token with Empty, Digits or Other variants. The scalar demonstration
returns 0 for empty, the width for Digits and -1 for Other. This recognizes
one prefix. A full lexer still needs a cursor for successive spans, token
storage, diagnostics and a policy for larger inputs.

See [scalar constants](CONSTANTS.md) for typed compile-time expressions,
dependency checks and evaluation limits in pure programs.

See [immutable strings](STRINGS.md) for opt-in typed interpolation, Unicode
escapes and cumulative UTF-8 and fuel limits.

See [generic identity and selection](GENERICS.md) for the interpreter's
two supported generic function shapes and specialization limits.

See [trait-constrained selection](TRAITS.md) for explicit type-specific
comparisons in the pure interpreter.
