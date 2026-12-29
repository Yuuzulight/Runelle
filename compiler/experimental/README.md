# Experimental Linux x64 scalar objects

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
  Linux exports only SysV `int64_t execute(void)` per ABI_AND_INTEROP.md.
  Entry rsp is 8 mod 16. Saving rbp and r12 and reserving eight bytes aligns
  the root call. The wrapper restores rsp through r12 on success and on
  nonlocal faults, then restores both saved registers. Other nonvolatile
  registers are untouched. Private calls push arguments left to right in
  eight-byte slots and read the low 32 bits. They never call host functions.
- Each expression decrements r11d from 10000 before evaluation. Only the
  chosen conditional arm executes. Repeat evaluates count and seed before
  checking the unsigned bound. The wrapper sign extends successful eax and
  zero extends fault words 0x80000000 through 0x80000002 for Overflow,
  Division and Limit. Result type stays with the object in JS.
- Label fixups use signed rel32 displacements inside one AX section.
  There are no data references, imports, relocation tables or host pointers.
  The string table serves both sections and symbols. The empty GNU stack
  note requests a non-executable stack. Text is capped at 4 MiB.

## Evidence and limits

The test trusts the checkout, system tools, linker and C runtime. It accepts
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

## Compatibility and qualification matrix

This integration uses the Linux object emitter from #104 at
`bc0848bb7c91c918e9e410c19b12d0c9476a4d70` on the #136 base
`b54e6b44023ab6975a9ddd1b159c554a7e2b73b5`. Only the explicit
`compile(source, 'linux-x64')` API selects this backend. Omitting the
target fails. Constants, modules, Bytes, wards and aggregate profiles
remain outside this direct entry point. The installed CLI and offline
manifest are unchanged. Use a trusted full checkout for this experiment.

| Host | This experiment | Existing paths retained |
| --- | --- | --- |
| Linux x64 | 35 ELF fixtures with independent GNU assembly, object validation, linked symbol byte checks and execution | Rust-backed CLI and staged packages |
| Windows x64 | Portable ELF layout and rejection checks only | COFF generation and MSVC PE validation |
| macOS Intel and Apple Silicon | Portable ELF layout and rejection checks only | Darwin bootstrap, installed CLI and packages |
| Other hosts | No host qualification | No additional target support |

On every test host the 27 baseline COFF outputs are checked against the
ordered SHA-256 receipts from [the base Windows job](https://github.com/Yuuzulight/Runelle/actions/runs/52486806330/job/162374763440).
The test hashes the lowercase hexadecimal digests joined with a single LF
between entries. On non-Linux-x64 hosts the ELF check uses the shared
encoder for expected text. Only the Linux x64 path runs an independent
assembler and executes linked fixtures. These checks do not establish
self-hosting, standalone executable generation or cross-platform execution.
