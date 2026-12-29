# Post-1.0 integration staging checklist

**Planning only, no approval to merge.** Snapshot of open draft heads against
released main `fc568f752a98d31c1ed78c643219c28623324f89` on 29 December 2026.
The listed heads and file overlaps are observations, not an assertion that
all drafts are qualified, conflict-free or suitable for release. Recheck the
actual head, parent and status of each selected draft before integration.
Do not rebase or merge the existing PRs as part of this documentation change.

## Proposed staging lanes

| Lane | Exact draft snapshot / dependency | What to preserve |
| --- | --- | --- |
| Windows direct scalar CLI | [#63](https://github.com/Yuuzulight/Runelle/pull/63) ([`355b4e7f`](https://github.com/Yuuzulight/Runelle/commit/355b4e7ff0a9e8b037c5adedcf17f181919a767e)) on main | Discover installed Visual Studio editions and maintain explicit linker/SDK overrides. Independent of the private bootstrap. |
| macOS scalar CLI | [#65](https://github.com/Yuuzulight/Runelle/pull/65) ([`83a32442`](https://github.com/Yuuzulight/Runelle/commit/83a32442462e7b3d7e7619892ecf3c53143ca844)) on main | Single checked parse for Rust-backed app build. Preserve public emitter shape and generated text; separate benchmark does not qualify the bootstrap. |
| Windows experimental native compiler | [#67](https://github.com/Yuuzulight/Runelle/pull/67) ([`ff202c2d`](https://github.com/Yuuzulight/Runelle/commit/ff202c2df703fa14fa5de8f72ffd6201bfd45f10)) → [#68](https://github.com/Yuuzulight/Runelle/pull/68) ([`8eb39385`](https://github.com/Yuuzulight/Runelle/commit/8eb3938521ee31b54103b3c5a6b5c1a3c6fd9fe7)) → [#69](https://github.com/Yuuzulight/Runelle/pull/69) ([`74afb36a`](https://github.com/Yuuzulight/Runelle/commit/74afb36afcd52566f7dd6644db16d8b0d8cc1737)) → [#70](https://github.com/Yuuzulight/Runelle/pull/70) ([`3cc31726`](https://github.com/Yuuzulight/Runelle/commit/3cc3172689d9afa00b0a456f91c5f7b3dd987343)) → [#75](https://github.com/Yuuzulight/Runelle/pull/75) ([`f9b74372`](https://github.com/Yuuzulight/Runelle/commit/f9b74372be321e7c8bad0de6ace0bd01acd2e218)) → [#79](https://github.com/Yuuzulight/Runelle/pull/79) ([`473c10ce`](https://github.com/Yuuzulight/Runelle/commit/473c10ce236859f924e22774654a37362664b96f)) → [#81](https://github.com/Yuuzulight/Runelle/pull/81) ([`e2272934`](https://github.com/Yuuzulight/Runelle/commit/e2272934c5dd0344ca896884ce4d569a316f9594)) → [#82](https://github.com/Yuuzulight/Runelle/pull/82) ([`bbbc43c9`](https://github.com/Yuuzulight/Runelle/commit/bbbc43c92a477893db1ecc52738c641faa2bcba0)) → [#84](https://github.com/Yuuzulight/Runelle/pull/84) ([`c8bb7475`](https://github.com/Yuuzulight/Runelle/commit/c8bb7475c062dbcebadb3c785ea41fa520c69843)) → [#86](https://github.com/Yuuzulight/Runelle/pull/86) ([`b4910ab0`](https://github.com/Yuuzulight/Runelle/commit/b4910ab0640fab0088e2aeef75e6923da4090bdb)) | Post-1.0 bounded mutable-local profile only; stack locals, literal/local operands, shared trap, compare fusion, register cache, conditional-safe expression/lexical/normal-return range proofs and edge refinement. No loop invariant or general branchless optimization implied. Choose highest **explicitly reviewed and qualified** tip; do not merge each intermediate commit stack separately. |
| Windows independent arithmetic and dialect fork | [#66](https://github.com/Yuuzulight/Runelle/pull/66) ([`51e8fe2c`](https://github.com/Yuuzulight/Runelle/commit/51e8fe2cdc3fbfa497dc899bad1a9f178d88bbcf)) on main; [#71](https://github.com/Yuuzulight/Runelle/pull/71) ([`c69e950b`](https://github.com/Yuuzulight/Runelle/commit/c69e950b06c2afcca457cefdbbf604f0c2a1bd3f)) forks #70 | #66's immediate RHS change is already represented in #68; do not apply it twice. #71's opt-in `vessel`/`alter` aliases diverged before #75; port only the reviewed alias patch onto a chosen later stack, preserve existing spellings and compatibility. |
| Pure spell syntax stack | [#72](https://github.com/Yuuzulight/Runelle/pull/72) ([`575a8d20`](https://github.com/Yuuzulight/Runelle/commit/575a8d2018d8d95f46bd2af567e1a5aaf7f4b53f)) → [#76](https://github.com/Yuuzulight/Runelle/pull/76) ([`bfce9bcb`](https://github.com/Yuuzulight/Runelle/commit/bfce9bcbcd69c35f2d784f1e0401e0fd62b9ea60)) → [#78](https://github.com/Yuuzulight/Runelle/pull/78) ([`39f258f0`](https://github.com/Yuuzulight/Runelle/commit/39f258f07a3ee5133642d91fa672b516543ba5af)) | Contextual `invoke`/`geis`; experimental `system wards` runtime guard; experimental `system weaves` restricted unary composition. Ghost geis is not runtime validation, ward has only documented interpreter/profiler scope, weave is checked composition, not implicit scheduling or authority. |
| Host-job spell syntax stack | [#73](https://github.com/Yuuzulight/Runelle/pull/73) ([`bcb3f44d`](https://github.com/Yuuzulight/Runelle/commit/bcb3f44dd7e1a387107b9e40727ec085a406e6c5)) → [#77](https://github.com/Yuuzulight/Runelle/pull/77) ([`343ecb54`](https://github.com/Yuuzulight/Runelle/commit/343ecb54d946d19c250ec1ed6b04bb3608aca066)) | Contextual `release` drop alias and narrow `authority` marker for existing grants. Neither grants new permissions or introduces CLI release. Preserve grant, ownership, host authorization and diagnostic contracts. |
| Spell design | [#74](https://github.com/Yuuzulight/Runelle/pull/74) ([`a6b40c81`](https://github.com/Yuuzulight/Runelle/commit/a6b40c81614d7a343e120b0ae00927fd6daa205c)) on main | Non-normative design proposal. Do not promote designs, unsupported forms or draft aliases into release grammar without integration and evidence. |
| Report-only enhancement | [#80](https://github.com/Yuuzulight/Runelle/pull/80) ([`78cb166d`](https://github.com/Yuuzulight/Runelle/commit/78cb166d9c8a32371e0ae1576a2024e1f1c22edb)) on main | Explicit full-checkout `enhance FILE --report` experiment; not production codegen, benchmark, proof or source mutation. Existing shipped CLI remains disabled for this verb. |
| Benchmark evidence | [#64](https://github.com/Yuuzulight/Runelle/pull/64) ([`6f0c83a7`](https://github.com/Yuuzulight/Runelle/commit/6f0c83a7d1e46c561f4d38c6814fbeaa41936495)) on main | Diagnostic harness, fixed inputs and independent oracle, exact compiler/host identities. Keep resource-bounded workflows opt-in and results separate; incomplete Zig download is not a competitor measurement. No public performance claims from cross-host runs. |
| Application feasibility | [#83](https://github.com/Yuuzulight/Runelle/pull/83) ([`1df08f91`](https://github.com/Yuuzulight/Runelle/commit/1df08f91c66a961ee4c94b5b399b4c158306e880)) → [#87](https://github.com/Yuuzulight/Runelle/pull/87) ([`ffcf3f3e`](https://github.com/Yuuzulight/Runelle/commit/ffcf3f3e67b9b3ba8b45fd2dcee2b534985d1abe)) | Test-only bounded PCM16 and premultiplied BGRA examples using the existing interpreter. Neither integrates Mana/Sylphira, accelerates a product, or demonstrates an application-native backend. |
| Coder evaluation | [#85](https://github.com/Yuuzulight/Runelle/pull/85) ([`04a8e3a0`](https://github.com/Yuuzulight/Runelle/commit/04a8e3a0c2d9a0b179e9632a5b84495873618bd4)) on main | Synthetic test corpus and held-out scoring protocol only. No actual model benchmark, training or coding-agent integration. |

A future direct Linux emitter is a separate review lane, not presumed present
in the released baseline or this draft snapshot. Use its eventual reviewed
head and target-specific ABI evidence, not inferred support from Linux Rust
parity.

## Concrete overlaps to inspect

These are exact shared changed paths from the draft PR file lists at the
snapshot above. They identify required integration review, whether or not
Git reports a textual conflict.

- **Native bootstrap stack:** #66/#67/#68/#69/#70/#71/#75/#79/#81/#82/#84/#86
  all touch `bootstrap/compiler.runelle` and/or `bootstrap/README.md`.
  The stack from #67 through #86 evolves the same emitter. Preserve strict
  decoder code in `bootstrap/check-r14.ps1`, verification in
  `bootstrap/verify-mut.js`, and the actual regression fixtures; #66 has
  a separate `bootstrap/verify-immediate.js`, while #67/#66 both change
  `.github/workflows/ci.yml`. In particular #68/#70/#79 overlap
  `bootstrap/fixtures/mut.json`; #68/#66 overlap
  `bootstrap/fixtures/immediate.json`; #69/#79 overlap
  `bootstrap/fixtures/local-rhs.json`; #70/#81 overlap
  `bootstrap/fixtures/overflow-trap.json`; #81/#82/#84 overlap
  `bootstrap/fixtures/expression-range.json`; #82/#84 overlap
  `bootstrap/fixtures/local-flow.json`. Keep #71's
  `bootstrap/fixtures/dialect-aliases.json` on the chosen integrated
  emitter rather than replacing a later verifier with an older one.
- **Pure dialect/backend controls:** #72/#76/#78 all change
  `runelle/pure.js`, `SYSTEM.md`, `MIGRATION_AND_VERSIONING.md`, and the
  macOS checksum manifest. #72/#78 both change
  `compiler/verify-native.js` and `compiler/verify-pure.js`. #76/#78 both
  change `DIAGNOSTICS_SCHEMA.md` and `tools/profiler/profiler.js`.
  Preserve the existing spelling compatibility and explicit scope.
- **Windows direct CLI and pure dialect:** #63 and #72/#78 touch
  `compiler/verify-native.js`. #63 also changes `README.md`, which this
  support-documentation draft updates. Resolve documentation to describe
  the actual selected head, not a future capability.
- **Host job aliases:** #73/#77 both change `runelle/check.js` and the
  macOS checksum manifest. Preserve the verified drop alias and explicit
  authority-marker restrictions; confirm pure parser restrictions remain.
- **macOS app, CLI, checksum boundary:** #65 changes `compiler/pure.js`,
  `tools/macos/app.js`, and `tools/macos/SHA256SUMS`; #80 changes
  `cli.js` and the same manifest. #72/#73/#76/#77/#78 also edit that
  manifest. A combined tree must compute the correct manifest for the
  final selected source, not concatenate manifest patches. Do not change
  release checksums or publish a release during staging review.
- **Current support documentation:** #72 modifies
  `COMPATIBILITY_1_0.md`, `MIGRATION_AND_VERSIONING.md`,
  `SPEC_1_0.md`, `SYSTEM.md`, `VERIFICATION.md`; #76/#78 modify
  `SYSTEM.md` and migration/diagnostics docs. This documentation draft
  deliberately anchors released capabilities and must be updated separately
  if any experimental profile is later integrated. #63 README overlap is
  described above.
- **CI and bench policy:** #64 introduces its own benchmark scripts and
  workflows; #65 has isolated macOS measurement workflow;
  #66/#67 overlap the normal CI definition. Ensure benchmark-only
  diagnostics cannot run automatically on every compiler/documentation
  update. Keep the previously measured raw evidence linked to its exact
  unmerged source/compiler/host, not a later integrated commit.
- **Independent example/tool lanes:** #83/#87 and #85 currently add
  distinct test/example/tool paths. Still verify their source APIs against
  the combined interpreter and keep their resource/effect boundaries
  documented; no assumption of conflict-free behavior from paths alone.

## Qualification gate (future approval required)

1. **Select and freeze inputs.** Get explicit approval for one proposed
   integration branch and selected head set. Verify all parents, exact
   source/file hashes, draft statuses and targeted CI logs; don't infer
   readiness from this snapshot or a prior green commit. Keep the exact
   release commit as the compatibility baseline.
2. **Integrate by dependency, not PR count.** Take one reviewed compiler
   stack, apply only approved orthogonal deltas against the chosen tip,
   and reconcile the overlapping paths above. Preserve all earlier
   compatibility fixtures, explicit effect/fault/loop-budget ordering,
   existing stable grammar and default behavior. Keep newer capabilities
   experimental until separately specified and qualified.
3. **Inspect the candidate before CI.** Review strict decoder changes, raw
   byte/stage equality, overflow/fault/effect and fuel tests (including
   malformed/inert negative controls), source diagnostics and expected
   unchanged legacy bytes. Check frontend aliases and host capability
   permissions against their own profiles. Validate source/provenance
   manifests against final candidate content only via the approved
   integration procedure. Detect new or changed platform/toolchain
   prerequisites explicitly.
4. **One combined qualification on the exact integration head.** After
   approval and review, execute one full four-host CI qualification and
   retain actual job/step logs. Require that the Windows private bootstrap
   gate actually runs (a skipped optional step is not a qualification),
   direct MSVC scalar target passes, Linux and both Darwin lanes run
   their scoped tests, and Darwin arm64 stage2/stage3 raw, text, full
   Mach-O/UUID/provenance checks pass. Intel remains advisory until
   its policy is explicitly changed; any newly approved Linux direct
   backend needs its own target/ABI/runtime evidence. Verify Rust and
   Wasm/Wasmtime fixtures separately. Compare exact head and evidence, not
   old stack jobs. No resource-heavy repeated matrix runs solely to
   chase benchmark variability.
5. **Performance and release decisions are separate.** If the reviewed
   integrated code actually changes benchmark machine code, run one
   authorized fixed-input same-host diagnostic with checked outputs,
   peer toolchain flags, startup controls and appropriate working-set
   measurement. Keep performance conclusions workload-specific. No new
   tag, release asset, checksum publication, merge, deployment or
   expanded licensing claim until separately approved and evidenced.

See [Supported profiles and targets](SUPPORTED_PROFILES.md) for the
released baseline. The checklist specifies review and evidence requirements;
it authorizes no repository changes beyond this documentation draft.
