# Physical package qualification handoff

This probe covers [the #225 package snapshot](https://github.com/Yuuzulight/Runelle/tree/326601927646636ce80766e0d95b49beba2f986b). Keep its trusted checkout with this isolated tools directory. Use clean LF bytes, trusted native Node 22.13+ and private local paths under exclusive control. Never use shared writable prefixes, injected Node options or unreviewed executables. The probe installs nothing. It has no CI trigger, network step or tool discovery.

From the reviewed probe checkout record the actual probe commit and tree separately. Require empty status and compare against the reviewed draft. The report pins the **package reference** commit and tree and hashes the probe, runtime executable and installed bytes. It cannot infer a builder's history or prove hardware from package contents.

```
git log -1 --format="%H %T"
git status --porcelain
node tools/qualification/smoke.js --plan
```

## Prepare on a trusted builder

Use fresh sibling directories. Run only rows matching the host. The first and last commands copy source. The two optional image commands require the [existing independently checked builders](../statistics/README.md), GNU binutils on Linux or MSVC x64 and Windows SDK on Windows. Record actual assembler/linker and SDK versions and build logs separately. Stop if a build misses its complete image pin.

| Builder | Command |
| --- | --- |
| Linux or Windows x64 | `node tools/statistics/stage.js "../Source package"` |
| Linux x64 | `node tools/statistics/stage.js --linux-image "../Image package"` |
| Windows x64 | `node tools/statistics/stage.js --windows-image "../Image package"` |
| Intel or Apple Silicon Mac | `node tools/macos/setup.js "../Mac package"` |

## Repeat offline on each physical target after feature freeze

Move each complete directory to a fresh private location with spaces on the matching host. Adjust paths below. Disconnect networking for the offline claim. Use the trusted probe checkout for fixtures. The child runs the installed entry with the current Node from an unrelated temporary directory and an isolated search path. No compiler is required at runtime.

| Target | Required invocation | Scope |
| --- | --- | --- |
| Linux x64 and Windows x64 | `node tools/qualification/smoke.js source "../Source package"` | Packaged cli.js interpreter |
| Both x64 image targets | `node tools/qualification/smoke.js image "../Image package"` | Image inventory and interpreter |
| Both x64 image targets | `node tools/qualification/smoke.js image "../Image package" --native` | Interpreter plus pinned statistics ELF or PE via the installed adapter |
| macOS x64 and arm64 | `node tools/qualification/smoke.js macos "../Mac package"` | Full runelle-cli installation via Node, interpreter only |

Save JSON outside the prefix. Require exit 0, passed, complete and six checks (ten with native). Plan-only launches nothing and cannot qualify a host. Verify sum check and result 10, statistics sample, empty and 256 nines, then expected InputLimit at 257 bytes for each route. Each child has 15 seconds and 64 KiB per stream. Inventory SHA-256 covers UTF-8 JSON of sorted [relative name, file SHA-256] pairs, checked before and after. Extra, missing, symlinked or altered files fail closed. On failure retain the phase and stop. Never replace an image pin to get a pass.

Record UTC, OS edition/build, CPU family, native process architecture, physical vs hosted, offline isolation, package provenance and report digest. Exclude serials, usernames and machine names. Require separate physical Intel and Apple Silicon Macs without Rosetta, Windows x64 and Linux x64 without translation or VMs. Hosted results count only as rehearsal. Recheck pins and repeat on the final reviewed release tree. This does not qualify shell launchers, signing, source compilation, arbitrary programs, Wasm or a standalone Node-free distribution.

## Independent gates

- Apple native arm64 [0aa2da6101eccacb646c94d266770fc9df69f8d5](https://github.com/Yuuzulight/Runelle/tree/0aa2da6101eccacb646c94d266770fc9df69f8d5/experiments/darwin-leaf) needs its own reviewed checkout, offline check and separate fixed-fixture native validation. No Mac native statistics claim.
- Windows C FFI [#230 snapshot 3a207a0ed893bf676f97e024e56d759c97325732](https://github.com/Yuuzulight/Runelle/tree/3a207a0ed893bf676f97e024e56d759c97325732/compiler/experimental/static-c) has a separate offline PE check. Caller review, runtime and negative mismatch evidence remain independent requirements.
- Doctor and formatter drafts #228, #229 and #233 are outside this snapshot. No evidence transfers between trees.
