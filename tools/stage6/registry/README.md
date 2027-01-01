# Stage-6 signed registry client (Linux x64 draft)

This is an optional standalone companion to the libc-only runelle2-pkg. It does not change the seven release tools, the offline FNV lock format, the runtime, or the package server. The Stage-6 entry owns CLI dispatch, argument handles and cleanup. A C++17 adapter uses system OpenSSL 3 EVP, libcurl 7.85+ and Linux filesystem calls. No registry, dependency manager or model download is needed to build it.

## Build and test

From the repository root, supply an absolute path to a trusted rc6_3 and a private build directory.

```sh
export RUNELLE_RC6=/absolute/path/to/rc6_3
export OUT="$(mktemp -d)"
sh tools/stage6/registry/build.sh
node tools/stage6/registry/fixture.cjs "$OUT/runelle2-registry"
node --test tests/stage6-signed-registry.test.js
```

The Node test bootstraps the compiler from source if RUNELLE_RC6 is unset. It requires gcc, g++, pkg-config, OpenSSL CLI and development files for libcurl and libcrypto. It skips unsupported hosts or missing optional development packages. Node generates ephemeral keys, creates real repository bundles and serves test HTTP and HTTPS on 127.0.0.1 only. The native process runs with an unusable PATH. The positive test CA works only with --test-loopback on literal loopback. Ordinary mode must refuse the same self-signed server.

## Consumer contract

```sh
# Use an owner-only store, an independently authenticated publisher public key,
# and an HTTPS origin implementing the signed extension below.
install -d -m 700 "$STORE"
"$OUT/runelle2-registry" update math_lib '^1.0.0' "$STORE" "$PUB" "$ORIGIN"
"$OUT/runelle2-registry" locked math_lib '^1.0.0' "$STORE" "$PUB" "$ORIGIN"
```

Success prints the verified source directory. Failure returns 1. Nothing executes the downloaded package. The caller supplies one Ed25519 SPKI PEM per package out of band. No trust on first use from network keys, silent fallback, automatic key rotation or embedded trust store. The private store, its ancestors, the key path, OS trust configuration and clock must be trusted. A local actor able to restore an entire old store can also restore its rollback floor. Keep a protected backup and audit the last accepted serial before reprovisioning or changing publisher.

Update accepts an exact version, =, ^, ~ or quoted *. Matching uses SemVer precedence with bounded 128-byte version strings. A prerelease requires an explicit prerelease lower bound on that same major/minor/patch tuple. Build metadata does not break ties. A snapshot cannot contain two equally ranked versions. The highest matching row wins. This command resolves one package. It does not compute a transitive dependency graph.

## Signed index extension

The existing /v1/packages/NAME JSON metadata lacks a signed freshness counter. The client deliberately requires a separate GET /v1/packages/NAME/signed-index, which must be supplied by a publisher or registry front end. The stock server alone cannot serve this draft protocol. The loopback fixture is an executable example. Responses are at most 256 KiB. Every line ends in LF, with exactly one ASCII space between fields.

```text
INDEX_SIGNATURE_HEX
runelle-index/v1 NAME SERIAL EXPIRES
VERSION SIZE SHA256_HEX ARCHIVE_SIGNATURE_HEX
```

The first line is a lowercase 128-digit Ed25519 signature over all following bytes, including the final LF. Serial and expiry (Unix seconds) are positive canonical uint64 decimals. There are 1–512 strictly increasing eligible rows. Omit yanked versions. SIZE is the byte count of the exact canonical runelle-bundle/v1 body at GET /v1/packages/NAME/VERSION/archive, at most 16 MiB. Both the lowercase SHA-256 and the separate publisher Ed25519 archive signature cover those exact bytes. A positive yank header also causes rejection. No proxy, redirection or insecure TLS fallback. Test-only HTTP accepts only http://127.0.0.1:PORT with --test-loopback. Test-only HTTPS also requires RUNELLE_TEST_CA.

Per-package registry.lock records publisher fingerprint (SHA-256 of raw public key), origin, constraint, selected version, digest and the exact signed snapshot. Under an exclusive directory lock, update rejects older serials, changed bytes at equal serial, lower selected versions and rebindings at equal precedence. Replaying identical current metadata is idempotent. Expired locks cannot be used offline. A fresh signed update can supersede an expired lock. Locked mode performs no network I/O, revalidates the exact selection, cached bytes, package signature, paths and installed contents, and refuses modified constraints.

The decoder accepts only the compact field order produced by tools/registry/registry-server.js. It requires runelle.pkg and checks declared identity, per-file hashes, canonical base64, byte-sorted portable ASCII paths and prefix collisions. Limits are 1,024 files, 512 bytes per path, 32 components and 255 bytes per component. No archive links, executable permissions, traversal, device names, arbitrary metadata or package scripts. Files are created exclusively in a private staging directory, synced and published under NAME/DIGEST/src before atomically replacing the lock. Old content is retained. Interrupted initial publication can leave unreferenced content. A nonempty package directory missing its lock fails closed and requires trusted recovery.

## Integration boundary

The optional adapter needs a bounded GET with authenticated TLS, response status and yank header, and owned private directories with exclusive no-follow writes, locking, sync and atomic rename. The current r6 runtime is used only for existing argument and handle APIs. Runtime-owner review, a production signed-index service, non-Linux qualification, release packaging and ecosystem integration remain open. Successful local fixtures do not establish those capabilities.
