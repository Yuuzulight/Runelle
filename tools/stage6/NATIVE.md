# Native Stage-6 developer tools

## Target-linked developer kits

Authenticate the candidate archive before unpacking it into a new directory.
The target installer expects an executable `bin/rc6` (Windows `bin/rc6.exe`)
in the matching Stage-6 bundle. A cross-emitted object alone cannot run
this installation. Release engineering must link that object on the target
and package the resulting compiler first. The installer checks host and file
inventory, including content hashes, before invoking the compiler.

From the bundle root, with Python 3.10+, C11, C++17 and the host linker on
PATH, install to a **new** directory outside the kit under a private parent.

```sh
python -I tools/stage6/install-native.py "../developer tools"
```

Host selection covers Linux x64 and ARM64, Apple Silicon with Command Line
Tools, and Windows x64 in an x64 MSVC developer prompt with the Windows SDK.
Keep the trusted
`bin/runelle2.target` file with its tools. Windows tools use binary stdout
for source bytes. Project builds keep the original application runtime.
Use ASCII paths on Windows while the runtime uses CreateProcessA. The
installer needs no network, JS engine or compiler sources. A completed
binary image needs neither Python nor a C++ compiler for normal use.
Keep the system C++ libraries and the host linker toolchain.

## Experimental Runelle commands

Use `--with-cores` during target installation with the Stage-6 stream and
timed process runtime. This adds three Runelle executables. Keep using the
C++ commands for custom output locations, directory migrations and other unsupported modes.
The ordinary CLI dispatch stays unchanged.
The [Runelle LSP core](native/LSP.md) provides incremental document sync,
definition lookup and guarded rename previews on a restricted source subset.

Run this Linux x64 example from a fresh private directory. Put the
installed bin directory on PATH and set `BIN` to its absolute path.

```sh
printf '%s\n' 'module base' 'export fn value() -> Int { return 42i64 }' > base.runelle
printf '%s\n' 'program' 'import base' 'extern fn r6_print_i64(n: i64) -> i64' \
    'fn main() -> i64 { r6_print_i64(value()) return 0i64 }' > app.runelle
runelle2-migrate-core base.runelle
runelle2-migrate-core --write base.runelle
runelle2-migrate-core --check base.runelle
runelle2-graph-core build --rc6 "$BIN/rc6_3" --rt6 "$BIN/runtime-stage6-vheap.o" \
    --cc /usr/bin/cc --cache-dir "$PWD/cache" --entry app \
    --module app app.runelle --dep base --module base base.runelle
./cache/app
```

The app prints 42. Repeat the build to see both compiles and the link
skipped. Use a dedicated private cache, trusted sources and tools, a
stable system toolchain and no outside writers. Concurrent core builds sharing
the same cache serialize. The cache contains copies
of source and tool bytes. See [graph limits and snapshots](native/GRAPH.md).

Migration defaults to a preview. Explicit writes handle one regular UTF-8
file up to 16 MiB on Linux, macOS or local fixed NTFS on Windows. The tool-only C adapter checks
path components, file identity, metadata and content before replacing an
eligible file. It rejects symlink and `..` components. Use a trusted, idle
directory. A concurrent writer can still race the last check and rename.
Windows requires an ordinary ASCII path, a single link, no alternate streams
and a new sibling with matching owner, group and DACL. See the
[migration guide](../../docs/MIGRATION_2.0.md) for metadata restrictions.
The installed application runtime does not contain either tool adapter.

## Linux x64 shell installation

Start with a trusted, verified Stage-6 Linux x64 bundle containing an executable
`bin/rc6`, runtime C source, standard library and this directory. From the
bundle root, choose a **new** prefix under a private, writable directory.

```sh
sha256sum -c SHA256SUMS
sh tools/stage6/install-native.sh "$HOME/.local/runelle2"
cd "$HOME/.local/runelle2"
sha256sum -c SHA256SUMS
export PATH="$PWD/bin:$PATH"
runelle2 --version
```

From a source checkout, set `RUNELLE_RC6` to the absolute path of a trusted,
bootstrapped Linux x64 Stage-6 executable for the installation command.
Clear the override afterwards to use the installed sibling. The installer
uses POSIX sh, GNU coreutils, a C11 compiler, C++17 with filesystem support
and a native linker. Set `CC` and `CXX` to individual program paths if needed.
Source bootstrap and packaging are separate maintainer operations.

The installer builds under a private temporary directory on the destination
filesystem and refuses to overwrite an existing prefix. The completed prefix
can move as one directory. Put its real bin directory on a trusted PATH,
or use absolute paths. Do not move individual binaries or use a directory
of external symlinks. Use trusted sources and caches. Building, running and
testing projects invokes a local toolchain and may execute project code.

## Try the installed commands

From a fresh scratch directory, run these commands in order.

```sh
runelle2 pkg init demo demo
runelle2 check demo/src/main.runelle
runelle2 fmt demo/src/main.runelle
runelle2 run demo/src/main.runelle
runelle2 test demo/src/main.runelle
runelle2 eval -e '2 * (3 + 18)'
runelle2 build demo/src/main.runelle -o demo.o
runelle2 inspect demo.o
runelle2 doc "$HOME/.local/runelle2/stdlib/stage6/math.runelle"
runelle2 migrate --dry-run demo/src
runelle2 build-graph --module app=demo/src/main.runelle --entry app -o demo-bin --json
```

The last command uses a content-hashed cache. Repeat it to inspect skipped
work. See [the build graph guide](native/GRAPH.md) for manifests, cache
validation and explicit Stage-4 compatibility requirements. The native
migration command writes only with `--write`. Review its notes, back up files
and exclude concurrent writers before changing a source directory.
Replacement is atomic per file on POSIX. A directory is not a transaction.

## Interfaces

The seven original Runelle programs are `runelle2`, `runelle2-pkg`,
`runelle2-fmt`, `runelle2-test`, `runelle2-doc`, `runelle2-inspect` and
`runelle2-eval`. The evaluator links the compiled lex and expr modules.
The graph, migration and language server executables use C++17 and the
system C++ runtime. None of the installed commands loads Node or requires
a JavaScript package install. Linking applications still requires `cc` or MSVC `link.exe`.
Use `runelle2-graph`, `runelle2-migrate` or `runelle2-lsp` directly if preferred.

The native CLI formatter keeps its four-space layout and LF convention,
preserves multiline string bytes and writes only to stdout. Use `--check`
for a status or `--to-spell` and `--to-std` for translation. Formatting checks
lexical structure. Use `runelle2 check` for compiler diagnostics.

Point a stdio editor client at the absolute path of `runelle2-lsp`. It uses
Content-Length framing, full document synchronization, UTF-16 positions,
and open buffers. Use the server's advertised capabilities. Stage-6
document formatting follows the editor's two-space layout. The private
workspace index follows direct import/access edges between uniquely named
open module/domain buffers. Exported functions, structs, enums and services
support navigation. Effect diagnostics follow resolved calls transitively
across open buffers. Open imported modules in the client for resolution.
Unopened imports can produce MissingModule diagnostics. Clients supporting versioned
document changes can request rename edits for unambiguous local variables
and parameters. The default server reads no project files. To index up to
eight named startup modules or request versioned rename edits for an
exported function across open documents, see [workspace options](native/LSP.md).
The server never runs a compiler or applies edits. It limits JSON messages
to 1 MiB, open documents to 64 and combined source to 4 MiB. Legacy
workspace and module resolution remain available through the JS server.

## Local verification from a checkout

```sh
python3 -I tests/native-install.py /absolute/path/to/verified-bundle
RUNELLE2_LSP_BIN="$HOME/.local/runelle2/bin/runelle2-lsp" node --test tests/stage6-tooling-migrate.test.js
python3 tests/native-migrate.py "$HOME/.local/runelle2/bin/runelle2-migrate" --parity
```

The first test uses a private PATH with an explicit native tool list,
builds twice, compares checksums, relocates the installation and runs
the protocol, migration and graph fixtures. The two reference comparisons
use Node as a test dependency. The LSP catalog is committed for offline
compilation. Only maintainers changing the hosted language metadata need
to regenerate it using `native/generate-lsp-catalog.cjs` in the source repo.

### Optional signed registry client

When the separately built, trusted runelle2-registry binary from #387 is
installed beside runelle2, use `runelle2 registry` with the same argument
list as that binary. For example, `runelle2 registry locked demo '*' "$STORE"
"$KEY" "$ORIGIN"` verifies a signed local installation offline. Graph commands
require the graph-aware companion. The standard offline installer does not
add this binary or its network dependencies. Missing companions fail closed.
The existing `runelle2 pkg` and `build-graph` commands keep their own formats.

## Candidate verification

In the source checkout corresponding to the verified linked kit, run the
consumer gate on each actual target. Use a new output path. Omit
`--with-cores` on the original #381 runtime.

```sh
python -I tests/native-target.py /path/to/linked-kit --with-cores --archive tools.tar.gz
```

This builds twice with a restricted PATH, compares SHA-256 inventories and
normalized tarballs, deletes both temporary installations and exercises a
fresh extraction in a path containing spaces. The optional archive is
written only after success. Its root contains bin, stdlib and SHA256SUMS.
Keep the printed kit manifest digest and tool archive digest together.
The archive is a local test candidate. It has no signature or publication
step. This check exercises native commands with Node absent from PATH.
It does not certify removal of Node from the entire host.

On Debian x64 with a local Docker daemon and GCC, test the resulting
archive in a minimal image containing neither Python nor Node. Supply
the SHA-256 printed by the consumer gate for the trusted archive.

```sh
python3 -I tests/native-container.py tools.tar.gz "$EXPECTED_SHA256"
```

This optional smoke test imports only the tools, a shell, host link tools
and runtime libraries. It runs as an unprivileged user with no network
or host mounts and removes the temporary image. It never pulls images.

## Optional TLS client

Keep the original authenticated target-linked kit alongside its trusted
Python installation. The installed runtime object has disabled TLS stubs.
For a program importing `s6_tls`, build from the kit root with Python 3.10+
and a maintained OpenSSL 3 development package. This example assumes a new
output path under an existing private directory outside the kit.

```sh
python3 -I tools/stage6/build-tls.py "../developer tools" ../client.runelle ../client
```

The helper checks the kit inventory, host target, installed compiler and TLS
module. It invokes installed `runelle2 build` to compile the module and
application, then links the kit's full runtime with `R6_OPENSSL`. Only a
single program importing this module is supported. The output directory
must allow hard links for exclusive publication. Never use an untrusted
kit, installation, compiler environment or directory. The helper does not
modify the installed runtime or install system dependencies.

Linux uses system headers and libraries by default. On Apple Silicon set
`OPENSSL_ROOT_DIR` to the trusted OpenSSL 3 prefix. On Windows use the x64
MSVC developer prompt, set that variable and put its bin directory on PATH
for the DLLs. Windows expects libssl.lib and libcrypto.lib in lib/VC/x64/MD
or lib. Use an .exe output name. Keep host libraries updated. Configure
OpenSSL's trusted CA bundle and directory using SSL_CERT_FILE and SSL_CERT_DIR
as necessary. System keychains may differ from OpenSSL's trust paths.

```text
import s6_tls
// host and request are live Handle values owned by the caller.
let reply = tls_exchange(host, port, request, 65536u64, 5000, 0u64)
if u64(reply) == 0u64 { return 1 }
// Consume the binary response here, then release it.
r6_free(reply)
```

Use a service that knows the request framing and sends a TLS close
notification after one response. A peer waiting for the client to finish
first can time out. The client verifies the certificate chain and DNS or
IP subject alternative name. It neither parses HTTP nor supports persistent
sessions. Request and reply sizes are each limited to 1 MiB. The fourth
argument is a byte ceiling. A valid empty reply has a nonzero handle.

The fifth argument is one monotonic budget of 1–86400000 ms for resolution,
connect, handshake, request, response and close. Pass zero or a live Runelle
atomic as the last argument. Keep the atomic alive and leave it nonzero
after requesting cancellation until the call returns. A nested network
scope is refused. OS DNS workers can finish later. Scheduling, trust-store
access and local CPU work can add latency. Keep input bytes stable during
the call. Failure including timeout, cancellation, overflow or premature
EOF returns zero and discards partial data. The peer may already have
received the request. Avoid automatic replay and plaintext fallback.
