# Static C bindings for checked scalar operations

This opt-in experiment addresses one prerequisite for the deferred direct C
interop in [SPEC_1_0](../../../SPEC_1_0.md). A private backend selects between
two reviewed freestanding C functions. Programs cannot name either helper. The public CLI uses its normal interpreter.

From the repository root, check the source and then run the separate probe.

```sh
node cli.js check compiler/experimental/static-c/division.runelle
node cli.js run compiler/experimental/static-c/division.runelle
node cli.js check compiler/experimental/static-c/negate.runelle
node cli.js run compiler/experimental/static-c/negate.runelle
node cli.js check compiler/experimental/static-c/compose.runelle
node cli.js run compiler/experimental/static-c/compose.runelle
node --test compiler/experimental/static-c/qualify.js
```

The first two examples return -3 and true. On Linux x86-64 the original probe checks 19 programs at
0, 1, 2, 3, 4 and 10,000 visits. It requires 114 records including 59 completed
calls and 55 pre-call limits. This preserves the original 102 division records
and adds both Boolean inputs across six budgets. The interpreter uses a pure padding repeat for
short budgets. The enclosing conditional, repeat, count and seed cost four
visits, then each identity body costs one. The unwrapped case runs at 10,000.

## Composed calls

The third example returns 14 after ten visits. Negation selects the true arm.
The two inner divisions return 42 and 3 before the outer division runs. At
nine visits only negation and the first division have returned. The unused
division by zero never runs.

A second independently pinned caller image uses the same two C objects.
It requires the exact ordered pair of descriptors and a single verified
scalar root of at most 128 source code units, 15 nodes and eight static
calls. Only Int and Bool constants, div, not and typed if are admitted.
Both branches are checked. The caller charges one visit on node entry,
evaluates arguments left to right, and executes only the selected arm.
Each fault or exhausted budget branches directly to the common return.

The 72-byte aligned-call frame reserves 12 bytes for counters and trace,
then one four-byte slot per node at offsets 12 through 68. No slot is
reused. A child defines its slot before the parent reads it, including
when the other operand calls C. Branches pass only their selected result
through eax to the join. The caller clears the frame before returning.
Neither the frame nor fuel crosses the C boundary.

The fourth record word in this image is the ordered sequence of returned
call sites, including a faulting call. Each site is its nonzero preorder
node number in four bits. Eight sites fit exactly. A separate scalar IR
evaluator predicts this trace and visits, with the interpreter checking
each result or fault. Eleven fixed programs at every cut from 0 through 15
and at 10,000 give 187 records, 346 calls, 84 limits, 58 arithmetic faults
and 45 successes. The two original object hashes and original caller and
image hashes remain unchanged.

## Authority and ABI

The immutable table binds each existing operation to one exact versioned
descriptor. Selection checks the target, descriptor, verified IR operation,
arity, result type and argument types before emitting a direct call.
Only the closed test corpus can reach code generation. A descriptor identifies
a signature and conveys no authority to a source program.

| IR | Fixed symbol | C result | Literal visits | Marshaled bytes |
| --- | --- | --- | --- | --- |
| div(Int, Int) | runelle_demo_div | RunelleStatusResult | 3 | 16 |
| not(Bool) | runelle_demo_not | bool | 2 | 2 |

- In the original image, literal operands cannot fault or observe evaluation order. Below the required
  visits the caller exhausts the available prefix and returns Limit. That shortcut
  is refused for nested expressions.
- For negation, dil carries a canonical Boolean. The caller zero-extends al,
  rejects values above one and packs the result into the probe record. It
  ignores unspecified upper return bits. No C pointer or buffer crosses.
- Under [the SysV rules](../../../ABI_AND_INTEROP.md), division takes copies
  in edi and esi.
  The C11 result is two aligned 32-bit words returned in rax, status low and
  value high. Status 0 means success, 1 overflow and 2 division by zero. Both
  exceptional operands are guarded before idiv. Fault values must be zero.
  Only the caller produces status 3. Fuel stays private. There is no C-facing
  Runelle entry, exported frame, pointer, retained borrow or callback.
- The ABI planner checks locations and each marshaling budget.
  A separate BigInt or Boolean reference passes through the checked JS FFI contract.
  C static assertions and independent assembly check the physical layout and
  instructions. The caller aligns rsp before each call and uses a 16-byte
  scratch record, cleared on normal completion. Only the test driver writes
  fixed records to stdout and exits. Both leaves are pure.
- The runner accepts no external source, library, object, symbol or payload.
  It trusts the local checkout and system build tools. It checks pinned source
  fixtures, ordered relocation targets, complete object digests, reference
  instruction bytes, static link headers, direct calls and complete stripped
  image equality and digest before executing. Byte mutations are rejected
  without execution. These checks apply only to this closed image.

Qualified on Linux x86-64 with Node 24.22.3, Debian GCC 14.2.0-19 and GNU
binutils 2.44. Other architectures and operating systems exercise data checks
and target refusal only. Different tool output fails closed and needs a fresh
independent review. No binary is distributed.

A future source-level binding would need explicit authority and identity
checks for each reviewed implementation, a verified argument evaluation
schedule and target-specific wrapper tests. Dynamic loading, strings, user
libraries, reentry, borrowed memory and a C-callable fuel wrapper remain out
of scope. No application integration or performance claim follows from this
probe.

## Windows x64 offline qualification

Run `node --test compiler/experimental/static-c/windows.js` from the root
on a trusted Linux x64 host with Debian Clang and LLD 19.1.7 and GNU objdump
2.44 on PATH. This test cross-compiles, inspects and deletes two PE32+
images. **No Windows code is launched.** The shared ABI planner has no
Windows target. This private descriptor covers only the two pinned leaves.

The test builds the unchanged C sources for x86_64-pc-windows-msvc and
compares their text to an independent assembly reference. The zero divisor
branches before idiv. The overflow guard tests the low 32 bits of
(x - INT32_MIN) OR (~y), which are zero only for the overflowing pair.
Division takes ecx and edx and returns status and value packed into rax.
Negation takes cl and returns al. The caller checks the canonical byte.
Only volatile registers and owned stack slots are used.

The entry reserves 40 bytes and each case reserves 104. Both include
32 bytes of home space and align rsp to 16 before calls. Counters and trace
occupy offsets 32 through 43. Fifteen four-byte slots occupy 44 through 103.
The private case result uses rax, edx and r8d for packed result, visits and
trace. This convention stays inside the assembly driver. The driver embeds
301 interpreter-checked expectations for the same 30 Linux programs and
budgets. A successful run should return zero, otherwise the first failing
record number starting at one. These are expected outcomes only.

The build checks source and generated assembly hashes, zeroes just the COFF
timestamp before hashing and linking, and requires complete PE equality
against the reference link plus a pinned image digest. It checks the section
permissions, entry, absent imports and other directories except exceptions,
31 unwind records and stack adjustments, 301 direct case targets and budgets,
and 63 direct leaf targets and argument load offsets. The reference link
shares the caller. These checks cannot establish Windows runtime behavior.

For runtime qualification, first review the caller independently against
the visit and call-order model. On a confirmed free, isolated Windows x64
runner, reproduce or transfer the full checked image, repeat the byte,
ABI and PE gates before launch, and run only that image under a timeout.
Require exit zero and verify that a separately reviewed negative driver
reports its expected first mismatch. Record runner and compiler versions,
hashes and outcomes. The general Windows CI job does not run this probe.
No new workflow, runtime import or public target is enabled here.

## Private Linux binding manifest

The baseline is draft #230 at commit `3a207a0ed893bf676f97e024e56d759c97325732`.
The Linux runner now requires both a reviewed manifest and a separate
one-use host grant. Run the data checks independently of native execution.

```sh
node --test compiler/experimental/static-c/manifest-check.js
node cli.js check-modules compiler/experimental/static-c/imports.runelle compiler/experimental/static-c/helpers.runelle
node cli.js run-modules compiler/experimental/static-c/imports.runelle compiler/experimental/static-c/helpers.runelle
node --test compiler/experimental/static-c/qualify.js
```

The manifest is a closed allowlist. Its LF-normalized ASCII wire is at most
4,096 bytes. An independently pinned digest is checked before parsing, so
duplicates, extra fields and alternate encodings fail closed. Each declaration
must also agree with the existing ABI planner and exact contract. The origin
identifies the reviewed baseline. It is a review label, not proof of authorship.
The content hashes bind the actual inputs and artifacts.

1. The trusted test driver owns a private issuer. A grant has object identity,
   is scoped to one image and is spent on the first attempt. A new issuer can
   only exercise its own data checks. No serialized manifest conveys authority.
2. The runner commits to the exact ordered source texts and visit cuts using
   SHA-256 of UTF-8 JSON with keys `sources` then `limits`. Each session
   checks the C and reference input hashes before building.
3. Before linking it checks both leaf objects, caller and every relocation in
   static postorder, including unselected branches. The normal ABI, independent
   assembly and complete image checks remain mandatory. Immediately before
   launch it measures the linked file again and consumes the session. Failed,
   skipped, repeated or reordered stages cannot authorize a retry.

This trusts the checkout, runner, its private temporary directory and build
tools. Receipts are measurements supplied by that trusted driver. The data
checker cannot launch anything. It does not sandbox other JavaScript in the
same process or protect against a compromised host.

### Pure module boundary

The new module pair is an interpreter-only negative control. Its two exports
wrap the builtins and return 14 in the entry program. They consume 11 visits
including the call nodes, evaluated arguments, bodies and parameter reads.
Changing the operand order in the quotient body preserves the signature and
changes the result to zero. Neither source graph is authorized for native use.

A future module profile must resolve an explicit source graph, bind each
export to the defining unit and checked body, and prove that the lowering
retains the original call, argument, body and parameter visit sequence.
Only then can it map individual verified operations inside those bodies to
the reviewed C functions. Current imports provide no foreign declarations.

## Checked offsets by value on Linux x64

This separate probe builds on #235 at
`753ae1da48849e9eeb6d515ec4060cb3991ce7a8`. From the repository root run

```sh
node cli.js check compiler/experimental/static-c/offset.runelle
node cli.js run compiler/experimental/static-c/offset.runelle
node --test compiler/experimental/static-c/offset-check.js
node --test compiler/experimental/static-c/offset-native.js
```

The CLI interprets the example and prints 42. Only the last command builds
and runs the new private image. It uses the same Linux tool versions and
trust assumptions as the scalar probe. No program can import the C symbol.

### Choice of data boundary

| Existing facility | Relevant behavior | Decision |
| --- | --- | --- |
| `stdlib/math.runelle` and `stdlib/decimal.runelle` | Checked integer operations compose into range and accumulation routines | Keep checked intermediate results and use only literal scalar IR |
| `examples/statistics/digits.runelle` and `stdlib/ascii.runelle` | Byte processing and classification depend on input and module semantics | Leave the input and module graph in the interpreter |
| Immutable collections and `runelle/abi` | Collections have nominal types and capacity. The ABI planner already supports fixed C structs | Pack three copied Int32 values in a private C struct without defining any Runelle record layout |

The one admitted shape is `add(base,mul(count,stride))` with three signed
Int literals. This computes a numerical offset only. There is no address,
array access or assertion that the result lies within any buffer. The
verified expression visits add, base, mul, count and stride in that order.
At fewer than five visits the caller returns Limit without entering C.
Multiplication overflow must survive cancellation by the base. For example
`add(-1,mul(-2147483648,-1))` faults even though the full mathematical
expression fits. Both arithmetic faults produce status 1 and a zero value.
Success uses status 0. Only the caller can produce status 3.

The synchronous call copies `OffsetInput` (size 12, alignment 4) into
rdi (base low, count high) and esi (stride). The result occupies rax
(status low, value high, size 8, alignment 4). The call budget is 20 bytes.
There is no pointer parameter, borrow, retained storage or callback.
GCC's checked arithmetic writes only to local temporaries. The reviewed
leaf uses the SysV red zone for private spills.

The offset manifest and one-use grant are separate from the two earlier
images. The runner verifies both object texts against each other, checks
14 caller relocations and compares both complete static links. It reads
the three immediate values back at every linked call and checks the
destination against the reference code. Mutated copies never execute.
The private runner remeasures the pinned ELF before launch. Fourteen
sources at eight budgets yield 112 records with 70 limits, 24 successes
and 18 overflows. Each record includes visits and completed calls.

## Private Windows x64 offset replay

This probe uses #284 at `0e5ec1b1d318d6c3fb0353f1d6a6a2b1ca10bbdd`
without changing its Linux artifacts. The Windows scalar probe described
above remains offline. Only the fixed offset fixture has a Windows launch
path. The public CLI still interprets the source.

From the repository root, run the refusal tests on either host. Linux x64
also assembles both caller text sections independently with GNU as 2.44
after removing only Windows unwind directives. It never runs a PE.

```sh
node cli.js check compiler/experimental/static-c/offset.runelle
node cli.js run compiler/experimental/static-c/offset.runelle
node --test compiler/experimental/static-c/offset-check.js compiler/experimental/static-c/win-offset-check.js
```

On a trusted Windows x64 host with the pinned preinstalled Clang and
LLD 20.1.8 under `C:\Program Files\LLVM\bin`, the first command below
builds and verifies both images. Only the second command launches them.
The private workflow runs on pushes affecting this experiment on
`experiment/static-c-offset-windows` only.

```sh
node compiler/experimental/static-c/win-offset-build.js
node compiler/experimental/static-c/win-offset-build.js --run
```

Win64 lowers the 12-byte by-value argument to a caller-owned copy at
rsp+32, immediately above the home area. The 56-byte case frame aligns
this copy to 16 bytes and clears its entire slot at return. RCX carries
its address for the call only. The reviewed leaf reads count and stride,
checks signed multiplication before adding base, and returns either
the value in the high word of RAX or exactly 1 on overflow. The 40-byte
entry frame calls the 14 cases with eight budgets each. EDX and R8D
carry visits and completed calls inside the assembly driver only.

The runner pins the tools, exact source and fuel schedule, C and reference
inputs, generated assembly, COFF objects (timestamp zeroed) and complete
PEs. The two images each require a separate single-use grant. It checks
14 REL32 calls and 45 unwind relocations, decodes 112 entry comparisons
and call destinations, checks 15 unwind records and reconstructs the
linked text. Both links must also agree with the reference assembly.
Imports are forbidden. A final image measurement consumes the grant.
This trusts the runner, checkout and private temporary directory.

The positive image exits 0 after all 112 comparisons. The negative
control changes exactly one expectation. At record 86 the base is -1,
count is INT32_MIN and stride is -1 with five visits. Expecting zero
instead of Overflow must produce exit 86. All corruption tests use
unlaunched copies. Tool or image drift stops replay pending review.

## Offline Darwin offset verification

This separate experiment starts from #291 at
`8a0440ffbf837e9c666ebf3b336318b041568f25`. The C fixture, 14 checked
expressions, eight visit budgets and Linux and Windows pins are unchanged.
The Darwin runner has no launch path. A single-use grant authorizes one
verification of a positive or negative image for one architecture.

From the repository root run the first three commands on a Node host.
The fourth command uses the preinstalled Ubuntu 24.04 x64
`/usr/bin/clang-18` and `/usr/bin/ld64.lld-18` (18.1.3) in a private
temporary directory. The standalone workflow is scoped to this draft
branch. No object, executable, library or flags can be supplied by a user.

```sh
node cli.js check compiler/experimental/static-c/offset.runelle
node cli.js run compiler/experimental/static-c/offset.runelle
node --test compiler/experimental/static-c/darwin-check.js compiler/experimental/static-c/offset-check.js
node compiler/experimental/static-c/darwin-build.js
```

The CLI interprets the example and returns 42. The two private calling
conventions pass the same 12-byte input and 8-byte result by value.

| macOS 15 target | Base low and count high | Stride | Status low and value high |
| --- | --- | --- | --- |
| Intel x86-64 | rdi | esi | rax |
| Apple arm64 | x0 | w1 | x0 |

The x64 entry pushes rbp before the calls. The arm64 entry saves x29 and
x30 in a 16-byte frame. Each restores the frame on success or mismatch.
The two callers keep fuel outside C. Below five visits they skip the call
and compare Limit, spent fuel and zero calls. Otherwise they compare the
packed result, five visits and one call. The Intel leaf checks the overflow
flag after both operations. The arm64 leaf compares a signed wide product
to its sign-extended low word before checking the addition overflow flag.

The manifest pins the ordered source and fuel payload, C and reference
sources, generated assembly, complete C and caller objects and four
complete linked Mach-O images. A separate instruction encoder reconstructs
the entire caller including arguments, guarded paths, comparisons and
returns. The verifier checks all 112 external branch relocations per
object in reverse address order, their sole symbol and their final targets.
It checks the entry, architecture, section permissions, absence of imported
symbols and libraries, linked caller and leaf bytes and complete equality
with an independently assembled reference link. Mutation tests change
relocations, machine code and image headers without execution.

The positive image should exit 0 after 70 limits, 24 successes and 18
overflows. The negative control changes only the expected status for
record 86 and should exit 86. These are predictions. The cross-links
contain no libSystem dependency and are inspection fixtures only. No
native exit, macOS loader behavior, signature acceptance, Apple toolchain
identity or public Darwin ABI follows from these checks. Native qualification
would require a separately reviewed runnable link, signature and full-image
checks on actual hardware before any execution.

## Private checked pair return

This opt-in fixture starts at #297, commit
`71891d65f85966b0e8304eafdaa959784128caa8`. It uses the existing
`Parts(quotient:Int,remainder:Int)` record in [pair.runelle](pair.runelle).
The ordinary CLI interprets both functions. The private probe substitutes
one verified C return for the exact split call, then evaluates the original
Runelle total body with the copied record as its parameter.

From the repository root, check the example and run the portable data tests.

```sh
node cli.js check compiler/experimental/static-c/pair.runelle
node cli.js run compiler/experimental/static-c/pair.runelle
node --test compiler/experimental/static-c/pair-check.js
```

The example divides 83 by 2 and adds quotient 41 to remainder 1 to get 42.
Use the matching command below only on a trusted x64 host with the same
toolchain as the offset probe. The Linux test skips other architectures.
The Windows driver requires its explicit launch flag and the same pinned
preinstalled LLVM 20.1.8 executables as #291.

```sh
node --test compiler/experimental/static-c/pair-linux.js
node compiler/experimental/static-c/pair-windows.js --run
```

### Return layout and ownership

The private C function takes a signed 32-bit dividend and signed 16-bit
divisor in edi and si on SysV or ecx and dx on Windows. The caller supplies
the sign-extended divisor. Truncation toward zero makes the magnitude of
the remainder strictly less than that of a nonzero divisor, so even for
-32768 the signed remainder fits. The quotient retains the full Int range.
C guards zero and INT32_MIN divided by -1 before executing idiv.

| RAX bits | Byte offset | Type | Meaning |
| --- | --- | --- | --- |
| 0–31 | 0 | Int32 | quotient |
| 32–47 | 4 | Int16 | remainder |
| 48–63 | 6 | UInt16 | 0 success, 1 Overflow, 2 Division |

The eight-byte C struct has four-byte alignment and no padding. Neither
target uses an indirect result address. The shared planner checks the
SysV signature and 14-byte marshaling budget. Windows uses its own
register and unwind checks. Both consume the same little-endian wire.

Only the twelve pinned programs at the normal 10,000-visit budget are
admitted. This experiment makes no short-budget substitution claim.
A separate BigInt calculation checks every returned bit before the
record reaches the evaluator. Faults require both fields to be zero
and skip the consumer. Success also checks the division identity,
remainder bound and sign. The adapter creates a new frozen field array,
freezes the interpreter value and uses the normal detached result copier.
No C storage, shared buffer or object alias survives. Both fields must
match runResult and the consumer must agree with run. A correct total
alone cannot establish field order.

### Native evidence and limits

Each host checks a pinned manifest, ordered source identity, a one-use
grant, reference instructions, full leaf and caller object measurements,
direct relocations and complete reference link equality. Immediately
before launch it measures the private image again. Failed or replayed
stages close the session. Mutations only touch copies in memory.

Linux writes all eight bytes per call from one static ELF. On Windows the
process exit status exposes only 32 bits. Two separately pinned PE entry
points run the identical pure fixture with identical inputs, one returning
the low word and the other shifting RAX right by 32. Each launch has a
separate grant bound to the row and half. No system imports are needed.
This method depends on repeatable pure calls and cannot qualify a stateful
function or demonstrate a single-call host snapshot on Windows.

The corpus has nine successes, one Overflow and two Division faults.
The probe introduces no public foreign names, target defaults, record
layout promises or dynamic libraries. Darwin pair returns are untested.

## Single-call Windows pair carrier

The probe above remains available unchanged at #304,
`75ebbba01eb41c76e3b5dd07df77a0edf8efc9e6`. This separate probe replaces
the two launches for each row with one launch, one direct call to the same
C leaf and one completion. The public CLI continues to interpret the source.

From a trusted checkout root, run the data checks on either architecture.
On Linux x64 the last test also uses GNU as to reproduce all 12 caller
instruction streams after removing only the Windows unwind directives.

```sh
node cli.js check compiler/experimental/static-c/pair.runelle
node cli.js run compiler/experimental/static-c/pair.runelle
node --test compiler/experimental/static-c/pair-check.js compiler/experimental/static-c/single-check.js
```

For native replay on a trusted Windows x64 host with the #304 preinstalled
LLVM 20.1.8 tool digests, use the separate opt-in command below.

```sh
node compiler/experimental/static-c/single-windows.js --run
```

### What crosses each boundary

The C ABI already returns the complete eight-byte DivParts record in RAX.
The Windows process exit status carries only 32 bits, which cannot represent
arbitrary 64-bit values injectively. The twelve approved inputs have eleven
distinct records, since the two zero divisors produce the same fault.
A four-bit index is sufficient to identify every member of this fixed set.

Each caller reserves 40 bytes, including the 32-byte home area, and loads
the dividend into ecx and the divisor into dx. After the call, RAX stays
unchanged through eleven full-width comparisons against the same ordered
dictionary in every image. Each match conditionally moves the corresponding
code into ecx. The final mov returns that code in eax. No match returns
zero, which the host refuses even for a valid all-zero DivParts record.
The exit code layout from most to least significant bits is

| Bits | Meaning |
| --- | --- |
| 31–16 | fixed marker 0x5343 |
| 15–12 | input row 0 through 11 |
| 11–8 | unsigned-sorted record index 0 through 10 |
| 7–0 | bitwise complement of bits 15–8 |

The host validates the entire code and the authorized row. It decodes
the selected word, then applies #304's full arithmetic, fault, immutable
copy and Runelle consumer checks. The row number never selects the result.
A code for a different valid record still fails the arithmetic check.
The marker and complement detect mistakes. The trusted runner and private
child process supply provenance.

### Scope of the evidence

The independent encoder derives all distinct words from BigInt arithmetic
and reconstructs all 259 caller bytes. The COFF check requires one REL32
call at displacement offset 15 and three unwind relocations. The linked
check resolves that call to offset 272, checks entry and unwind metadata,
rejects imports, and checks all code and alignment bytes against the model
and reference leaf. Complete object and image pins, equality of independent
links, and a fresh pre-launch measurement remain mandatory. One token
authorizes one row and one launch. An invalid completion closes the session.

The data tests model the comparison instructions for 768 single-bit record
changes and 1,390 inconsistent combinations of the approved high and low
words. They also reject altered exit bits, cross-row codes, malformed codes
and replay. Mutated binaries never execute.

Coherence here means the complete record came from one register return in
one invocation. The carrier cannot mix fields from different calls. This
does not establish shared-memory atomicity or a general eight-byte process
transport. Expanding the input domain requires new review. No raw pointers,
additional system imports or user-provided executable paths are admitted.

## Runtime DivParts with a fixed eight-byte return

This opt-in experiment starts at #310, commit
`5ad5fba857e797628b631b96a31471814cb1e6a4`. The new drivers accept any
canonical decimal signed Int32 dividend and signed Int16 divisor. Only
these two values vary. They never enter assembler, C, tool arguments or
file names. No table of permitted inputs or outputs participates in
the transfer. The earlier twelve-row caller and its checks remain intact.

From the repository root the ordinary CLI still interprets the original
example, which returns 42. Run the portable data checks separately.

```sh
node cli.js check compiler/experimental/static-c/pair.runelle
node cli.js run compiler/experimental/static-c/pair.runelle
node --test compiler/experimental/static-c/runtime-check.js
```

On a trusted Linux x64 host with the earlier pinned GCC and binutils build,
use either form below. The second prints a quotient of -5724, remainder
-1333 and consumer result -7057. The same arguments work with the separate
Windows Wasm driver on the pinned Windows x64 LLVM 20.1.8 runner.

```sh
node compiler/experimental/static-c/runtime-linux.js --probe
node compiler/experimental/static-c/runtime-linux.js --case -7654321 1337
```

```powershell
node compiler/experimental/static-c/runtime-wasm.js --probe
node compiler/experimental/static-c/runtime-wasm.js --case -7654321 1337
```

### Framing and authority

One private grant binds a target, the ordered six little-endian input
bytes and the exact checked source template instantiated with the two
integers. The issuer retains an immutable snapshot. It releases a fresh
input copy only after verifying the source, object and final image receipts.
The trusted driver consumes the grant for one call. Failed, reordered or
replayed stages cannot retry. Only the standard 10,000-visit profile is
covered. Source code, flags, paths, libraries and symbol names cannot be
provided through the driver arguments.

The eight little-endian result bytes have the #304 layout. The decoder
requires a non-shared eight-byte view, takes an owned copy and checks the
signed quotient, signed remainder, unsigned status and zero fault payload.
An independent BigInt calculation requires exact agreement with the
authorized operands before any record reaches the consumer. A successful
result becomes a fresh immutable Parts value. The checked total body,
detached runResult and interpreted run must agree. Zero divisors map
to Division and INT32_MIN divided by -1 maps to Overflow.

### Native Linux x64

The static caller reads at most seven bytes, requires EOF at exactly six,
loads edi and sign-extends the divisor into esi. Its one PLT32 relocation
at offset 67 resolves directly to the reviewed leaf at text offset 128.
After the call it stores RAX once and writes exactly eight bytes to the
private pipe. Any failed or short write fails the process. The parent
requires a clean exit, empty stderr and exact output length. The independent
instruction check, assembly leaf, complete reference link, no-import and
image gates precede execution. One process per input prevents combining
records across requests.

### Hosted Windows scope

The import-free Win64 exit channel has only 32 bits. For divisor 1 alone
there are already 2^32 distinct successful records. The two faults make
an input-independent lossless exit code impossible for the complete set.
The native Windows #310 carrier stays limited to its reviewed dictionary.

The Windows proof uses the installed Clang and wasm-ld to build the exact
same C leaf with a fixed scalar adapter. The compiler inlines the arithmetic.
The runner pins the full object and link, checks every instruction and
retains only the verified function body and its scalar signature. It removes
the unused linker memory and stack global. The resulting pinned 178-byte
module has no imports, memory, globals, table or start function. A fresh
instance exposes only `parts_word(i32,i32) -> i64`. The host calls it once
and snapshots the returned BigInt as eight bytes. This proves a Wasm
transfer on Windows. Native Win64 RAX-to-host transfer over the full domain
remains unqualified. No new OS imports or dynamic loading are enabled.

The reproducible probe includes 84 requests with 79 distinct successes,
four Division faults and one Overflow. The extra --case example is outside
that set. Mutation tests exercise data copies, including 5,376 single-bit
changes, 158 inconsistent half combinations, truncation, surplus bytes,
shared storage and grant replay. This is a trusted local fixture test,
without claims of sandboxing a compromised toolchain or JavaScript host.

## Separate native child channel on x64 Linux and Windows

This probe is isolated from the exit-code and Wasm experiments above.
It requires a new private host capability on Windows. A 32-bit process
status cannot convey the eight-byte record. The host must own the child's
pipes, read through EOF, supervise its lifetime and check exit status.
The public CLI still evaluates the source in Runelle.

Run from the repository root on the pinned toolchains.

```sh
node cli.js check compiler/experimental/static-c/pair.runelle
node cli.js run compiler/experimental/static-c/pair.runelle
node --test compiler/experimental/static-c/child-check.js
node compiler/experimental/static-c/child-probe.js --probe
node compiler/experimental/static-c/child-probe.js --case -7654321 1337
node compiler/experimental/static-c/child-probe.js --controls
```

Each grant binds one request, its instantiated source and one verified
image. The host consumes it before launch, including on failure. Only the
locally built fixture is launched with no arguments. It reads exactly six
little-endian bytes (signed i32 dividend and signed i16 divisor) through
EOF. The seventh byte or a short request fails before the C call.
The Win64 caller passes ECX and DX and stores the entire RAX from its one
direct call. The Linux probe reuses the frozen ELF code and pins.

Only the private Windows caller needs OS imports. Its fixed PE table names
GetStdHandle, ReadFile, GetLastError and WriteFile from Kernel32. The
caller accepts EOF or ERROR_BROKEN_PIPE on the inherited input pipe.
It has no file-open, network, process creation or dynamic symbol lookup
operation. The C leaf stays freestanding. Both object and linked code are
checked against independent assembly. The Windows checks cover COFF
relocations, resolved calls, PE permissions, imports and unwind metadata.
Only the C link is launched after full image verification.

The child writes eight bytes once (i32 quotient, i16 remainder, u16 status,
little-endian). Exit 0 signals transport success. Exit 1 signals a framing
or I/O failure. The host holds at most eight result bytes and requires
both output streams to end, empty stderr, no signal and successful close.
Only then does it decode a private copy and compare every field with the
granted operands. Status 1 means Overflow and 2 means Division, both with
zero payload. Other nonzero tags fail. Successful results produce immutable
Parts. The signed example gives -5724 and -1333, totaling -7057.

The five-second deadline applies per child. Timeout, SIGINT or SIGTERM
invalidates the pending record and stops the owned child. The driver waits
for close before cleanup. The controls exercise a five-byte request (exit
1), a 150 ms timeout and cancellation on spawn with input withheld.
Synthetic receiver tests inject stream faults and malformed bytes without
running altered code. This trusts the local OS, tools, host JS and private
temporary directory, including between measurement and launch. It provides
no sandbox for untrusted executables and exposes no host API to programs.
