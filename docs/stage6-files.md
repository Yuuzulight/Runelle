# Stage 6 native file ABI

These C entry points take and return 64-bit values. A path is a vheap byte handle without embedded NUL. Whole-file reads, writes, existence and modification-time checks use the same path conversion as streams and directories. POSIX accepts native path bytes. Windows requires valid UTF-8 and uses wide-character APIs. Supply UTF-8 explicitly even when a launcher uses a legacy code page. Paths use the current process's permissions. They follow ordinary host path and symlink rules. Only expose these calls to trusted programs with filesystem authority.

| Function | Result |
| --- | --- |
| `r6_cwd()` | Owned path, bounded to 32,768 native path units including terminator |
| `r6_chdir(path)` | Change process working directory. Serialize externally with all relative path use. |
| `r6_dir_list(path)` | Owned sequence of NUL-terminated names in host enumeration order, excluding dot and dot-dot |
| `r6_rename(from, to)` | Rename within one filesystem, replacing a file where supported |
| `r6_remove(path)` | Remove one file or empty directory, without recursive traversal |
| `r6_file_open(path, mode)` | Opaque regular file stream. Modes 0 read existing, 1 create or truncate, 2 create or append, 3 update existing, 5 create new write-only. Mode 4 remains invalid. |
| `r6_stream_read(stream, n)` | Owned bytes, up to n. A positive request returning an empty handle indicates EOF. |
| `r6_stream_write(stream, bytes)` | Actual byte count, possibly short. Retry only the unwritten tail. |
| `r6_seek(stream, offset, origin)` | New absolute byte position. Signed offset from 0 start, 1 current, 2 end. Append writes still go to EOF. |
| `r6_fsync(stream)` | Flush writable file through fsync or Windows CRT commit |
| `r6_mmap(stream, offset, n)` | Owned snapshot of exactly n bytes from an absolute file offset without changing the stream position |
| `r6_file_close(stream)` | Consume the stream, including when OS close reports an error |

Handle-returning calls return zero on failure. Operations returning signed counts or positions return −1 on failure. Other operations return 0 or −1. Release owned byte handles with `r6_free`. Close streams explicitly. A stale, wrong-kind or concurrently busy stream fails without closing a different file. The usual vheap safety traps apply to invalid byte handles. The runtime reserves a stream slot before opening or truncating a path. A failed OS operation after creation can still leave a file.

## Exclusive creation for package staging

Use `r6_file_open(path, 5)` directly in a trusted local directory. POSIX requests `O_CREAT | O_EXCL` with mode 0600 subject to umask. Windows requests `_O_CREAT | _O_EXCL` and inherits directory ACLs. The OS decides creation in one open operation. An existing file remains untouched. A zero result carries no ownership and must never cause the caller to remove the path, retry in truncate mode, or assume the cause was a collision. No path or system error text is printed.

Write the complete payload, handling short writes and treating zero progress on a nonempty tail as failure. Check `r6_fsync` and always call `r6_file_close` once, including on earlier errors. Exclusive creation protects only the final name at open time. It neither guarantees private parent directories nor publishes completed content atomically. Other readers may observe partial bytes. Use a separate staging name for replacement and remember that `r6_rename` can overwrite an existing destination. Do not rely on these semantics for a shared network filesystem or an attacker-controlled parent.

## Snapshot semantics

Listings, individual transfers and mappings are bounded to 16 MiB. Directory results are all-or-error. The historical `r6_mmap` entry point returns an owned byte copy. POSIX uses positional reads. Windows saves and restores the locked stream cursor around binary reads and reports failure if restoration fails. Both validate the range against the opened file and reject a short range, including EOF during truncation. No file-backed pointer escapes or remains mapped. Release the result with `r6_free`, even for a successful zero-length range. Later writes, truncation, closing the stream or removing the file cannot change the copy. Serialize external writers when the copy must represent one consistent version, since a concurrent write may mix bytes from different versions.

The native fixture `tests/stage6-files.c` includes the runtime. Compile as a single translation unit with runtime link dependencies and assertions enabled. Run in an empty temporary working directory. It checks eight competing creators, table exhaustion before create and truncate, cross-API Unicode paths, stale handles, snapshot lifetime and cursor preservation.

For a Linux x64 Runelle ABI smoke test, set `RC6` to the trusted Stage 6 compiler and run from the repository root. The program expects a fresh temporary working directory and exits zero on success.

```sh
work=$(mktemp -d) &&
  "$RC6" tests/stage6-files.runelle -o "$work/files.o" &&
  cc -std=c11 -O2 bootstrap/linux/x64/stage6/runtime-stage6-vheap.c "$work/files.o" -Wl,-z,noexecstack -o "$work/files" &&
  (cd "$work" && ./files)
```
