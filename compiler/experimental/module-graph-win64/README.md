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
