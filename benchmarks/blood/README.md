# Private engineering track only

Ubuntu 26.04 x86_64 WSL2, unprivileged Linux scratch. No Windows artifact.
From the [official release](https://github.com/anomalyco/blood/releases/tag/v0.0.19)
download SHA256SUMS.txt and blood-0.0.19-linux-x86_64.tar.gz to fresh scratch.
Verify the manifest SHA-256 against release metadata
4239c925e789e1dfeb44410f66206391fb010a5b4da4722b37b9037a80002ae2
and verify the archive with the manifest before extraction. Observed archive
1ed9c1a22f26a5de04901a0cd2ac4e5dc86fc74dc1151231d30cc01f88a1b9c8.
The executable reports 0.0.19 (#5e13f0cd, store vintage #c0ae8ad1).

From that scratch directory, stage the pinned foundation as in workflows/
and stage the parent harness as documented. Copy the blood/ sources into check1/blood/. Use absolute paths for
the existing Linux Node bin directory and Clang executable. No install needed.

    export HOME=$PWD TMPDIR=$PWD PATH=$NODE_BIN:/usr/bin:/bin BLOOD_CC=$CLANG
    ./blood --version
    (cd check1/blood && timeout 30 ../../blood check &&
      timeout 30 ../../blood build greet.main --release -o ../../greet)
    python3 linux_guard.py private

Check, release link and exact output passed. System PATH lacked Node and
Clang. Existing Emscripten SDK tools supplied Linux Node 22.16.0 and
Clang 23.0.0git e5927fec targeting x86_64-unknown-linux-gnu.
GNU ld 2.46 was available. SHA-256 fingerprints in order Node, Clang,
system ld and Python 3.14.4 follow.

    8142d37c6f2f372ef040419e7a111a6baf17df89f8078d02447d6c639ae20c1d
    141b521b24f86d0533968431cb2a3a08a202507e022ac8d0a02ec43b9585169e
    97f48d93b8b076a92d2809ec29dcb17f0f37c8827358f832255e2ed22fef6075
    52e0a13e60a981d8c4b6478be2ba5176f69da07948a056bf49cf6f077e30cb41

Only greet/v1 success bytes match. Native constant folding is possible.
No parity on runtime checks, policy, resource accounting or cancellation.
The private mode requires the reviewed executable digest in admit.py.
A different build must be independently verified before updating that pin.
No private comparison timing is enabled.
