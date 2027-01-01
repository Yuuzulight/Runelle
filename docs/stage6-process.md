# Stage 6 child capture

Use only with trusted executable paths and arguments. The host explicitly grants process execution. This API runs a child with the parent's environment and working directory. It provides no sandboxing. Pass an absolute executable path for deterministic selection. Input is a vheap byte array of NUL-separated arguments beginning with the executable. A single trailing NUL is optional. Standard input is the null device.

* `r6_spawn_capture(argv_h)` uses a 60-second deadline and no cancellation handle.
* `r6_spawn_capture_timed(argv_h, timeout_ms, cancel_h)` requires a signed millisecond timeout from 1 through 86,400,000. Pass zero for no cancellation. Otherwise pass a live `r6_atomic_new(0)` handle and store 1 from another thread to request cancellation. Leave it set and keep it alive until capture returns. A nonzero initial value prevents launch. Invalid atomic handles follow ordinary runtime safety traps.

Success returns an owned vheap buffer. Its first two little-endian 64-bit words contain the low eight bits of the exit status and the byte length of stdout. Raw stdout bytes follow, then all remaining bytes are stderr. A nonzero exit status still produces a record. Free the buffer with `r6_free`. Each stream is limited separately to 1 MiB. Return zero and discard both streams on invalid timeout, launch or pipe failure, cancellation, timeout, overflow or POSIX signal exit.

The deadline uses a monotonic clock. Both pipes drain during execution. Waits use slices of at most 10 ms even after both pipes close. Cancellation cannot interrupt synchronous OS launch calls. Scheduling and termination cleanup can add latency beyond the deadline.

On failure the POSIX runner signals the new process group and reaps the direct child. The host must leave child reaping to this call and avoid concurrent SIGCHLD disposition changes. Children escaping the group are outside its control. Windows assigns the suspended process to a job before resuming, fails closed if assignment fails, and requests job termination on capture failure. The termination wait is limited to one second. This API does not roll back effects performed before cancellation.

Run `python3 tests/stage6-io.py` for the native fixture. It covers binary output, separate stderr, nonzero exit, output overflow, launch failure, cancellation before launch, and timeout and cancellation during execution with both open and closed pipes.
