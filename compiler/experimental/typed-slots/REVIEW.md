# Checked typed IR opt-in review

The tested compiler ends at **535fca21fb9dd003ab74982b9cd8144ab9a4a266**, tree **12cc3803e416efa4dd093bddb762a7d5c96c9187**. Later review commits add qualification tooling and documentation only. This bounded source experiment leaves the standard CLI, language, ABI, bootstrap and production defaults unchanged.

All commands below run from a trusted checkout root with Node 24. The experimental builders read bounded checked source on stdin and emit bytes or assembly to stdout. Append --optimize after --two-repeats to fold values. Use a fresh destination and binary-safe redirection. No builder accepts a caller's binary to execute.

| Output | Command after node compiler/experimental/ | Execution evidence |
|---|---|---|
| [Linux x64 ELF](LINUX_PAIRS.md) | typed-slots/source.js linux-x64 --two-repeats | 68 historical objects × 160 budgets plus 44 two-site objects × 70, linked with a trusted C caller |
| [Static Linux x64](IMAGE.md) | typed-slots/image.js linux-x64 --two-repeats | 26 historical and 44 two-site entire image hashes preserved, two calls per image at 10,000 fuel |
| [Windows x64 COFF](WINDOWS.md) | typed-slots/win64-source.js windows-x64 --two-repeats | [112 MSVC programs × 70](https://github.com/Yuuzulight/Runelle/actions/runs/52662882991/job/162975348773), [1,680 canary calls and 476 virtual unwinds](https://github.com/Yuuzulight/Runelle/actions/runs/52663471897/job/162977261059) |
| [Intel Mach-O](DARWIN.md) | typed-slots/darwin-source.js darwin-x64 --two-repeats | [112 signed programs × 169](https://github.com/Yuuzulight/Runelle/actions/runs/52664353809/job/162980174936) |
| [Apple Silicon assembly](DARWIN.md) | typed-slots/a64-source.js darwin-arm64 --two-repeats | [112 signed programs × 169](https://github.com/Yuuzulight/Runelle/actions/runs/52665152802/job/162982829130) |
| [Direct Wasm](../typed-wasm/TWO_REPEATS.md) | typed-wasm/source.js wasm32-unknown-unknown --two-repeats | V8 executed 68 historical source modules and 39 additional IR modules × 160, plus 44 two-site modules × 70. No second engine claim. |

The 112 source cases are 34 prior and 22 two-site sources in both modes. The Mac grid is the union of the 160 and 70 grids. Frozen [Rust and Rust-to-Wasm probes](../typed-parity/README.md) supply prior reference evidence. The separate two-site Rust comparison used the generated reference implementation at 70 budgets. Rust was not rebuilt by this review. The new guard pins ordered records from the earlier runs. It hashes the specified JSON fields in order, excluding tool-specific signed images. Whole-image hashes are enforced for the Linux static contract.

Windows register tests cover preserved integer and XMM lanes and call-boundary RSP. Windows virtual unwinding used actual linked addresses with constructed contexts. Live exception handling and asynchronous stack walks remain unverified. Apple Silicon dynamically tested x19/x20 and the stack relation, with static restrictions on other preserved registers. Intel and Linux do not claim that same full register-canary coverage. Signed Mac and Windows replay trusts local tools and host code. The trusted harnesses qualify only their fixed cases.

## Qualification without silent skips

Frozen #258 registers 14 Linux-only skips on non-Linux hosts, incompatible with tools/verify-m1-m2-parity.js. A green ordinary Node job alone cannot certify native backends. This separate test correction leaves that verifier unchanged. [The applicability manifest](platform-cases.json) lists 37 portable tests, 14 mandatory Linux tests and 14 new cross-target checks on every host. All 12 files stay discoverable. Linux runs 65 tests, including the original 14 unchanged bodies. Missing Linux tools now fail the linker-damage test. Other hosts run 51 tests and explicitly name the 14 cases assigned to the required Linux job. Those Linux results must never be attributed to a Mac or Windows run.

Run [typed-qualification.yml](../../../.github/workflows/typed-qualification.yml) on a reviewed combined commit via a fresh qualify/typed-ir/ branch without CI-skip directives. Require all four matrix jobs on that same commit. Each checks ordinary discovery for all typed files, runs them through the existing zero-skip TAP parser and requires exact case names. It then executes its own native probes and validates each record digest and observation total. Linux additionally runs V8. Missing, duplicate or unexpected test names, skipped tests, zero or wrong totals, changed pins and failed subprocesses are fatal. This targeted workflow does not run the entire repository suite or confer full M1/M2 certification.

    node compiler/experimental/typed-slots/qualify.js linux-x64

Other hosts are win32-x64, darwin-x64 and darwin-arm64. Use Node 24, GNU binutils and cc for Linux, a Visual Studio 2022 x64 Native Tools prompt on Windows, and native Apple command-line tools plus the macOS SDK on Macs.

## Combining with standalone work

Use #219 df5f6756edb3365d3a89fb5b16682f50419ead0e as the common ancestor. This review already contains #244 → #250 → #252 → #255 → #256 → Intel 7425e70 → documentation 96b2672 → Apple Silicon 535fca2. Do not apply those patches twice. The exact commit and tree pairs are listed below in dependency order.

For #253 at 5d762ff0fa2ec0f54fb8bcccf6ccc817e5f9c537 or its #257 descendant 310dfa227d661d184d945508ba2c2439a815be53, first compare the current base and paths. The review delta from #219 adds only compiler/experimental/typed-{slots,wasm,parity} and three typed workflow files. Preserve the standalone CLI, runelle/pure.js, runelle/check.js, readelf/objdump checks, manifests and library changes. Check the single additive diff against a disposable checkout and stop on any collision. Rerun the targeted guard on the assembled tree because shared parsing changed. The Linux static typed probe has its own ABI and does not replace the standalone Linux verifier.

    529bb0aa9cf6d83c5f2710e97eba97d6a5a9648d 6cbe28b27ed444da6c043ef3bfe21eb8c8e51c87
    5902395feeeb6523ca6d87c9d697be819247d780 ec61be251d73d5bf2b53f0210a652fcdeafadd91
    ba83be2c8c736e0f6607bb0ef5da43829e4872f0 8c3e0711d27bdf47431c14d5ed2f6959adaea27d
    3ea0e90dd76a04d4846817e8ce4db8615925720b 1f2edfa4d7f3bbd1e67f26554a918a3df8039270
    216d5b39fdd2b032525452738d17981ca0fd843b b0678f8dc97c28dcc7a46d747769e38dffded32f
    3f297659369b6dd4255b9aa829766c0c500a77f8 ac0b3e28720ad399e90984b1905c14685bb4e7a1
    e5051a4421e3e0099ce14fa828e235ee5fdcf432 69e40f636af186f4f2a8056028e5c6ffb5b65e16
    74fee5a0b135b97ee3f2589daffb8a25f746e6ad 549fdef85decb8ad193c20618b7c21d4c3216d17
    ee528c20beac795306bfbf8c86a09cd8fcd54127 1d68c53be7aed1aa08f2633a3abaff74b5f088f2
    7425e701b64760e7eaa639eb6342b5af460c21c9 32d09a37e98ca293d57937d5b41eb8589e1fae4b
    96b26723ee49eaa9a24e93c76e3e7d8b8b091255 1cbce9b858dfcaacea6533c6ea950d4c01a6c29f
    535fca21fb9dd003ab74982b9cd8144ab9a4a266 12cc3803e416efa4dd093bddb762a7d5c96c9187

The qualification wrapper and workflow were added at ab525d9cdbef7b000792c573bcffcbecb7d1c9cf (tree 2a92851f2798d8357cc69440c5e9f94ec9b11084). An isolated archive of #257 with the additive changes through that commit passed the Linux wrapper, including all 70 images and both Wasm replays. No branch was merged. The final documentation commit skips the unrelated general CI matrix. Hosted results in the table belong to the linked commits, not a combined release.
