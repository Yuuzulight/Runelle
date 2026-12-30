# Checked private constants on Intel Darwin

This fixed replay builds the [five Windows fixtures](../module-runes-win64/cases.js)
from frozen #333 at f5a0f88. The experimental darwin-source module adds
`compileModulesWithConstants(entry, libraries, 'darwin-x64')` returning
`{type, object}`. Only checked scalar functions cross units. Supply trusted
source strings and a nonempty explicit library list. The existing typed
slot bounds still apply. No resolver, syntax, CLI default or ABI changes.

## Replay

Run from the checkout root with Node 24. Linux x64 uses GNU binutils.
The optional second command also needs Debian's system libLLVM 17 and
19 and Python 3. No executable is linked or run by either offline check.

```sh
p=compiler/experimental/module-runes-darwin
node "$p/proof.js" --offline
python3 -I "$p/offline.py"
node --test compiler/experimental/module-runes/profile.test.js compiler/experimental/module-runes-wasm/proof.test.js compiler/module-profile.test.js compiler/experimental/typed-slots/darwin.test.js compiler/experimental/typed-slots/a64.test.js
```

On genuine Intel macOS with Apple command line tools and the macOS SDK use

```sh
node compiler/experimental/module-runes-darwin/proof.js --darwin-x64
```

The fixed command checks stock check-modules and run-modules for OK and
47 and requires native and build to reject the entry with UnsupportedModules.
It rejects cycles, invalid types, private or missing exports, aggregate data,
geis contracts, Bytes input and wrong targets. Reversed library order and
hand-written single-unit controls must reproduce the same Mach-O objects.

## Verification boundary

GNU as independently assembles each inline control via the reference IR
visitor and the Intel ABI caller. The proof pins the resulting text,
checks Mach-O metadata and rejects a flipped instruction byte. On Intel
the caller tests RBP, RSP, RBX and R12 through R15 around the typed call.
The host reads the two-word result in RAX and RDX. Before execution the
proof checks the ad-hoc signature, architecture, executable section and
both symbol bodies including the caller's resolved displacement.

| Case | Expected result | Visits to first outcome |
| --- | --- | ---: |
| Pricing | 47 | 9 |
| Policy | true | 7 |
| Bump | Overflow | 5 |
| Left first | Division | 6 |
| Right first | Overflow | 6 |

At each fuel budget from 0 through 10000 the expected record is Limit
with zero remaining below the visit count, otherwise the listed outcome
and the budget minus that count. The two order tests use distinct private
functions and constants named f and n in both libraries.

The Linux LLVM replay validates the arm64 Mach-O sections, function symbol,
instruction count and absence of relocations and compares the two versions'
text bytes. It also compares the Intel caller bytes with GNU as. The Intel
job cross-assembles arm64 twice and checks its bridge separately. No arm64
execution or Apple Silicon runtime qualification is included.

[Single Intel job](https://github.com/Yuuzulight/Runelle/actions/runs/52680834412/job/163034255350)
targets 38a1dd8. A queued job provides no native execution evidence.
