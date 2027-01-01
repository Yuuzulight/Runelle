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

Only compiler-generated safety and arithmetic traps have this reporting
path. It follows up to 32 frames through exact same-object direct call
return addresses. It stops at indirect calls, foreign code and module
boundaries. Failures inside C runtime functions keep their original exit
behavior. No extra runtime library is needed. The trace text is part of
the debug build's machine code and survives stripping. Rebuild without
`-g` for distribution.

## Scope and artifact privacy

| Object | Debug records | Link step |
| --- | --- | --- |
| Linux x64 and ARM64 ELF | DWARF 4 line table and subprograms | Keep debug sections when linking |
| Apple ARM64 Mach-O | DWARF 4 in __DWARF | Retain objects and use dsymutil |
| Win64 COFF | CodeView C13 procedures, lines and columns | Link with /DEBUG:FULL for a PDB |

Records describe source locations and function extents. Local variable
values, full type information and platform unwind tables are outside this
implementation. Debug mode allows 200,000 source lines, 131,072 location
rows and 65,536 x64 trace sites per object, within the existing buffer and
function limits.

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
path for live breakpoints and stack checks. Set `RUNELLE_TEST_LLVM` to
an LLVM bin directory with unversioned tool names for additional DWARF,
dSYM, CodeView and PDB validation. Cross-link tests use an import
descriptor on Windows and dynamic lookup on Darwin. They inspect metadata
only. They provide no runtime execution evidence for those platforms.
