# Standalone integration rehearsal R1

This is a blocked integration snapshot. It does not authorize a release,
default change, Stage 4 retirement or downstream migration. Start with the
review commit itself to replay the resolved source. The table records the
inputs to that commit. A child includes its named ancestor exactly once.

| PR | Role | Pinned input |
| --- | --- | --- |
| 381 | main | e98869b1a2b1d29daa6fb685ebefdeb685814f08 |
| 384 | clean consumer base | 5e3890eea342f002139a7141b733de295eee7f68 |
| 382 | GPU stdlib | c56da82f1d1bb3d24e9f744deecc697fdc8c0db7 |
| 383 | scope example | 38c25bf589c9638913d8eeb5f4c291579bce7eb1 |
| 385 | runtime | 4917a9f1175e60b94cc61870ef0cc9789582aa89 |
| 393 | runtime on 385 | 02e599cb3dc1fba5bbe8a6a3a46a620d95304873 |
| 386 | loops | 2bb0ca1e45019bf94e7a76019a88e9fd7f379de9 |
| 394 | paired loads on 386 | 7aadb25089e5a18f931c9fab1649955dc1314e6c |
| 397 | spills on 394 | 4e6a2e53d38ad443fe74e6bc28d626f8388ae52e |
| 388 | direct targets | a27634007ba18a4dd8e72ccb212885121d589b19 |
| 391 | ownership and records | e9a9434e792cd20879628db8fcd55dfd652a64c6 |
| 395 | debug | d5a0a6d3039511e183c2daceeda14814b4b2a53b |
| 389 | tools | 6c85a7a31deb6aadf7be37e01a9f43ac2cc9d325 |
| 399 | registry dispatch delta from 2207153 | 817099a1e9f67c780fc4140eba4f56d949df7c15 |
| 390 | C exports | 90c0959767a00705c46d60d1ac00a267a01a40e8 |
| 398 | staged C exports on 390 | f39e900e2a8de325070c5d142d6d5124e9d58b23 |
| 387 | registry | ff74f1810e507367eb58ec9e37c8461d8c324da5 |
| 392 | runtime TLS on 387 | 763b6f9fb9088e9d444b04115ec8d7006406fa0e |
| 396 | local index on 387 | f550f74a3af2d55805a9e079ed30ef78dfad0bec |
| 400 | graph on 392 | b642e6b5b9467a16509eee382d17be073989f8e8 |

## Review decisions

* The #395 debug map supersedes the earlier debug layout. CodeView starts
  at 1906000. Trace data occupies the final MiB of the separate debug buffer. Nominal parameters,
  cleanup and object metadata retain #391 ranges between 2900000
  and 2970256. Leaf data retains #397 placement at 1821000. See the arena test.
* Validate scalar export types before erasure, reject unsupported host
  drivers and keep cross-target staging explicit. Emit diagnostics before
  output. Preserve guarded arithmetic, cleanup lifetimes and debug source
  positions when moving instructions. Dispatch direct emitters before native
  optimizer passes. Reject NUL input and duplicate direct-target definitions.
* The retained compiler and application links use the original flags.
  Linux x64 GCC 14.2 measured 482464 bytes with the full link. A separate
  compiler-only section collection experiment retained r6_svc_push and
  reproduced the same object, but still measured 436576 bytes. Neither
  meets the strict limit of 393216. The unchanged gate blocks promotion.
  #401 is excluded. A smaller frame alone would not close this gap.
* Keep optional OpenSSL 3 and libcurl client variants distinct. Only use
  the loopback fixtures. The kit carries the scope build inputs, excluding
  SDL itself. The Linux CI jobs build a private SDL 2.32.4 prefix from the
  verified source in tools/ci/stage6-sdl.sh. The exporter needs no SDL.
  Installed tools require the platform native toolchain and C++17.
  The registry companion stays an explicit build outside the installation.

## Check the snapshot

Use a fresh checkout without a shared compiler seed. Run the read-only
Stage 6 clean consumer workflow on this exact head. Its baseline prepares
the local index client and dummy drivers, runs every Stage 6 Node test
and requires zero skips. Verify the independent package replays, native
C callers, CLI and scope checks on their actual hosts. Also run
`node tools/ci/stage6-cross-verify.js --target linux-x64 --compile-only`
and the ordinary CI and standalone workflows. Inspect failed steps even if
the consumer jobs succeed. A prior head's hosted results cannot qualify
this snapshot. Software emitters or matching digests do not certify GPU
hardware. Physical platform and GPU checks remain separate.
