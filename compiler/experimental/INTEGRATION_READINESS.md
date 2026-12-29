# Compiler integration readiness at five pinned drafts

All five were open drafts at inspection. No branch was integrated. The
smallest independent change here is a two-build test on #212. It needs
neither the scalar measurements nor a new bootstrap. Run it from the root
of a trusted Linux x64 checkout with Node and system GNU binutils.

    node --test compiler/experimental/statistics-linux-repro.test.js

## Dependency graph

Counts compare each head to its own GitHub base. Each base is an ancestor.
The common released main is fc568f752a98d31c1ed78c643219c28623324f89.

| PR | Head | Base | Commits / paths | Role |
|---|---|---|---:|---|
| #106 | d51b6e3f38c743f2699432438ddcdf5773e3afec | bc0848bb7c91c918e9e410c19b12d0c9476a4d70 | 60 / 108 | Private Runelle ELF bridge, including two active branch levels |
| #183 | 0d304e9e9bf838bd79e940ebb80715051eded983 | 1f65bc8a9f724750ae24b8e9b6f6bfde0c8aed30 | 1 / 12 | ModuleText1, bounded UTF-8 results on the input profile |
| #212 | 20316c6c3278f278d83246374e40a4f122e66445 | 4396f1035e5156e337b214b4b4803df693d2237d | 2 / 9 | Explicit Linux statistics CLI on the Win64 statistics CLI stack |
| #190 | 29ca13219cd330074bd372fde759bfc94e7f3a26 | 2558f4a884841f2b63cb5a275143edf02734c272 | 2 / 19 | Test-only clean and repeated scalar builds on frozen #155 |
| #194 | a3dab505b3727ea38b1ee7c7254829bad999690f | 29ca13219cd330074bd372fde759bfc94e7f3a26 | 1 / 12 | Scaling probes import #190 helpers. The candidate patch is inert |

#212 already contains #183. The 26 intervening and tip commits change 49
paths, including the Win64 work, CLI routing, a shared object checker and
the macOS manifest. Its Linux regression test also imports the Win64 text
fixtures. Applying only #212's two commits to #183 misses those dependencies.
#194 already contains #190 and the historical bridge snapshot in #155.
Neither stack includes the current #106 by ancestry.

## Pairwise conflicts

Entries show common changed paths since the pair's merge base / unresolved
paths from Git 2.56.1 merge-tree. A contained head needs no duplicate work.

| Pair | #183 | #212 | #190 | #194 |
|---|---:|---:|---:|---:|
| #106 | 5 / 2 | 5 / 2 | 39 / 13 | 39 / 13 |
| #183 | — | contained | 0 / 0 | 0 / 0 |
| #212 | — | — | 0 / 0 | 0 / 0 |
| #190 | — | — | — | contained |

#106 pairs fork at main. Three identical paths in all four comparisons
are compiler/x64.js and compiler/experimental/{linux-x64.js,reference.js}.
The two universal conflicts are compiler/experimental/README.md and
compiler/experimental/linux-x64.test.js. Preserve the independent object
checks, negative controls and separate bridge qualification during review.
With #190 or #194, 26 shared paths match exactly. The additional 11
conflicts are under compiler/experimental/bridge:

- README.md, bridge.test.js, inventory.js
- native-bootstrap.js, native-snapshot.js, reproduce-linux.js, reproduce-linux.sh
- snapshot-elf.js, snapshot-lowering.js, snapshot-probe.S, token-snapshot.js

**Bootstrap blocker even after textual resolution.** #106 native-bootstrap.js
reads bootstrap/compiler.runelle with SHA256
17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a.
The same path on #183, #212, #190 and #194 hashes to
6f2e675d1905c79dc40d2333cdc3d7da2939ef9a01b5d3b7513287ccb78d5c61.
The historical bytes are present as bootstrap/darwin/compiler-f8228236.runelle.
Keep the historical input for stage reproduction, the matching inventory
and decoder, plus #155's independent current-source witness. Reconcile
#106's newer stage fixtures and rerun their strict checks before claiming
compatibility. Changing a digest alone would break that evidence chain.
The #106 bridge still has private bounded source and service limits. It
does not supply the ModuleText1 compiler or its runtime ABI.

## Focused evidence

The four disjoint cross-stack pairs fork at
3dab650e66f12e64a104212e65088fca375e0f6b. To reproduce the #212 + #194
preview with complete history, use these pinned objects.

    A=20316c6c3278f278d83246374e40a4f122e66445
    B=a3dab505b3727ea38b1ee7c7254829bad999690f
    git merge-base "$A" "$B"
    git merge-tree --write-tree --name-only --no-messages "$A" "$B"

The clean virtual tree was dd2f168d7f0813dff4d3b6a31b5233f5ec37f11e
(65 additions, one modified Linux scalar test relative to #212). An
archive in a temporary directory plus only this draft's test passed the
69-entry SHA256 manifest, scaling/reference.js bounds, 35 Linux x64
executions and the new reproducibility test. The experimental Linux CLI
and run-modules both printed bytes=10 digits=4 digitSum=12 for sample.txt.
No worktree was merged. This preview contains the frozen bridge only.

On the original #212 plus the test, Node 24.22.3 and GNU binutils 2.44,
both builds used independent temporary directories. The empty and 256-nine
frames had distinct expected outputs and spent 83 and 9210 fuel. The
builder already pins the full object, independently assembles the code
and checks the executable segment and linked symbol. The new test adds
byte comparison of the **whole** image including non-executable metadata.
Both trees reproduced 15376 bytes with local SHA256
c1939e10fabfa5881a97bed67b14f0036802dfe73ecc842ec6826cee3e3071a1.
No cross-toolchain digest is required. The test never runs either image.

    sha256sum --check --strict --quiet tools/macos/SHA256SUMS
    node --test --test-concurrency=1 compiler/experimental/statistics-linux-repro.test.js compiler/experimental/form-text.test.js tools/macos/offline-package.test.js
    node cli.js check-modules examples/statistics/digits.runelle stdlib/ascii.runelle stdlib/bounds.runelle
    node cli.js experimental-linux-x64-statistics examples/statistics/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle --format=json

All six focused tests passed, including 810 text comparisons and staged
offline package checks on Linux. The checkout-only backend stays outside
the package. No native macOS installation or Windows run was performed.

## Remaining gates

The dedicated Linux statistics workflow is branch- and path-filtered. Its
HEAD^ check pins the parent of 4b62c24e9a2a1009d1d50b1c17591066ede3a03d.
#212's tip adds only README.md and examples/statistics/README.md, so
replaying that hard-coded parent assertion at the tip would fail. The new
test is opt-in and outside that workflow's explicit test list. A future
integration job should check its own reviewed base and explicitly run the
new test. Preserve the installed CLI manifest whenever cli.js changes.
No full bootstrap rerun, wider CI qualification, speed claim or release
approval follows from these checks.
