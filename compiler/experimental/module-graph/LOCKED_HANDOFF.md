# Locked package compilation handoff

Baseline [#347](https://github.com/Yuuzulight/Runelle/pull/347) at
055dc90395b7c52689b906fcb2ebaa257186ece9. This is a proposed boundary only.

**Resolver side.** Today [pkg/runner.js](../../../pkg/runner.js) calls
`assertOfflineOptions` then private `loadVerifiedSources`. For the future
locked path require `requireLockfile: true` and reject the unlocked option.
[verifyLockfile](../../../pkg/lockfile.js) returns verified byte maps,
canonical lockfileDigest and resolvedOrder. The runner decodes the root
entry, then stdlib modules and package modules in resolved order from
those maps. Public checkPackage and runPackage return metadata and,
for run, a value. Neither exposes that source snapshot.

**Compiler side.** At the same internal boundary where checkPackage calls
pure.parse, pass the already decoded `entrySource` and `librarySources`
directly to one existing build-only entry. Keep verification and compilation
in one operation. Never reopen paths from checkedModules or packageDirs.
Keep root name/version, entry, ordered checkedModules, resolvedOrder,
lockfileDigest, selected profile, target, result type and artifact hash
together as evidence. Package identity is independent of case-sensitive
module headers. Keep all libraries, including any unused ones that the
source linker must reject.

| Existing entry | Third argument | Result |
| --- | --- | --- |
| [typed-slots/source.js](../typed-slots/source.js) compileModule16 | linux-x64 | type, object |
| [typed-wasm/index.js](../typed-wasm/index.js) compileModule16 | wasm32-unknown-unknown | type, bytes |

**Acceptance boundary.** Use one through sixteen libraries, up to sixteen
functions including entry, twelve frames and the existing [source and fuel
limits](MODULE16.md). A valid package can exceed these limits. Do not fall
back to unlocked sources or another compiler. Compare direct and locked
bytes from the same snapshot. Require tampered inputs to fail before emission
and a post-verification file change to leave that snapshot unchanged.
Windows currently has a fixed replay only. No package command or resolver
change is included here.
