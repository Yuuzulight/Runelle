# Trusted scalar pair ABI, version 2

This private native host interface accepts one build-time selection. Leave
R6_TRUSTED_PAIR undefined to disable it. An authorized embedder can define
it as a quoted absolute UTF-8 path to a locally trusted immutable library.
Install the library and dependencies in protected storage before startup.
The fixed exports are the following C declarations, with C linkage and the
platform default C calling convention.

```c
#include <stdint.h>
extern const uint64_t runelle_pair_signature_v2; /* 0x5236493634583202 */
int32_t runelle_pair_call_v2(int64_t a, int64_t b, int64_t *out);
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
until the native function returns. The native function follows the Stage 6
checked scalar convention from #390. Write only on success and never retain
the private output pointer. Return 0 on success, 2 on safety fault or 3 on
arithmetic fault. A completed call returns two little-endian 64-bit words
in a new vheap buffer. Read status with r6_get64(result,0) and value with
r6_get64(result,1). Fault values are always zero. Release with r6_free.
A bad handle or unknown status returns the zero handle. The earlier draft
direct-return signature is deliberately incompatible and refused.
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

### Integration with a generated scalar library

For the Linux x64 math example in #390, compile this separate adapter
against its generated header and link against the matching verified
library. Configure R6_TRUSTED_PAIR to name the installed adapter. The
library and adapter must share the same protected deployment boundary.

```c
#include "math.h"
const uint64_t runelle_pair_signature_v2 = UINT64_C(0x5236493634583202);
int32_t runelle_pair_call_v2(int64_t a, int64_t b, int64_t *out) {
    return rn6_plus(a, b, out);
}
```

The Linux x64 interoperability check used #390 at
`90c0959767a00705c46d60d1ac00a267a01a40e8`. The generated header gave the
compiler a static type check on the wrapped export. The Runelle consumer
in tests/stage6-pair.runelle observed status 0 and value 42 for 37 + 5.
The local synthetic tests separately cover statuses 2, 3 and unsupported
status refusal.

See [direct export checks and platform limits](stage6-pair-origin.md).
