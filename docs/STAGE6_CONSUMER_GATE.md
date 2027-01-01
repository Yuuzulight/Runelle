# Runelle 2.0 standalone acceptance

Review baseline `e98869b1a2b1d29daa6fb685ebefdeb685814f08`. Hold the tag, Stage 4 retirement and all downstream migrations. The release workflow can create a release and overwrite assets even on manual dispatch. Only use **Stage 6 clean consumer** for this rehearsal. It has read-only repository permissions and transfers intermediate kits within the run for one day.

## Evidence required on one immutable candidate

| Gate | How to assess |
| --- | --- |
| Regression | Run every Linux `tests/stage6*.test.js` with clang present and zero skips. Also require ordinary CI including M1/M2. Baseline run 53124438804 exited 1 in Linux m2.full-node-test. Run 53124438782 alone covers foundation checks only. |
| Package | Seed from a fresh Linux x64 bootstrap. Check the full commit, archive digest, inventory, SHA256SUMS, compiler and runtime. Reject a cross object offered as a native executable. |
| Native | Linux x64 receives rc6. Linux ARM64, macOS ARM64 and Windows x64 receive objects and link with the packaged C runtime on their own host. Repackage those binaries with the existing prebuilt option, verify and unpack again. This checks consumer behavior. Release-side deterministic repacking on Linux remains a separate gate. |
| Installed commands | Report the shipped bin directory. The baseline ships only rc6. Build missing runelle2, runelle2-pkg, runelle2-fmt, runelle2-test, runelle2-doc, runelle2-inspect and runelle2-eval from the kit into a separate local bin. Eval needs packaged lex and expr with separate RMI builds. Require discovery and exact version banners, check a source and evaluate 6 × 7. This does not establish full command parity or seven prebuilt tools. |
| Self-host | Outside checkout, execute a native sample returning 42. Supply the exact compiler source separately, rebuild three generations, compare second and third objects and repeat the sample with byte equality. The bootstrap still uses Stage 4. |
| Hardware | Hosted results only. Separately record approved physical device OS, CPU, toolchain, tarball digest, install path, commands and exits for each target. No physical result follows from CI. |

Node is used for packaging. Native tools receive only the two installation directories on PATH. A host C compiler and linker are required for source builds. The checkout provides provenance checks and the extra self-host source. No offline JavaScript helper parity is implied.

### Local Linux reproduction

From a clean, trusted checkout with Python 3.12, Node 22 and GCC, choose a fresh directory outside the checkout. Use only archives produced by the same reviewed build. The seed prints the compiler origin. Hosted seeding refuses shared caches.

```sh
work=$(mktemp -d)
python3 tools/ci/stage6-consumer.py seed "$work/kits"
kit="$work/kits/linux-x64.tar.gz"
python3 tools/ci/stage6-consumer.py linux-x64 "$kit" "$(sha256sum "$kit" | cut -d' ' -f1)"
```

The local digest checks transfer consistency only. CI passes the digest from a separate producer job. Neither is a release signature.

## Integration order and hold points

1. Freeze the compiler and runtime together. Compare exact source and object hashes, ABI, C FFI and target linker inputs after every compiler or runtime change. Rebuild every dependent RMI and tool. Do not inherit prior timings or package hashes.
2. Reconcile tool names and version banners with the zero-Node tools track. Validate any changed installer against the same clean consumer commands. GPU changes such as #382 affect the standard library inventory. Require independent execution evidence for hardware claims beyond emitted text.
3. Run ordinary CI and this gate on the final tree. Keep raw results per host including failures and skips. Record the Git tree, full commit, version 2.0.0, epoch 1704067200 for rehearsal, actual release epoch, archive names, byte sizes and SHA-256 per target. Independently recheck the intended tag target and unpack each final artifact.
4. For performance, tools/bench/stage6-bench.mjs currently runs sequential Runelle, GCC -O2 and Node workloads. A Rust comparison remains open. Require equivalent checked C and Rust, identical runtime inputs and output validation, identical CPU target and optimization policy, balanced interleaving, separate build, startup and warm compute times, compiler versions and raw samples. Report per workload medians and dispersion. Do not infer a general speedup.
5. Keep all six downstream PRs in draft until standalone acceptance and coordinated release approval. Then check each lock and resolved dependency against the same immutable release commit and the correct platform archive digest, reject floating branches, mismatched versions or stale cached packages, and rebuild each clean consumer before migration approval.
