# Source diagnostics and native debugging

Run `runelle2 check path/to/app.runelle` for compile diagnostics. Locations
are one-based lines and byte columns. Tabs are preserved under the caret.
The scanner and parser use the original source bytes, including when
replaying a saved function body. A failed compile exits with status 2
and leaves any previous output untouched.

Recovery collects up to 16 diagnostics. Unknown names and calls, invalid
assignments and missing expressions at statement delimiters are recoverable.
The compiler discards recovered bodies before optimization and refuses to
write the module or its interface. Other failures, including structural
errors, may stop at the first diagnostic. Some internal checks report
`invalid program` at the current token.

## Checking several sources

Use the matching Stage-6 compiler and CLI from the same build. Place
`--keep-going` immediately after `check`.

```sh
runelle2 check --keep-going app.runelle tests.runelle --import-rmi value.rmi
```

The CLI checks 1–16 independent inputs in order. Each has a fresh compiler
process and a separate 16-diagnostic budget. All inputs share the same
target, library mode, requested Wasm input capability and explicit imported
interfaces. The command does not build dependencies or write artifacts.
Diagnostic names use sanitized basenames. The failure summary gives the
one-based input position to distinguish files with the same name.

Only this mode also recovers from a missing `=` before a numeric literal in
a local declaration and a missing grouping `)` before `;` or `}`. The parser
reports the missing token and leaves the next token for its enclosing rule.
Other structural errors can end that file early. After a compiler refusal
(status 2), checking continues with the next input and the batch still
fails with status 2. Missing files, invalid options and process failures
stop the command. Plain `check` and `build` keep their original diagnostics.

## Debug a program

Use a source file named `divide.runelle` in the working directory.

```text
fn divide(x: i64) -> i64 {
  let a = 40 + 2
  return a / x
}
fn middle(n: i64) -> i64 {
  return divide(n)
}
fn main() -> i64 {
  return middle(0)
}
```

```sh
runelle2 build divide.runelle -g -O0 -o divide
gdb -nx ./divide
```

```text
break divide.runelle:3
run
bt
continue
```

With `-g` alone the normal SSA optimizations run. Eliminated statements
may have no address. A fused operation uses the surviving instruction's
location. Add `-O0` to disable the optional SSA passes. CFG verification,
block parameter lowering, register allocation and instruction selection
still run. Both flags also work on `runelle2 run` and on the native
`rc6_3` object compiler. The compiler's direct static `--emit-exe` mode
rejects `-g`. Use the CLI build command to link a debug executable.

On Linux x64, `runelle2 run divide.runelle -g` exits with status 3 and
prints the following to standard error.

```text
trap 3
  at divide divide.runelle:3:12
  at middle divide.runelle:6:10
  at main divide.runelle:9:10
```

The compiler-generated safety and arithmetic trap handler follows up to 32 frames through exact same-object direct call
return addresses. It stops at indirect calls, foreign code and module
boundaries. On glibc Linux the C runtime also reports the source of a
direct call that reaches its safety or fatal trap handler. It matches a
return address from the first 32 unwound frames against a read-only table
of call sites supplied by the linker. Failure to find a match leaves the
exit code unchanged and emits no guessed location. The runtime does not
interpret ordinary API return codes as traps. Other C runtimes retain the
original exit behavior. The trace text is part of
the debug build's machine code and survives stripping. Rebuild without
`-g` for distribution.

## Scope and artifact privacy

| Object | Debug records | Link step |
| --- | --- | --- |
| Linux x64 and ARM64 ELF | DWARF 4 line table and subprograms | Keep debug sections when linking |
| Apple ARM64 Mach-O | DWARF 4 in __DWARF | Retain objects and use dsymutil |
| Win64 COFF | CodeView C13 procedures, lines and columns | Link with /DEBUG:FULL for a PDB |

Use GDB's `step`, `info args` and `info locals` or LLDB's `thread step-in`
and `frame variable`. The compiler records signed `i64` parameters and
mutable and immutable bindings. A scalarized struct
exposes its signed `i64` fields individually, for example `pair$left` and
`pair$right`. The names describe separate values. There is no addressable
struct or synthetic contiguous memory. A nested field such as
`state.box.q.b` appears as `state$box$q$b`. The name follows the original
type path within the existing four-level, eight-lane record limit.
Whole-object and lexical block DIEs are unsupported.

Parameter locations start after prologue moves. Other locations start
after the defining instruction. Each register or frame-relative range
ends at the last-use breakpoint. The same allocated home can hold
different values along different branches. A declaration can appear
unavailable outside its live range. Values with no provable home,
including rematerialized constants, skipped instruction boundaries,
definitions inside or after the first loop and intervals spanning an
early epilogue, have no
location even at `-O0`. Debuggers may describe these as optimized out.

For loops, a parameter or a value with a verified definition before
the first loop may retain one register or stack slot across the back
edge. Each stop reads the current contents of that home. A lifetime
extended to a loop-end marker ends just before the next instruction.
A value initialized in the loop cannot be inspected from the header.

A generated cleanup points back to its registration statement. Stepping
through a return, break, continue or closing brace may therefore move
backwards in the source before entering the deferred function.

Linux x64 and ARM64 ELF objects include DWARF `.debug_frame` records
for each compiled Runelle function from entry through the prologue and
all return paths. The CFA starts at the caller stack boundary and changes
to the frame pointer plus 16. At each pop or LDP the debugger recovers
callee-saved registers directly from their restored homes. Code after
an earlier return recovers the body rules.

Apple ARM64 debug objects emit one `__LD,__compact_unwind` record per
compiled function. The linker converts these to `__TEXT,__unwind_info`.
Frame mode recovers a caller at a call site from the saved FP and LR.
Complete register pairs occupy FP−8 through at most FP−80, above scratch
storage at FP−88. Both ARM64 debug targets save and restore
the same prefix of x19 through x28 to preserve instruction parity. Adjacent functions with identical
encodings can share a linked row. The compilation directory is `.` so a
linker can construct its debug map without a private build directory in
the compilation unit.

The compact records describe established frames. At partial prologues
and epilogues the debugger needs instruction analysis. Entry stubs,
trap handlers and exception handling are outside this coverage.

Windows x64 ordinary debug objects include version 1 unwind codes in
`.xdata` and image-relative function entries in `.pdata`. The compiler
records the PC after each nonvolatile integer or XMM store. Slots are
relative to the fixed body RSP. RBP still addresses local variables.
Every debug return restores the registers, adds the fixed allocation to
RSP, pops RBP and returns. This is the epilogue the Windows unwinder
recognizes, so `-g` can change instruction addresses. Release builds and
private C export routines keep their existing exits. Those exports use
a separate trap path with transient stack space and a carry flag.
The ordinary function records exclude entry and trap stubs. No exception
handlers or additional stack probing are installed.

Debug mode allows 200,000 source lines, 131,072 location
rows and 65,536 x64 trace sites per object, within the existing buffer and
function limits. The optional local, trace and frame tables add 3.5 MiB for up to 65,536
bindings and 131,072 save/restore events per object. CodeView uses a bounded pool of relocation pairs and omits a
location if its range or relocation count cannot be encoded.

The object carries only a sanitized basename. Letters, digits, underscores,
dots and hyphens survive. Other bytes become underscores. Use the debugger's
source search path to locate the original file. Distinct sources sharing
the same basename can be ambiguous. Source literals and identifiers still
belong to the program. External linkers can independently record absolute
paths. Link in a staging directory with relative object names and use
`-oso_prefix "$PWD/"` with ld64.lld or `/pdbsourcepath:C:\src` and
`/pdbaltpath:app.pdb` with lld-link. Inspect final artifacts before sharing.

## Reproduce the checks

Run `node --test tests/stage6-cli-incremental.test.js` on Linux x64.
Set `RUNELLE_RC6` to the newly bootstrapped compiler when using a shared
build directory. Set `RUNELLE_TEST_GDB` to an absolute GDB executable
path for live breakpoints and stack checks. Set `RUNELLE_TEST_LLDB_BIN`
to an absolute LLDB path for the cleanup stepping test. Set `RUNELLE_TEST_LLVM` to
an LLVM bin directory with unversioned tool names for additional DWARF,
dSYM, CodeView and PDB validation. Cross-link tests use an import
descriptor on Windows and dynamic lookup on Darwin. They inspect metadata
only. They provide no runtime execution evidence for those platforms.

### Native runner proof

Set `RUNELLE_DEBUG_PROOF=1` for both commands below. The first command
runs on Linux x64. The second runs on the host matching the requested
target using only the bundle emitted by that trusted build.

```sh
node tools/ci/stage6-cross-verify.js --emit-bundle stage6-cross-bundle
node tools/ci/stage6-cross-verify.js --target linux-x64 --verify-bundle stage6-cross-bundle
```

The standalone matrix uses the same steps for Windows x64, Apple
Silicon and Linux ARM64. The harness verifies the source fixture objects
against their build hashes before linking, executes the two-module program,
sets a source breakpoint, steps into the imported function, and checks
local values in both optimization modes. A second program steps from a
loop into its deferred cleanup. Stops at line 13 must show counter values
0, 1 and 2 and nested field values 7, 11 and 15. CDB can reject a line
with multiple statement PCs. The check selects the first statement in
the named procedure from the verified COFF object and checks the live
PDB source mappings. Linux uses GDB by default or LLDB
with `RUNELLE_TEST_LLDB=1`. macOS uses LLDB. Windows requires CDB or LLDB.
A missing debugger or unresolved breakpoint fails the native check.

The Windows job also links a fixed three-function program against an
SDK test driver. It calls `RtlLookupFunctionEntry` and `RtlVirtualUnwind`
on synthetic contexts for the actual linked functions. It checks caller
PC, stack, RBP, RBX and XMM14–15 at prologue and epilogue instruction
boundaries, including both exits of the conditional. These contexts
are never resumed. The driver separately calls the program normally.
The live debugger checks remain independent of the SDK checks.
