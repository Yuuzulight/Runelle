# Experimental Linux x64 scalar objects

## Review the opt-in decision emitter

Only `compilePairDecision(source, 'linux-x64')` opts into these two
changes. It returns the existing [pair object and ABI](PAIR.md). Existing
entry points and CLI defaults do not select this emitter.

1. [Partition witness and checked register lowering](PARTITION.md) at
   `28700c20d4d14a5de13a3b497008607bf8927087` uses terminal decision
   trees with a verified fuel bound. Other shapes retain ordinary pair emission.
2. [Path proof and independent assembler checks](DIVISOR.md) at
   `3c1a0e7a514ef2c27ff2d3578ead41201445d667` remove the division
   guards only where both zero and minus one are excluded.
3. The review commit adds [held-out cases](decision-holdout.js) and
   documentation. It changes neither emitter nor recorded measurements.

For correctness only, run these commands in a trusted Linux x64 checkout
with Node, GNU binutils, GCC and rustc on PATH. Create the sibling only
if it does not already exist. The harness checks its revision and clean
status. No timing or network access is required for these tests once
the commits and toolchains are present.

    git worktree add --detach ../Runelle-cost 28700c20d4d14a5de13a3b497008607bf8927087
    node --test --test-concurrency=1 compiler/experimental/linux-x64.test.js compiler/experimental/pair.test.js m1-m2-parity.test.js
    node compiler/experimental/pair.test.js --partition
    node compiler/experimental/pair.test.js --proof

The first standalone mode compares the current opt-in path with generic
emission. The second compares it with the first decision emitter. Both
include the matched C and Rust trees and the formula controls.
Only the standalone `--proof` mode adds the fresh held-out suite.

## Qualification boundary for the performance stack

The baseline is #126 at `3425ea6487c5ce41cbae372a81b3f01f7013f0e8`,
on main → #104 → #112 → #114 → #116 → #119 → #122 → #123 → #126.
This profile excludes the separate bootstrap bridge and Bytes work.
The JS API produces a Linux x64 object in memory on any supported Node
host. Only a Linux x64 process can enter these tests' native stage.

From a trusted checkout root with Node 22 or 24, run both test files.

    node --test --test-concurrency=1 --test-reporter=tap compiler/experimental/linux-x64.test.js compiler/experimental/pair.test.js

| Host | What the default tests establish |
|---|---|
| All | Check known interpreter answers, deterministic typed IR, symbolic listings, full ELF bytes, malformed inputs, corruption and target rejection. The fixed corpus has 61 closed and 26 pair objects, including threshold and weighted steps. |
| Windows x64, macOS arm64 and Intel, other foreign hosts | Reject the actual host target and Linux native staging. No temporary object directory, tool invocation, linking or executable. Explicit native benchmark modes fail on these hosts. |
| Linux x64 | Additionally assemble the independent listing, compare every code byte before linking and after linking, execute fixed programs and exercise the pair ABI probe and prefix boundaries. Missing native tools or mismatches fail the test. |

The test-only host gate rejects unsupported combinations before the callback
that creates a staging directory. Tests also exercise Windows x64, both
macOS architectures and Linux arm64 as rejected platform/architecture
pairs on every host. These cases do not stand in for CI on those systems.
No platform is excluded from discovery and the parity verifier is unchanged.
The portable digest covers, in fixture order, UTF-8 JSON of each verified IR,
the symbolic assembly text and the complete object. Its baseline is the
unchanged #126 backend. The portable check shares the encoder and does
not claim native parity or independently assembled code on foreign hosts.

### Private ABI and language coverage

Each ELF object exports exactly one entry. Both return an eight-byte
SysV word in rax. Successful Int results are sign-extended and successful
Bool results are 0 or 1. Fault words are positive 2147483648 (Overflow),
2147483649 (Division) and 2147483650 (Limit). The JS result also records
the static return type.

| API and symbol | Supported inputs and limits |
|---|---|
| `compile` → `int64_t execute(void)` | Closed Int or Bool program with no runtime arguments. |
| `compilePair` → `int64_t pairi32(int32_t a, int32_t b)` | Private experiment. The verified root calls the last declared (Int, Int) → Int function with two literal zeros. The low 32 bits of rdi and rsi replace those slots. No pointers or caller-owned buffers. See [the ABI probe and contract](PAIR.md). |
| Shared scalar subset | Pure program and supported system scalar spelling, signed Int32 and Bool literals and parameters, checked add/subtract/multiply, truncating signed division, less-than, equality, Boolean negation, lazy if, backward calls and bounded repeat. The budget is 10000 expression visits. Counts must be in 0 through 10000 and may exhaust fuel earlier. |
| Outside this profile | Bytes and input streams, strings, constant declarations, collections and user-defined data, traits, generics, modules, recursive calls, mutable state, host I/O and arbitrary capabilities. No native macOS, Windows or ARM object target, public pair ABI or CLI integration. |

The optimized paths rely on proven bounds and retain checked fallbacks.
See [the workload proofs and original raw measurements](WORKLOADS.md).
Benchmark comparison modes require their documented pinned sibling
checkouts. The default qualification has no such dependency.

From the trusted checkout root on Linux x86-64 with Node 24, system cc,
GNU binutils (tested with 2.44) and coreutils, run the fixed qualification set.

    (ulimit -c 0 -t 30 && timeout 60 node compiler/experimental/linux-x64.test.js)

For object generation alone, use the in-memory entry point.

    const { compile } = require('./compiler/experimental/linux-x64');
    const { object, type } = compile('system return add(40,2)', 'linux-x64');

This stage-zero JS backend emits machine instructions and a little-endian
ELF64 relocatable object directly. It neither links nor runs input. It accepts
only the explicit target above and strings up to 65536 UTF-8 bytes.
The ordinary CLI, spelling, parser, and unsupported-feature gates are unchanged.
No Rust, Wasm, C source translation or assembler participates in emission.

## What crosses the boundary

- `runelle/pure.js:parseScalar` gates the frontend. `compiler/scalar.js:lower`
  builds typed trees and `verify` checks operation signatures, canonical
  Bool and signed Int literals, parameter indices, backwards-only calls,
  repeat step types, the argument-free root and size/depth budgets.
- `compiler/x64.js:encode` shares the expression encoder with Windows COFF.
  The closed API exports SysV `int64_t execute(void)` per ABI_AND_INTEROP.md.
  Entry rsp is 8 mod 16. Saving rbp and r12 and reserving eight bytes aligns
  the root call. The wrapper restores rsp through r12 on success and on
  nonlocal faults, then restores both saved registers. Other nonvolatile
  registers are untouched. Private calls push arguments left to right in
  eight-byte slots and read the low 32 bits. They never call host functions.
- The generic path decrements r11d from 10000 per expression. Only the
  selected arm contributes observable effects and fuel costs. Repeat evaluates count and seed before
  checking the unsigned bound. The wrapper sign extends successful eax and
  zero extends fault words 0x80000000 through 0x80000002 for Overflow,
  Division and Limit. Result type stays with the object in JS.
- Label fixups use signed rel32 displacements inside one AX section.
  There are no data references, imports, relocation tables or host pointers.
  The string table serves both sections and symbols. The empty GNU stack
  note requests a non-executable stack. Text is capped at 4 MiB.

## Evidence and limits

The Linux native phase trusts the checkout, system tools, linker and C runtime. It accepts
no files or source arguments. It checks repeated object bytes and independently
assembles a symbolic instruction listing from verified IR using GNU as.
The reference is never linked. Before linking the generated object the test
checks every ELF field, padding, symbol, size, section and code byte, including
all branch displacements. Before running it checks the linked execute symbol
against the same bytes. Corrupt variants only enter the validator.
Qualification limits text to 64 KiB, uses a private temporary directory and
a five-second timeout per child. A fixed C host writes one eight-byte word.
The test checks the decoded result against both known answers and
`runelle/pure.js:run`. This is trusted native execution with process privileges.
The checks share the frontend and do not establish general safety, performance,
linked binary reproducibility or support for arbitrary input.

## Path to a Runelle-written compiler

1. Specify a versioned checked IR with explicit types, control flow, evaluation
   order, faults, fuel and resource bounds. Port lowering and independent
   verification to Runelle. Require matching accepted and rejected corpora.
2. Port instruction selection and signed fixups to Runelle, qualifying each
   private convention and public target wrapper against the interpreter.
   `bootstrap/compiler.runelle:expr` and `:main` already emit native bytes for
   a separate trusted system profile. Its read/write, memory cells, depth
   control and optional loop budget differ from pure scalar semantics.
3. Implement checked ELF writing in Runelle alongside the separate COFF
   precedent in `bootstrap/pack.runelle`. Keep the pinned Darwin profile in
   `bootstrap/darwin/README.md` distinct. Validate sections, symbols and any
   future relocation kinds independently before linking.
4. Extend the checked compiler subset until it can express its own frontend,
   verifier and backend with bounded compiler I/O. Record the seed, sources,
   toolchain and host dependencies. Build stage one, rebuild with that compiler
   twice in fresh directories, compare stage two and three IR and objects
   byte for byte, then compare linked artifacts separately and replay the
   semantic corpus. Retain JS and Rust as transition references.

### First bridge experiment

Keep JS parsing, verification and ELF packaging in place. Give a small
Runelle program in the trusted bootstrap profile a versioned, bounded
prefix encoding of one closed Int expression. Start with signed 32-bit
little-endian literals and checked binary addition. Reject unknown tags,
truncation, trailing bytes and depth or size excess before writing output.
Use compiler-only input and output to emit the private root body with the
same per-node fuel charge, left-to-right evaluation and overflow branch.
Keep labels symbolic in a bounded fixup table until the wrapper layout is
known. Allow only the designated Limit and Overflow destinations, verify
each displacement site and require signed rel32 range.

First compare reconstructed text and ELF bytes with the stage-zero emitter
on fixed fixtures, including nested overflow. Require the independent
assembly and object checks above before any execution. Then grow the opcode
set one verified operation at a time. This first step still depends on a
trusted bootstrap seed and the JS frontend and packager.

## Register loop benchmark (historical)

For this first comparison use commit 2746925d025e6870288160794afd4663f08f96ee.
For the current version see [Guarded sum benchmark](#guarded-sum-benchmark).

Run only from a trusted candidate checkout on Linux x86-64, with a clean
trusted baseline worktree at the specified sibling location. The benchmark
uses Node, cc, rustc, GNU binutils and taskset. Pick an available CPU.

    git worktree add --detach ../Runelle-base bc0848bb7c91c918e9e410c19b12d0c9476a4d70
    (ulimit -c 0 -t 30 && timeout 60 node compiler/experimental/linux-x64.test.js)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/bench.js > /tmp/measurements.json 2> /tmp/disassembly.txt)

The fixed program accumulates 17 plus indices 0 through 2999. All three
implementations start with 10000 fuel, spend 3 on repeat/count/seed and
3 per iteration, and check signed 32-bit addition. The two parameter reads
have no effects or faults except fuel exhaustion, so the candidate charges
all three units before addition. Exhaustion exits immediately with Limit.
Other step bodies and Windows keep the existing call path. The unused
private step body is still emitted because there may be ordinary calls.

The exported execute(void) has no runtime input. This compares repeated
calls of a closed computation only. The C and Rust compilers eliminated
the statically redundant fuel checks. GCC retained a checked loop and rustc
unrolled four checked additions per trip, returning a constant on success.
The Runelle baseline calls the step, decrements fuel three times and updates
the stack on each trip. The candidate keeps state in eax/ecx/edx and uses
sub r11d,3 followed by js, add and jo. The measurement covers the combined
change. An earlier attempt to fold only the right operand into a memory
add left the call intact and did not help (discarded.csv, six rounds).
The register loop passed six-round screening (triage.csv).

### Confirmation

[Raw measurements](confirmation.csv) for bc0848bb7c91c918e9e410c19b12d0c9476a4d70
and 3fd33a3d8eceb234610bfe5b5947732c01b1f32d on one Debian 13.7 VM,
Linux 6.18.64, Xeon Platinum 8573C, CPU 2, Node 24.22.3, GCC 14.2.0
(-O3), rustc 1.85.0 LLVM 19.1.7 (-O, overflow checks on, panic abort,
no_std object), GNU binutils 2.44. Twelve interleaved rounds rotate and
reverse order. Values are median ± median absolute deviation.

| Compiler | Fresh build ms | Link ms | Empty process ms | ns per checked call |
|---|---:|---:|---:|---:|
| #104 | 46.49 ± 1.71 | 20.68 ± 0.77 | 1.71 ± 0.04 | 5598 ± 103 |
| Candidate | 46.50 ± 1.67 | 21.10 ± 0.59 | 2.08 ± 0.34 | 2317 ± 80 |
| C | 27.52 ± 1.10 | 21.50 ± 1.27 | 2.02 ± 0.08 | 1693 ± 47 |
| Rust | 28.45 ± 0.94 | 21.94 ± 1.65 | 2.50 ± 0.59 | 1445 ± 93 |

Build includes child launch and object output (fresh Node process invoking
the experimental compile API for Runelle). All use the same precompiled C
host and cc linker driver without LTO. Validation and disassembly are
outside timers. Startup includes Node spawning a fresh no-work process,
a ready line and exit, with warm file caches. No startup advantage inferred.
Each binary passed a single-call check and a separately timed batch of
10000 calls checked individually against 4498517 and by checksum, 480048
successful calls across 48 binaries. CLOCK_MONOTONIC timing includes the
host loop, ABI calls and checks. Both Runelle builds also matched the
interpreter and independent assembly/object and linked-byte checks before
execution. Native qualification passed 35 baseline and 46 candidate cases.
The median paired compute speedup was 2.42x with 12/12 faster pairs.
The candidate still took 1.37x C and 1.60x Rust time by ratio of medians.
These results do not measure general throughput or production CLI behavior.

## Guarded sum benchmark

Use the same trusted Linux setup as above, with the previous register-loop
commit checked out at the fixed sibling path. Run these from the new head.

    git worktree add --detach ../Runelle-register 2746925d025e6870288160794afd4663f08f96ee
    (ulimit -c 0 -t 30 && timeout 60 node compiler/experimental/linux-x64.test.js)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/bench.js --triage > /tmp/triage.json)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/bench.js > /tmp/sum.json 2> /tmp/sum.asm)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/bench.js --control > /tmp/control.json 2> /tmp/control.asm)

### Why the fast path is safe

Only a verified two-parameter step adding the accumulator and index in
either order qualifies. Count and seed evaluate once in the existing order,
followed by the unsigned count check. The original register loop uses four
branches per iteration including fuel, overflow and the back edge. GCC
retains a checked loop and rustc unrolls four adds per trip. For this step
the compiler can instead evaluate a guarded sum at runtime.

* For n in [0,10000], the cost 3n is at most 30000. The product n(n-1)
  is even and at most 99990000. At n=0 the product is zero. All these
  intermediates fit signed 32 bits.
* By induction after k steps the mathematical result is seed + k(k-1)/2.
  Each increment is nonnegative. The seed is already in range, so a
  representable final sum proves every prefix representable. The generated
  code uses lea, imul, shr and a signed add with jo on the actual operands.
* Only if fuel suffices and the sum fits does the code deduct 3n and commit
  the result. Otherwise the untouched seed, count, index zero and original
  fuel enter the old checked loop. This includes the case where an early
  overflow beats a later Limit. No speculative arithmetic traps.
* An independent stepwise test checks the cost, delta and overflow threshold
  for every legal count. The 61 trusted native fixtures cover both orders,
  nested and computed arguments, exact and insufficient budgets, competing
  faults, overflow edges and the earlier corpus. They pass the independent
  GNU assembler, ELF, linked-byte and interpreter checks. No change to the
  ordinary CLI, Windows path or executable input surface.

### Same-host results

[Six-round screening](sum-triage.csv) and [12-round confirmation](sum-confirmation.csv)
used the same closed 3000-step sum, 17 seed, checked host, rotating/reversing
order and metric definitions above. Candidate code at
9cdcc58b83d2657d4fffe9e4a9f69b8a63008096, baseline 2746925d025e6870288160794afd4663f08f96ee.
Debian 13.7 Linux 6.18.64, Xeon Platinum 8573C VM pinned to CPU 2, Node
24.22.3, GCC 14.2.0 -O3, rustc 1.85.0 -O with overflow checks enabled,
GNU binutils 2.44. Confirmation medians ± MAD follow.

| Compiler | Fresh build ms | Link ms | Empty process ms | ns per checked call |
|---|---:|---:|---:|---:|
| Register loop | 48.89 ± 3.52 | 21.98 ± 0.26 | 1.94 ± 0.20 | 2330.78 ± 68.84 |
| Guarded sum | 46.96 ± 3.93 | 22.06 ± 1.00 | 1.91 ± 0.16 | 3.69 ± 0.33 |
| C loop | 28.50 ± 0.91 | 21.14 ± 0.80 | 1.93 ± 0.04 | 1673.70 ± 19.32 |
| Rust loop | 28.97 ± 2.14 | 24.51 ± 2.66 | 2.29 ± 0.29 | 1422.03 ± 18.99 |

All 480048 confirmation calls matched 4498517. The guarded sum took less
time than each loop in 12/12 rounds. Median paired speedup over the prior
register loop was 626.57x. This measures elimination of a specific recurrence.
It says little about other steps, dynamic inputs or compiler startup.

In a [separate six-round control](sum-control.csv) the same guarded formula
was written by hand in C and Rust. Both optimizers reduced execute to mov
eax,4498517 and ret. C measured 1.14 ± 0.13 ns and Rust 1.15 ± 0.08 ns,
ahead of Runelle at 3.68 ± 0.33 ns. The [initial control](sum-control-initial.csv)
had the same outcome before adding a debug assertion to silence a rustc
unused-fuel warning. The fast batches last only tens of microseconds and
include call and result-check overhead. A comparison with changing seeds
and counts requires an independently validated parameterized entry point.

See [the private signed pair experiment](PAIR.md) for a separate runtime-input ABI and dynamic measurements.
