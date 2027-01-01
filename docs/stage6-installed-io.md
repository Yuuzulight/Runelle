# Installed Stage 6 I/O

The Linux x64 developer installation copies Runelle library sources into
`stdlib/stage6` and ships the default runtime object beside the compiler.
Build the module before importing it. For example, with an absolute
`PREFIX` and a source checkout as the current directory, use a fresh work
directory for the following client.

```sh
set -eu
cli="$PREFIX/bin/runelle2"
client="$PWD/tests/stage6-capture-client.runelle"
work=$(mktemp -d)
cd "$work"
"$cli" build "$PREFIX/stdlib/stage6/capture.runelle" --lib --emit-rmi capture.rmi -o capture.o
"$cli" check "$client" --import-rmi capture.rmi
"$cli" build "$client" --import-rmi capture.rmi --link-obj capture.o -o client.o --emit-exe "$work/client"
"$work/client" parent
```

Use `import s6_streams` and build `streams.runelle` the same way. These
modules borrow inputs. Keep handles live and stable during calls. Free each
nonzero returned byte handle with `r6_free`, including empty buffers.

## Files and settings

- `stream_open(path, mode)` uses [native modes](stage6-files.md). Modes 0, 1,
  2, 3 and 5 read, truncate, append, update and exclusively create respectively.
  A zero token means failure. Call `stream_close` once for each open.
- `stream_seek(stream, offset, origin)` returns the absolute position or −1.
  Use 0, 1 or 2 for start, current position or end. `stream_read(stream, n)`
  returns up to n bytes. For positive n, an owned empty buffer means EOF.
  Zero handle means failure. Each request is limited to 16 MiB.
- `stream_write_all(stream, bytes)` retries short transfers of a buffer up to
  16 MiB. Failure can leave a prefix written. Check it, `stream_sync` and
  `stream_close` individually for zero success or −1 failure.
- `dir_snapshot(path)` returns an owned list in host order. Start at byte zero.
  Call `dir_entry(list, offset)` and advance by the returned name's byte length
  plus one until the offset equals the list length. Each name is an owned
  copy. Invalid offsets, end and missing delimiters return zero.
- `settings_patch(path, offset, expected, replacement)` changes exactly one
  matching byte range in an existing regular file. Input and result are capped
  at 1 MiB. Other bytes, including unknown fields and line endings, survive.
  It creates a sibling with suffix `.new` exclusively, writes, syncs, closes,
  then renames it over the destination. Success returns zero. On failure it
  returns −1 and attempts cleanup only for a stage it opened. A pre-existing
  stage is left alone. The original remains visible until replacement.

Use this helper only for ordinary files in a trusted private directory with
serialized writers and stable working directory. It does not resolve symlink
ownership, lock concurrent editors or preserve file identity, ACLs, permissions
or other metadata. POSIX staging requests mode 0600. Atomic visibility depends
on same-directory replacement semantics. There is no directory fsync or
power-loss durability guarantee. Keep registry locking and publication separate.

## Child output

`import s6_capture` exposes `capture_run(argv, timeout_ms, cancel)`. Pass a
trusted executable and arguments as 1–65536 NUL-separated bytes, a deadline
of 1–86400000 ms and zero or a live atomic handle. The child inherits process
authority. No shell is needed. Windows retains the runtime's ANSI argument
encoding. A zero record indicates failure, cancellation, overflow or timeout.
For a nonzero record, `capture_status` returns 0–255 or −1 for malformed data.
`capture_stdout` and `capture_stderr` return independent binary copies, each
bounded to 1 MiB. Free both copies and the record separately. See
[process lifetime](stage6-process.md).

## Installed access and verification

Whole-file helpers and wait-only execution remain in `s6_io`. The default
native runtime also supports raw [TCP, UDP, DNS, poll and deadlines](stage6-net.md)
via explicit extern declarations. The HTTP and WebSocket source modules provide
protocol helpers. The default installed object contains disabled TLS and
WebSocket challenge stubs. A program requiring them needs a separately built
full runtime with `R6_OPENSSL`, OpenSSL 3, trusted roots and explicit native
linkage. Use the [optional client builder](../tools/stage6/NATIVE.md#optional-tls-client) with a matching target kit. See [TLS setup](stage6-tls.md). Do not retry TLS failures in plaintext.

From the checkout, run `python3 tests/stage6-installed-io.py "$PREFIX"` on
Linux x64. It uses the installed CLI, installed sources and installed runtime
in a temporary directory. The short-write control uses a child-only file size
limit. For the separate enabled transport run
`python3 tests/stage6-loopback.py "$PREFIX/bin/rc6"`. That fixture uses the
checkout's runtime source and a local test CA.
