# Private scalar module constants on Windows x64

Fixed development replay on #327 (429945e), using #323's checked
`lowerModulesWithConstants` and the existing Windows scalar COFF encoder.
Only exported scalar functions cross units. Each Int or Bool constant
remains private. No change to ordinary CLI routes, the language or the ABI.

From the checkout root with a trusted Node 22.24 or 24 installation, run the first
command on Linux x64 with GNU binutils and the second on Windows x64 with
Visual Studio C++ tools and the Windows SDK.

```sh
node compiler/experimental/module-runes-win64/proof.js --offline
node compiler/experimental/module-runes-win64/proof.js --windows-x64
```

Neither command takes input paths, source text, binaries or custom options.
Both check the stock CLI on the [pricing example](../module-runes/README.md)
for OK and 47. Native must refuse with UnsupportedModules. Build must
leave no file and report UnsupportedModules on Linux. On Windows this
checkout routes build to the macOS target guard before parsing.

Both commands check cycles, typing, visibility and contract refusal.
They compare COFF against hand-written single-unit controls, reversed
library order and five pinned SHA-256 digests. The interpreter supplies
a separate outcome check. The last two cases reuse #327's two different
private functions called f and constants called n. Only operand order
changes which fault arrives first.

| Case | Expected signed 64-bit output |
| --- | ---: |
| Pricing | 47 |
| Policy | 1 (true) |
| Bump | 2147483648 (Overflow) |
| Left first | 2147483649 (Division) |
| Right first | 2147483648 (Overflow) |

Linux independently assembles the inline controls with GNU as, combining
the existing reference's private frames with a Windows process entry.
The entry restores and aligns the stack, reserves 64 bytes including
32 bytes of shadow space, passes the fifth argument at +32 and keeps the
result and written count at +40 and +48. Compare the full text including
zero call displacements. Check the section, symbols, REL32 records and
string table separately. No PE execution on Linux.

Windows checks the exact pinned objects before MSVC linking. The PE
check locates the console entry in the sole executable section, checks
the three call displacements through their import thunks to kernel32,
and compares every other entry and helper byte. A changed entry byte
must fail. A second link must reproduce the same image before execution.
Require a successful process exit and exactly eight stdout bytes.
This covers the process entry and its Windows calls only. Private scalar
frames use the compiler's internal convention. The checks assume a
trusted SDK and linker and apply only to the fixed programs.

## Recorded replay

[Windows Server 2022 hosted job](https://github.com/Yuuzulight/Runelle/actions/runs/52680321035/job/163032563167)
passed at f76f74dc3a62930fbee2959baa866d315bad3f42 with Node 22.24.0,
MSVC 14.44.35207 and Windows SDK 10.0.26100.0. The log records the five
COFF and PE digest pairs and results in table order. The independent
offline check ran with Node 24.22.3 and GNU binutils 2.44.
