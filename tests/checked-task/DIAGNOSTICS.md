# Linux x64 diagnostics and checked admission

Review base 66dc9323af348f4b248ca575c8eb53ce41e37378 with the source and CLI
from f4b7f98dbd0a130b7e023f14ce42781ab78c761c. Use the authenticated Linux
[R12 compiler](R12.md) as RC6 to compile the new source. The old SDK remains
a historical control. The checked installer now requires the separate
diagnostics SDK. Use absolute, fresh output paths outside the checkout.

    set -eu
    echo "2ef7e0828c1345055c12f58dfeb1225b6a01ec210541d33beb19c035f803257e  $RC6" | sha256sum -c -
    node tools/ci/package-stage6-release.js --target linux-x64 --git-sha "$(git rev-parse HEAD)" --version 2.0.0 --source-date-epoch 1704067200 --out "$KIT" --rc6 "$RC6" --json
    node tools/ci/package-stage6-release.js --verify "$KIT"
    python3 -I "$KIT/tools/stage6/install-native.py" "$SDK" --with-async-v1
    (cd "$SDK" && sha256sum -c --quiet SHA256SUMS)
    python3 -B tests/checked-task-v1/bindings.py "$SDK" --diagnostics | cmp - tests/checked-task-v1/linux-diagnostics-bindings.json
    python3 -I tools/stage6/checked-task/install-native.py "$SDK" "$NEW" --with-socket
    for t in diagnostics verify native socket-v2/installed; do python3 -I "tests/checked-task/$t.py" "$NEW"; done
    (cd "$NEW" && sha256sum -c --quiet SHA256SUMS)

Ordinary check can recover only on explicit request. Both checked selectors
reject batch options. In the private compiler the checked flag rejects active
recovery before the ownership prepass. Recovery can only activate in argv[1].
The runtime is unchanged. For the later checked socket grammar and receipts,
see [single-owner joins](socket-v2/INSTALLED.md#checked-single-owner-joins).

At the diagnostics baseline, of 122 SDK entries only the compiler pair, CLI and provider manifest differ.
The installer verifies both sets of pinned records and requires matching
module bytes, symbols, offsets, signatures, roles and exclusions. Local
receipts below depend on the reference toolchain and are not release signatures.

| Artifact | Bytes | SHA-256 |
|---|---:|---|
| Packaged compiler | 391440 | 76f702cb1e3082d539d93d3eb47a3b60a2efd448cde8198175500685dd6ce7e3 |
| Scalar compiler | 391728 | 479981b06351b72dbb29150848a0ea2ef6038df8232ddebd0caab3bcb023ddb2 |
| Socket compiler | 392160 | 245ca9b2cdceb6ea22e74a83a3e0ef819dda37bb5ddfee74dad78705ed38d2a8 |

The installed checked SHA256SUMS digest was
003d8bffd36505a6238644240881eea8e5e10c6e7d1be1603546d41c48b53975.
