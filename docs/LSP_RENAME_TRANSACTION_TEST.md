# Disposable rename transaction test

This opt-in Linux x64 acceptance client exercises the installed
`runelle2-lsp-core --stdio --open-module-rename` from
`296910eda7cec94d4d8ea66fc385898a0f03e02f`. It adds no editor write method
or installed command. The server only returns a versioned preview.

## Run

Use the trusted installed tools archive from the Linux x64
`tests/native-target.py --with-cores --archive` gate. For the original
review archive the command is

```sh
python3 -I tests/native-rename-transaction.py \
  --installed-archive /path/to/tools.tar.gz \
  --sha256 7f0c72e493a334427add409c71e94aef0744a2745dadc4db42f2cda2ad558344
```

For a separately authenticated build use its own verified digest. The host
harness requires Python, a Debian x64 GCC/C++17 toolchain and local Linux
Docker. It reuses the offline image builder, imports local files, and runs
a native C++ test client and compiled Runelle server without network, host
mounts, Node, Python or a search path inside the container. The root image
is read-only. The client accepts only `--disposable-workspace` and creates
a new private directory on the container's temporary filesystem per case.
No command accepts an existing workspace, external edit file or target URI.

## What is checked

The fixture opens four documents. An app imports a bridge which imports
the renamed function. An unrelated module exports the same spelling.
The client knows the complete expected edit set independently. It checks
the exact version vector, URI order, UTF-16 ranges, new spelling and all
three occurrences before using the returned edits. It applies the verified
edits backwards to private byte copies, preserving CRLF, the emoji, and
unchanged documents. A changed non-edited consumer invalidates the plan.

A supervisor locks the private parent, snapshots file identities, metadata
and bytes, and creates an exclusive sibling tree. Only the fixed plain
files with mode 0600, one link, expected owner/group and no extended
attributes are eligible. Both directories must have mode 0700. A worker
rechecks both complete trees immediately before one Linux
`renameat2(RENAME_EXCHANGE)`. The supervisor retains the original tree
and verifies both sides. If the worker fails after publication, including
SIGKILL, it exchanges them back only when both match known identities
and content. Unexpected trees stop recovery. The fixture verifies original
inodes and bytes on rollback and preserves independently changed files
on stale input. The temporary filesystem is discarded after the run.

## Limits

- The fixture checks one bounded, known program. Its independent oracle
  cannot authorize arbitrary previews. Disk identity and content checks
  supplement editor versions, which the server cannot observe in flight.
- Directory exchange needs kernel, filesystem and container support on
  the same mount. There is no per-file fallback. A successful swap replaces
  even unchanged file identities. Open descriptors can still see old data.
  Separate reads straddling a swap can observe different generations.
- The lock is advisory. The private parent and absence of outside writers
  are essential. Final verification and exchange are separate operations.
  A failed publication may be briefly visible before rollback.
- Recovery requires a living supervisor with its in-memory snapshots.
  There is no persistent journal, power-loss guarantee, recovery after
  supervisor death, or Windows/macOS qualification. This is a test of
  client behavior, not an atomic application guarantee for an editor.
