# Bounded source graphs on Windows x64

This opt-in replay uses all 40 [generated programs](../module-graph/README.md)
from #342 at 429f5e3 and the unchanged Win64 object writer and
[PE checks](../module-runes-win64/verify.js) from #333. There is no new
source loader. The command accepts exactly one platform flag and takes
all module strings from the existing generator in memory.

From a trusted checkout root, use Node on Linux x64 with GNU binutils
for the offline command. Use Windows x64 with Visual Studio C++ tools
and the Windows SDK for the second command.

```sh
node compiler/experimental/module-graph-win64/proof.js --offline
node compiler/experimental/module-graph-win64/proof.js --windows-x64
```

## Checks

Each graph has five to seven libraries. The typed slot planner checks
the same bounds as #342 before the scalar writer sees the IR. A ninth
function still runs in the interpreter but fails this compatibility
check. The replay enforces this restriction. The writer stays unchanged.

The two branches import different rate functions from Tax and tax.
A second source generator uses only chain lengths and the test mode to
build a single-unit control with distinct function names and literals.
Its checked IR must match the graph exactly. The interpreter runs both
sources against the graph's arithmetic and first-fault model. All 300
library supply orders must preserve IR and COFF bytes per graph.
Refusals include missing and duplicate imports, implicit re-export,
private constants, module and initializer cycles and incorrect types.

On Linux, GNU as independently assembles each control for byte comparison
against the COFF section. Both commands check section metadata, symbols
and relocations. Before any Windows link, the complete ordered digest
of names, types, expected results and COFF hashes must match the Linux
pin in proof.js. Every program is linked twice with MSVC. The entry code,
kernel32 calls and import targets are checked, then the second image must
match byte for byte before execution. Temporary artifacts stay in a private
test directory removed on exit.

Expect ten signed Int results, ten Bool results, ten Division faults and
ten Overflow faults. For each pair of competing faults, only expression
order changes. The existing process ABI returns one eight-byte word at
10,000 fuel. No remaining-fuel or variable-budget Windows claim is made.
The [Linux and Wasm replay](../module-graph/proof.js) separately checks
all 10,001 budgets per program.

## Recorded execution

[Hosted Windows x64 job](https://github.com/Yuuzulight/Runelle/actions/runs/52682062879/job/163038272787)
passed at 67c58eeb69bc4caa6d2006f5f9bc367d6bec995c on Windows Server
2022 with Node 22.24.0, MSVC 14.44.35207 and SDK 10.0.26100.0.
The log includes all 40 PE hashes and observed words. The ten Bool
results comprised six true and four false. The ordered digest matched
the offline check. Only these replay notes were added after the run.

## Separate 16-function replay

From the same checkout root run the first command on Linux and the second
on Windows. The original flag alone selects the 40 earlier cases.

```sh
node compiler/experimental/module-graph-win64/proof.js --offline --module16
node compiler/experimental/module-graph-win64/proof.js --windows-x64 --module16
```

The wider replay verifies the old digest and identical COFF for all 40
original programs before checking [#347's 33 programs](../module-graph/MODULE16.md)
in 410 library orders. Only the latter 33 execute in this mode. The gate
calls lowerModule16 on the same immutable sources before the unchanged
scalar Windows writer. It rejects 17 functions and 13 active frames.

The fixed graph functions take no parameters. Each internal call uses an
eight-byte return address and saved RBP. Binary expressions hold the left
operand during the right and push both before arithmetic. Counting both
conditional arms conservatively gives a peak of 288 private stack bytes
across the larger corpus. The writer restores the entry stack before
aligning it and reserving the separate Windows call area. This bound
excludes OS calls and is specific to these bodies. The existing result ABI
reports one word after at most 10000 fuel. It cannot report fuel remaining.

[Windows x64 job](https://github.com/Yuuzulight/Runelle/actions/runs/52682820564/job/163040769332)
at 7f948dfabd4f2a724b30f7c094c3b2fb82ce2b3d passed with Node 22.24.0,
MSVC 14.44.35207 and SDK 10.0.26100.0. Eight Int, eight Bool, eight
Division, eight Overflow and one Limit result matched. The deepest
16-function diamond returned -15, false, Division and Overflow. The
fanout exhausted fuel and returned 2147483650. Only documentation changed
after execution. See the [locked package handoff](../module-graph/LOCKED_HANDOFF.md).
