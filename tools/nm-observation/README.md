# Linux nm observation for #240

Diagnostic draft only. The parent is 8fec0ed30ec49d9dc728503fb38339d56daddcee. From this trusted checkout on Linux x64 with GNU build tools run

```
node tools/nm-observation/check.js
node tools/nm-observation/run.js
```

The first command checks output identity, propagation of the same synthetic timeout error, argument identity and bounded reporting. The second runs the existing Forms1, Choose1 and direct Linux scalar tests serially with their original assertions. The preload times only their existing `nm -S main` calls. It forwards the original options including the 5000 ms deadline. No tool substitution, retries, extra nm invocation, binary capture or fixture changes. A failed test, missing summary, wrong deadline or changed call count fails the probe.

- Expect 44 calls in form-native (26 Forms1 then 18 Choose1) and 35 in linux-x64. Ordinals are per process in observed order. An earlier failure can shorten a group.
- Times are monotonic microseconds around the synchronous Node API including spawning and reaping. Zero counts successful returns. The first three errors per process retain only numeric timing, ordinal, status, bounded error/signal categories and byte counts. No paths, arguments, environment, stderr, fixture data or PIDs are logged.
- Parent CPU microseconds, major faults and context switches cover the calling process during the observed calls. They exclude child CPU. Throttling counters span the test file and can include unrelated cgroup activity. Unavailable counters are null.
- The launcher bounds captured TAP at 256 KiB per stream and 150 seconds overall. It prints the two fixed summaries and runner status only. Timing adds small overhead. These selected tests omit earlier CI activity and cannot establish cause, full Linux qualification or a fix.
