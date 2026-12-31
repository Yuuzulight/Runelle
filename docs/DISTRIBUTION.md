# Runelle Distribution, Reproducible Packaging & Zero-Node Native CLI

Runelle distributes standalone, checksum-verified release archives for four native targets alongside a pure Stage-4 single-binary `runelle` CLI that runs with **zero Node.js** and **zero shell wrappers** at runtime.

## Supported Release Targets

| Target | Format | Included Layout |
| --- | --- | --- |
| `linux-x64` | `.tar.gz` | `bin/`, `runtime/`, `stdlib/`, `stage4/`, `tools/{lsp,incremental,verify}/`, `editors/vscode/`, `docs/`, `scripts/` |
| `linux-arm64` | `.tar.gz` | same normalized layout |
| `darwin-arm64` | `.tar.gz` | same normalized layout |
| `win64` | `.zip` | same normalized layout (`.exe` executables when provided via `--bin-dir`) |

## Zero-Node Native `runelle` CLI

`bootstrap/linux/x64/stage4/runelle-cli.runelle` compiles natively with `rc4_3` or `rc4opt_3` + `runtime-stage4.o` + `runtime-stage4-cli.o` (and links cleanly with `runtime-stage4-agent-portable.o` too) into a standalone executable (`runelle`) with `NEEDED: [libc.so.6]` only on Linux.

```sh
# Built-in pure-Runelle commands (no external tools required):
runelle version
runelle help
runelle init <dir> <name> [--spell]
runelle fmt <file> [--check]
runelle doc <file>
runelle check <file>
runelle migrate <file-or-dir> [--check|--write] [--to-edition 2026] [--to-spell|--to-standard]

# Native compiler & package manager orchestration (direct POSIX/Win32 exec, zero bash/Node):
runelle build <file-or-dir> [-o <out>] [--opt|--fast|--win64|--arm64|--arm64-macho|--ptx]
runelle run <file-or-dir> [-- <args...>]
runelle test <dir>
runelle pkg <subcmd...>
```

Tool discovery checks explicit flags (`--bin-dir`, `--rc4`, `--runtime-obj`, `--pkg-bin`), then environment variables (`RUNELLE_BIN_DIR`, `RUNELLE_STAGE4_BIN_DIR`, `RUNELLE_HOME`), then the directory containing the `runelle` binary itself (`argv[0]`).

### Editions, `min_runelle`, and `runelle migrate`

- `runelle.pkg` supports optional `edition = 2026` and `min_runelle = 1.1.0` keys (manifests omitting them remain valid). Unknown editions or newer `min_runelle` requirements fail fast with an upgrade hint.
- `runelle migrate` is token-aware (preserves `//` comments and `"..."` string literals), defaults to dry-run `--check` (exit `1` if changes are needed, `0` if up to date), applies changes in-place with `--write`, and is strictly idempotent.

## Reproducible Release Packaging

`tools/release/package-release.js` uses only Node.js built-ins and produces byte-identical archives across repeated runs when given the same `--version`, `--source-date-epoch`, and inputs:

- Sorted POSIX paths with deduplication.
- Fixed file modes (`0755` for executables/scripts, `0644` for sources/docs).
- Fixed mtime (`SOURCE_DATE_EPOCH`, default `1704067200`), `uid=0`, `gid=0`, empty `uname`/`gname`.
- Normalized gzip header (zeroed mtime bytes `4..7`, OS byte `0x03`).
- Deterministic ZIP headers (fixed DOS timestamp, sorted central directory, explicit UTF-8 flag, reproducible CRC32).
- Per-target prebuilt binaries via repeatable `--bin-dir-for <target>=<dir>` (or shared `--bin-dir <dir>`).

```sh
# Build reproducible archives, SHA256SUMS, and manifest.json into a caller directory:
node tools/release/package-release.js \
  --target all \
  --version 1.1.0 \
  --source-date-epoch 1704067200 \
  --bin-dir-for linux-x64=./dist-bin-linux-x64 \
  --out ./release-out

# Verify checksums:
(cd release-out && sha256sum -c SHA256SUMS)
```

`package-release.js` never creates git tags or publishes GitHub Releases.

## Installing a Release

### Linux & macOS (POSIX `/bin/sh`)

Offline (verified against `SHA256SUMS`):

```sh
sh scripts/install-runelle.sh \
  --archive ./release-out/runelle-1.1.0-linux-x64.tar.gz \
  --checksums ./release-out/SHA256SUMS \
  --prefix "$HOME/.local/runelle"
```

From a release host:

```sh
sh scripts/install-runelle.sh \
  --base-url https://releases.example.invalid/runelle/1.1.0 \
  --version 1.1.0 \
  --prefix "$HOME/.local/runelle"
```

### Windows (PowerShell)

```powershell
.\scripts\install-runelle.ps1 `
  -Archive .\release-out\runelle-1.1.0-win64.zip `
  -Checksums .\release-out\SHA256SUMS `
  -Prefix "$env:LOCALAPPDATA\Runelle"
```

Both installers verify SHA-256 checksums before extraction and never invoke privilege escalation silently.
