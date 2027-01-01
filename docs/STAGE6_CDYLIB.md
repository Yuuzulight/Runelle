# Runelle 2.0 shared libraries on Linux x86-64

Build the native Stage-6 CLI and self-hosted compiler from the same revision. Set
`RUNELLE_RC6` to that compiler if it is outside the CLI search path. The following
example requires a trusted, writable build directory, GNU coreutils and a
GCC-compatible host C compiler/linker (`RUNELLE_CC`, default `cc`).

```sh
cat > math.runelle <<'RUNELLE'
module math
export fn plus(x: i64, y: i64) -> i64 { return x + y }
RUNELLE
runelle2 build math.runelle --emit-cdylib libmath.so --emit-header math.h
cat > caller.c <<'C'
#include "math.h"
#include <assert.h>
int main(void) {
    int64_t x = 0;
    assert(rn6_plus(20, 22, &x) == 0 && x == 42);
    assert(rn6_plus(INT64_MAX, 1, &x) == 3 && x == 42);
    return 0;
}
C
cc -std=c11 caller.c ./libmath.so -o caller
./caller
```

Omitting `--emit-header` replaces the library's `.so` suffix with `.h`. Both
destinations must be fresh names on the same filesystem. The CLI builds in an
exclusive, mode-0700 directory under the library destination, then publishes the
finished header and library using no-clobber hard links. It rolls back the new
header if linking the second name fails. The pair is not a filesystem transaction.
Use a single writer and consume artifacts only after a successful exit. Interruption
or cleanup failure can leave a staging directory or orphan header.

## Experimental C contract

* Explicitly exported functions become `rn6_<name>` in the generated C/C++ header.
  Types map from `i32`, `i64`, `u64`, `f32`, `f64` to `int32_t`, `int64_t`,
  `uint64_t`, `float`, `double` respectively. Up to 32 scalar inputs are accepted.
* The return value is an `int32_t` status. For non-void results the final argument
  is a writable, correctly aligned pointer to caller-owned storage of the result
  type. The library neither retains nor allocates this storage. Only success (0)
  writes the result. A null output or safety trap returns 2, an arithmetic trap
  returns 3. Non-null pointer validity is the caller's responsibility.
* The native compiler validates source types before flattening and emits a private
  R6C1 descriptor consumed by the CLI. Ordinary RMI1 output is unchanged. The C
  shim catches generated trap branches inside each call using thread-local
  `setjmp`/ `longjmp`. Internal symbols and the trap sink are hidden. Callers
  may use separate threads. Asynchronous reentry on the same thread is unsupported.
  Stack exhaustion, signals and bugs in native code are outside this contract.
* Use closed, trusted source modules. Foreign declarations, indirect calls,
  services, pointer operations, generic exports, aggregate or handle signatures,
  Bool signatures, custom objects, runtime linking and module imports are outside
  this profile. There is no sandbox. Neither the runtime object nor Node.js is
  needed by the resulting library. Other OS/architecture combinations have no
  shared-library support in this implementation.

Run `node --test tests/stage6-cli-incremental.test.js` on Linux x64 for host calls,
trap recovery, symbol visibility, negative cases and the existing CLI suite.
