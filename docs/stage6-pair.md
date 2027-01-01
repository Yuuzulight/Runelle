# Trusted scalar pair ABI, version 1

This private native host interface accepts one build-time selection. Leave
R6_TRUSTED_PAIR undefined to disable it. An authorized embedder can define
it as a quoted absolute UTF-8 path to a locally trusted immutable library.
Install the library and dependencies in protected storage before startup.
The fixed exports are the following C declarations, with C linkage and the
platform default C calling convention.

```c
#include <stdint.h>
extern const uint64_t runelle_pair_signature_v1; /* 0x5236493634583201 */
int64_t runelle_pair_call_v1(int64_t a, int64_t b);
```

Require the actual exported data word to contain the stated value. Missing
exports and a different tag fail closed. The tag detects ABI mismatches
among trusted producers. It cannot authenticate arbitrary code. Loading
a library already runs native constructors. Hosts must approve the exact
artifact independently and ensure its path cannot be substituted.

```text
extern fn r6_pair_open() -> Handle
extern fn r6_pair_call(lib: Handle, a: i64, b: i64) -> Handle
extern fn r6_pair_close(lib: Handle) -> i64
```

Open returns an opaque token or zero. Each call holds an exclusive borrow
until the native function returns. A successful call returns a new eight-byte
little-endian vheap buffer. Read it with r6_get64(result,0) and release it
with r6_free. Failure returns zero, distinct from all signed scalar values.
Close consumes the token and reports 0 or −1. Busy, wrong-kind and stale
tokens fail. Discovery handles from r6_dlopen cannot authorize a call.
Neither the symbol name nor a pointer is a language argument.

Package verification, app linking and native trust remain separate decisions.
Do not turn a downloaded package, URL or automatic registry update into a
trusted library selection. Apps needing a different ABI must keep their own
typed wrappers. The runtime supplies no variable-arity dispatch or sandbox.

Run `python3 tests/stage6-pair.py` for local synthetic libraries, signature
mismatch, absent exports, disabled and relative paths, exclusive borrow and
stale-handle checks.
