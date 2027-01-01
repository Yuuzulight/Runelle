# Stage 6 native file ABI

These C entry points take and return 64-bit values. A path is a vheap byte handle without embedded NUL. The new functions use native path bytes on POSIX and strict UTF-8 on Windows. Paths use the current process's permissions. They follow ordinary host path and symlink rules. Only expose these calls to trusted programs with filesystem authority.

| Function | Result |
| --- | --- |
| `r6_cwd()` | Owned path, bounded to 32,768 native path units including terminator |
| `r6_chdir(path)` | Change process working directory. Serialize externally with all relative path use. |
| `r6_dir_list(path)` | Owned sequence of NUL-terminated names in host enumeration order, excluding dot and dot-dot |
| `r6_rename(from, to)` | Rename within one filesystem, replacing a file where supported |
| `r6_remove(path)` | Remove one file or empty directory, without recursive traversal |
| `r6_file_open(path, mode)` | Opaque regular file stream. Modes 0 read existing, 1 create or truncate, 2 create or append, 3 update existing |
| `r6_stream_read(stream, n)` | Owned bytes, up to n. A positive request returning an empty handle indicates EOF. |
| `r6_stream_write(stream, bytes)` | Actual byte count, possibly short. Retry only the unwritten tail. |
| `r6_seek(stream, offset, origin)` | New absolute byte position. Signed offset from 0 start, 1 current, 2 end. Append writes still go to EOF. |
| `r6_fsync(stream)` | Flush writable file through fsync or Windows CRT commit |
| `r6_mmap(stream, offset, n)` | Owned snapshot of exactly n bytes from an absolute file offset without changing the stream position |
| `r6_file_close(stream)` | Consume the stream, including when OS close reports an error |

Handle-returning calls return zero on failure. Operations returning signed counts or positions return −1 on failure. Other operations return 0 or −1. Release owned byte handles with `r6_free`. Close streams explicitly. A stale, wrong-kind or concurrently busy stream fails without closing a different file. The usual vheap safety traps apply to invalid byte handles. Creation and truncation are host operations and do not roll back if later allocation fails.

Listings, individual transfers and mappings are bounded to 16 MiB. Directory results are all-or-error. Mapping uses a read-only file view, copies into vheap and releases the view before return. **Keep the file stable throughout mapping.** Concurrent truncation can fault a mapped read on the host. Use stream reads for externally mutable files. Subsequent file changes cannot affect the returned copy.

The native fixture `tests/stage6-files.c` includes the runtime. Compile as a single translation unit with runtime link dependencies and assertions enabled. Run in an empty temporary working directory.
