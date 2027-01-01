# Stage-6 signed registry client (native draft)

This is an optional standalone companion to the libc-only runelle2-pkg. It does not change the seven release tools, the offline FNV lock format, the runtime, or the package server. The Stage-6 entry owns CLI dispatch, argument handles, positive decimal parsing, archive size limits, snapshot freshness and rollback policy. A C++17 adapter uses system OpenSSL 3 EVP, libcurl 7.85+ and platform-specific private stores. No registry, dependency manager or model download is needed to build it.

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

The adapter authenticates the signed bytes with OpenSSL before interpreting
numeric metadata. It copies at most 20 bytes per decimal field to a temporary
runtime handle. Runelle rejects zero, leading zeros, signs, nondigits and
overflow before multiply-add. The same parser handles locked snapshot lengths,
ports and timeout values. The native freshness check requires a positive clock
reading strictly below the unsigned expiry. Expired snapshots remain usable
only as historical rollback floors, never to authorize offline installation.

Per-package registry.lock records publisher fingerprint (SHA-256 of raw public key), origin, constraint, selected version, digest and the exact signed snapshot. Under an exclusive directory lock, update rejects older serials, changed bytes at equal serial, lower selected versions and rebindings at equal precedence. Replaying identical current metadata is idempotent. Expired locks cannot be used offline. A fresh signed update can supersede an expired lock. Locked mode performs no network I/O, revalidates the exact selection, cached bytes, package signature, paths and installed contents, and refuses modified constraints.

The decoder accepts only the compact field order produced by tools/registry/registry-server.js. It requires runelle.pkg and checks declared identity, per-file hashes, canonical base64, byte-sorted portable ASCII paths and prefix collisions. Limits are 1,024 files, 512 bytes per path, 32 components and 255 bytes per component. No archive links, executable permissions, traversal, device names, arbitrary metadata or package scripts. Files are created exclusively in a private staging directory, synced and published under NAME/DIGEST/src before atomically replacing the lock. Old content is retained. Interrupted initial publication can leave unreferenced content. A nonempty package directory missing its lock fails closed and requires trusted recovery.

## Native SDK installation

Use a verified target-linked kit on the matching host. Python 3.10+ and
an ordinary C/C++17 toolchain are required. Omit `--registry` for a
network-free developer installation. An explicit transport builds a
separate runtime object for the companion, leaving the application runtime
unchanged. The installer builds in private staging before claiming a fresh
prefix and includes the companion in the installed SHA256SUMS.

```sh
python3 -I "$KIT/tools/stage6/install-native.py" "$PREFIX" --registry runtime
# On POSIX alternatively use --registry curl with a different fresh prefix.
```

| Host | Additional requirements and scope |
| --- | --- |
| Linux x64 and ARM64 | OpenSSL 3 headers and libraries. The curl variant also needs libcurl 7.85+ with asynchronous DNS. Repair requires a filesystem supporting renameat2 exchange. |
| macOS ARM64 | Use trusted OpenSSL 3 and curl prefixes as below. The test uses otool and shasum. Repair requires renamex_np swap support on the store volume. |
| Windows x64 | Experimental NTFS graph store with runtime TLS only. Requires MSVC x64 and OpenSSL 3 headers, matching MD import libraries and DLLs. Set OPENSSL_ROOT_DIR to the trusted distribution and put its bin on PATH. |

```sh
# macOS with existing Homebrew dependencies
export OPENSSL_ROOT_DIR="$(brew --prefix openssl@3)"
export CURL_ROOT_DIR="$(brew --prefix curl)"
export PATH="$OPENSSL_ROOT_DIR/bin:$PATH"
```

### Windows NTFS graph store

Use a fresh, private directory for each of the store and trust roots on a
local fixed NTFS drive. Use absolute drive paths with ordinary ASCII names
and no short aliases. The current Windows account must own both roots.
Require a protected DACL with a single full-control allow rule for this
account, inherited by files and subdirectories. Provision fresh directories
under already trusted ancestors. Never tighten permissions on a previously
shared tree and assume its files are trustworthy. Supply authenticated
NAME.pem files out of band. The test in `tests/stage6-registry-ntfs.cjs`
shows the ACL construction for disposable directories.

Only `graph-update` and `graph-locked` are available. Use the same command
arguments as on POSIX. The client checks the local volume, rejects reparse
components, requires owner-only access on opened store and trust entries,
and refuses hard-linked files. A zero-share guard serializes store clients.
Trusted ancestors, the current account, clock and OS administrators are
part of the trust boundary. Do not run concurrent external writers or
change the tree between verification and compilation.

Every update or repair writes a fresh generation. The Windows lock starts
with `runelle-ntfs/v1`, a space, a fresh 32-digit lowercase hex identifier
and LF. The remaining bytes are the canonical graph lock. The directory
name is SHA-256 of the entire envelope. Only the selected directory is
active. Always consume the path printed by the latest successful locked
verification. Never choose a directory by modification time. See
[recovery](GRAPH_RECOVERY.md) for failure boundaries.

The focused host driver `tools/ci/stage6-registry-host.py TARGET ARCHIVE SHA256`
takes an authenticated object kit produced at the same revision by
`python3 tools/ci/stage6-consumer.py seed kits`. Run it on the matching
native host. It checks the seed digest and revision before linking, then
verifies the native kit before testing. Installed tests require Node 22
or newer for the fixture and OpenSSL CLI for ephemeral certificates. The
POSIX rehearsal runs the registry with no usable PATH. Windows requires the trusted OpenSSL DLL directory. The TLS application check covers
cancellation separately from the registry's stalled-request deadline.

## Linux x64 shell installer and consumer example

For a new SDK prefix, choose `curl` (libcurl and OpenSSL development
packages) or `runtime` (the kit's OpenSSL 3 TLS runtime and libcrypto).
The default `off` leaves networking out of the installation. The installer
stages the companion before publishing the prefix and includes it in
`SHA256SUMS`. Use a trusted kit, private store and a separate, owner-only
directory of trusted NAME.pem publisher keys. Authenticate keys independently.

The example assumes the fixture's module layout, an existing local
`consumer.runelle` importing app, and a trusted HTTPS origin. Keep source
paths and dependencies explicit in the local project. Registry manifests
do not select compiler flags, output paths or build hooks.

```sh
set -eu
RUNELLE_INSTALL_REGISTRY=runtime sh "$KIT/tools/stage6/install-native.sh" "$PREFIX"
(cd "$PREFIX" && sha256sum --quiet -c SHA256SUMS)
rn="$PREFIX/bin/runelle2"
install -d -m 700 "$STORE"
"$rn" registry graph-update app 1.0.0 "$STORE" "$KEYS" "$ORIGIN"

# Offline, with the same trusted inputs and an unexpired lock
g=$("$rn" registry graph-locked app 1.0.0 "$STORE" "$KEYS" "$ORIGIN")
"$rn" build-graph --module "math=$g/math/src/lib.runelle" \
  --module "tools=$g/tools/src/lib.runelle:math" \
  --module "app=$g/app/src/lib.runelle:tools,math" \
  --module "consumer=consumer.runelle:app" --entry consumer -o consumer
```

Only build and execute reviewed code. Keep the store private and unchanged
between verification and compilation. For the self-contained loopback
rehearsal, supply a locally built trusted native POSIX kit from this revision.
From the source checkout run

```sh
node tests/stage6-installed-registry.cjs "$KIT"
```

The harness verifies the kit and installs both variants using kit sources and
the system toolchain. It runs the installed `runelle2 registry` entry with no
usable PATH against the same signed HTTPS loopback service. Both variants must
produce byte-identical graph locks, refuse untrusted TLS, time out on a stalled
response and replay offline. The fixture exercises maximum uint64 serials and
expiries and requires rejection of changed signed dependency metadata and
damaged cached archives, including during offline repair. An expired index,
a signed serial rollback, a modified index or a modified archive must leave
the entire prior store intact. With the server stopped, each installation
verifies the lock and builds a fresh consumer that prints 42. The fixture
uses the source checkout and
ephemeral credentials. No server or network dependency is added to the base
installation. To build the companion separately use

```sh
export RUNELLE_RC6="$KIT/bin/rc6"
export OUT="$(mktemp -d)"
sh "$KIT/tools/stage6/registry/build.sh"
```

The default libcurl variant requires asynchronous DNS. It prefers the kit's
runtime source, falling back to the source checkout layout when necessary.
To select the runtime TLS adapter explicitly, set
`RUNELLE_RUNTIME_SRC="$KIT/runtime/runtime-stage6-vheap.c"` in the environment
before building. Install the resulting trusted runelle2-registry beside
runelle2 in a private installation, keeping its provenance separate from the
base installation checksums.

## Runtime TLS integration

From this source checkout run

```sh
export RUNELLE_RUNTIME_SRC="$PWD/bootstrap/linux/x64/stage6/runtime-stage6-vheap.c"
node --test tests/stage6-signed-registry.test.js
```

The same variable selects the adapter in build.sh. The test verifies that
libssl.so.3 is present and libcurl is absent, then exercises the Stage-6
executable over HTTPS only. It uses a temporary IP-SAN certificate as an
explicit SSL_CERT_FILE root for loopback children. The untrusted-root case
omits it. A production process must have a trusted host environment including
the OpenSSL default verification paths.

In this variant r6_tls_connect owns DNS, connect, chain and hostname
validation. Each bounded GET sends one request on a fresh stream and reads
through authenticated EOF. Only HTTP/1.1 status 200 with one positive
Content-Length and no transfer or content encoding is accepted. Header bytes
are limited to 32 KiB, lines to 8 KiB. A single bounded [network scope](../../../docs/stage6-net.md)
covers DNS, connection attempts, TLS handshake, request, response and close.
Both transports cap each GET at 20 seconds and share a monotonic 60-second
budget across all downloads in one update, including backtracking. Set
RUNELLE_REGISTRY_TIMEOUT_MS to a canonical decimal from 1 to 60000 to reduce
the total. Offline verification ignores this setting. The budget bounds network
waits. It cannot preempt local CPU work, extraction or filesystem operations. Local trust-store reads and
scheduling can add latency. Byte handles are freed separately from closing TLS resource handles.

The fixture tests the full signed-index extension using ephemeral publishers.
The deployed registry still needs to supply that extension. The [file ABI](../../../docs/stage6-files.md)
now supports exclusive final-name creation with mode 5. Keep the POSIX
private-store adapter for directory locking and parent traversal guarantees.
Runtime CI, other targets and production deployment remain
separate qualification steps.

## Signed dependency graphs

The separate graph commands read one `registry_dep NAME RANGE` line per
dependency in each authenticated runelle.pkg. Existing single-package commands
and their stores keep their old behavior. No dependency path is executed or
resolved from the project. Provision a private trust directory with an
independently authenticated NAME.pem for every permitted package. The local
test service in #396 provides ephemeral fixtures for this protocol.

```sh
"$OUT/runelle2-registry" graph-update app '*' "$STORE" "$TRUST_DIR" "$ORIGIN"
"$OUT/runelle2-registry" graph-locked app '*' "$STORE" "$TRUST_DIR" "$ORIGIN"
```

Use only private, owner-controlled directories. The native Runelle entry
checks unsigned serial progression and version identity policy. The C++ adapter
authenticates snapshots and archives, parses SemVer, solves and installs.
One version per name must satisfy all incoming ranges. Choose the name with
fewest viable versions, break ties by ASCII name and try descending versions.
Conflicts and cycles allow backtracking. Authentication failures, missing
trust, malformed manifests and work-budget exhaustion stop the operation.

Limits are 64 trusted names per operation including prior pins and explored
alternatives, 63 direct dependencies, 32 edges per path, 64 KiB per manifest,
512 versions per snapshot, 4,096 selection attempts, 2,097,152 candidate
inspections and 128 candidate archives totaling at most 64 MiB.

Each root owns STORE/.graph-NAME/registry.lock. It records the origin, root
constraint and sorted active pins with fingerprints, exact signed snapshots,
selected versions and digests. Removed names retain inactive floors, so their
keys remain required and reintroducing a dependency cannot silently lower it.
Floors apply per root and depend on a trusted local store and clock. A complete
local restore can roll them back. No cross-root freshness guarantee is made.

Success prints the generation directory, named by SHA-256 of the lock bytes.
Each package lives under NAME/src. Update stages the whole tree before atomic
lock replacement. Old generations remain available. A nonempty graph store
without a lock requires trusted recovery. Locked mode makes no network calls.
It rechecks signatures, active expiry, digests, installed bytes, reachability,
acyclicity and all ranges against the exact selected versions.

The solver rejects Windows device names and ASCII case aliases, including
aliases of retired pins. It skips choices unrelated to a version conflict.
Run `node tools/stage6/registry/portable-tests.cjs` on Unix with a C++17
compiler or in a Windows x64 MSVC developer shell. This checks SemVer and
graph resolution independently of the POSIX transport and store adapters.

For explicit offline repair of installed source trees from intact signed
archives, see [graph recovery](GRAPH_RECOVERY.md). Recovery does not relax
signature, expiry, lock identity or rollback checks.

Both POSIX registry profiles include a checksummed `bin/runelle2.target`
marker. The companion's transport does not enable TLS for ordinary builds.
To build a TLS application, use the matching authenticated kit's separate
[OpenSSL 3 helper](../NATIVE.md) with that prefix. The installed registry
test also needs Python 3.10+, local OpenSSL 3 development headers and
libraries for its loopback client, and verifies the installation again
after both the ordinary and TLS application checks. The default shell
installation remains offline and omits the registry companion.
