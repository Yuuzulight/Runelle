# Self-Hosted Runelle Package Registry (`tools/registry/`)

Runelle ships a zero-dependency, content-addressed HTTP package registry built strictly on Node.js stdlib (`node:http`, `node:crypto`, `node:fs`, `node:path`).

Core local Stage-4 workflows (`runelle-stage4.sh init|resolve|lock|verify-lock|build|run|test`) remain **100% pure-POSIX and zero-Node**. The optional network registry subcommands (`registry-serve|publish|fetch|search|yank`) delegate to `tools/registry/registry-cli.js`.

## Canonical Bundle Format (`runelle-bundle/v1`)

Package directories are packed deterministically across Linux, macOS, and Windows:

```json
{
  "format": "runelle-bundle/v1",
  "name": "math_lib",
  "version": "1.0.0",
  "files": [
    { "path": "runelle.pkg", "sha256": "<64-hex>", "contentBase64": "..." },
    { "path": "src/lib.runelle", "sha256": "<64-hex>", "contentBase64": "..." }
  ]
}
```

- Paths are POSIX-normalized (`/`), strictly sorted, unique, and validated against traversal (`..`, absolute paths, drive letters, backslashes, null bytes, symlinks).
- `runelle.pkg` is mandatory in every bundle.
- `target/`, `.git/`, and `node_modules/` are excluded.
- Content digest is the lowercase hex SHA-256 of the exact canonical UTF-8 JSON bytes (`blobs/<sha256>.json`).

## HTTP API (`runelle-registry/v1`)

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/v1/health` | Registry health, package/version counts, and signature enforcement mode |
| `GET` | `/v1/index` | Sorted summary index of all packages |
| `GET` | `/v1/search?q=<query>` | Case-insensitive substring search over name, description, and keywords |
| `GET` | `/v1/packages/<name>` | Full version map, owner key ID, and `latest` (excluding yanked versions) |
| `PUT` | `/v1/packages/<name>/<version>` | Immutable publish (`201 Created`, `409 Conflict` on duplicate version, SHA-256 & optional Ed25519 verification) |
| `GET` | `/v1/packages/<name>/<version>/archive` | Downloads canonical bundle with `X-Runelle-SHA256`, `X-Runelle-Yanked`, and optional signature headers |
| `POST` | `/v1/packages/<name>/<version>/yank` | Marks (or unyanks) a version without deleting its immutable blob |

## Security Invariants

- **Immutability**: Duplicate `<name>@<version>` publishes always fail with `409 Conflict`, including after yank.
- **Integrity**: Server and client verify SHA-256 over exact bundle bytes and every embedded file.
- **Ed25519 Signing**: Optional on default dev registries; mandatory under `--require-signature` or `--trusted-key`. Once a package is published with a signing key, subsequent versions are pinned to that `ownerKeyId`.
- **Path-Traversal Defense**: Raw URL paths reject `%2e`, `%2f`, `%5c`, `%00`, `\`, `..`, and `//` before decoding; package names match `[A-Za-z0-9][A-Za-z0-9_-]{0,63}`; versions follow strict SemVer 2.0.0; resolved storage/extraction paths are checked with `path.relative`.
- **Cross-OS Atomic Writes**: Index, blob, and extracted file writes use `fsync` + temp-file rename with bounded retries on Windows transient `EPERM`/`EACCES`/`EBUSY` errors.

## CLI Usage

```sh
# 1. Generate Ed25519 signing keys
node tools/registry/registry-cli.js keygen --out ./keys --name dev

# 2. Start local registry (binds 127.0.0.1 by default)
node tools/registry/registry-cli.js serve --data ./registry-data --port 8787
# Or via runelle-stage4.sh:
sh bootstrap/linux/x64/stage4/runelle-stage4.sh registry-serve --data ./registry-data --port 8787

# 3. Publish a signed package
node tools/registry/registry-cli.js publish \
  --registry http://127.0.0.1:8787 \
  --dir ./math_lib \
  --key ./keys/dev.priv.pem \
  --description "Checked integer math helpers" \
  --keywords math,i32

# 4. Search, fetch, verify, and yank
node tools/registry/registry-cli.js search --registry http://127.0.0.1:8787 --query math
node tools/registry/registry-cli.js fetch \
  --registry http://127.0.0.1:8787 \
  --name math_lib --version 1.0.0 \
  --pub ./keys/dev.pub.pem \
  --out ./consumer/deps/math_lib
node tools/registry/registry-cli.js verify --dir ./math_lib
node tools/registry/registry-cli.js yank \
  --registry http://127.0.0.1:8787 \
  --name math_lib --version 1.0.0 \
  --key ./keys/dev.priv.pem --reason "superseded"
```

After fetching into a project's `deps/` directory, declare `dep math_lib deps/math_lib` in `runelle.pkg` and use `runelle-stage4.sh lock|verify-lock|build|run|test` completely offline with zero Node.js.
