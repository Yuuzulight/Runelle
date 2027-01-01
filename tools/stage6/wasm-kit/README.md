# Stage-6 Wasm buffer checks

From the repository root, use a trusted local Stage-6 compiler built from this branch.
Set RC to its absolute path and run the following with Node 24.

```sh
node tools/stage6/wasm-kit/check.js "$RC"
```

The check compiles synthetic Runelle source through `--target wasm32` over
stdin and validates the resulting module in V8. It instantiates with zero
imports. The harness supplies no host functions, preopened files, shared
memory or runtime allocator. All byte changes stay inside the test instance.
The compiler runs as a local process. The test never executes a generated
native binary.

## What the module can do

The six existing `ptr_get8`, `ptr_set8`, `ptr_get64`, `ptr_set64`,
`ptr_getf64` and `ptr_setf64` intrinsics operate on an instance-owned
WebAssembly memory. Its export is named `memory`, and its minimum and
maximum size are both one 65,536-byte page. Scalar-only exports require no
memory. New instances start with zero bytes.

The base is a byte offset. The index and count are unsigned element units.
Pass all three as BigInt. Eight-byte elements are little-endian and may be
unaligned. Byte reads zero-extend and byte writes keep the low eight bits.
All successful setters return 0n. Each access requires index < count and
the complete element inside the page. High bits cannot silently disappear
during address narrowing. A failing store traps before changing its target.
Earlier successful writes remain visible. The count constrains each access
and provides no allocation ownership or separation between functions.

## What the check refuses

The negative fixtures require exit 2 and empty stdout for imports, external
functions, service declarations, surviving Handle signatures, heap and I/O
runtime requests, a memory export collision, and malformed pointer calls.
Both standard and spell declarations appear in the test. Successful controls
include a comment mentioning an import and a locally defined helper.

These checks apply to parsed declarations and surviving operations. A scalar
conversion such as `u64(Handle(x))` may disappear during lowering without
allocating or granting access to a host heap. The checks make no claim of
total source validation, instruction metering or rollback across calls.

## Front-end observations at d2040d6

Two malformed programs compiled on this revision. An embedded NUL after
a complete declaration ended tokenization before a following import. A
second definition of the same regular function replaced the first body.
Neither case produced a host import. Treat these as distinct source
validation gaps on that historical revision. The integrated #405 base
rejects both cases on all three direct targets. The backend suite checks
stdin, file input and preservation of existing output.

## Explicit host grant for binary64 AXPY

The optional Node 24 adapter in `axpy.js` allows one bounded operation,
`out[i] = alpha * x[i] + y[i]`. The Runelle function performs a binary64
multiply followed by a binary64 add. The adapter checks every result against
JavaScript arithmetic, including the sign of zero. From the repository root
with a trusted Stage-6 compiler, run the focused check or the full check above.

```sh
node tools/stage6/wasm-kit/check-axpy.js "$RC"
```

An embedding host explicitly creates a grant. This example compiles the
reviewed source and prints `[4, 8, 12]`.

```sh
node - "$RC" <<'JS'
const {execFileSync} = require('node:child_process');
const {grantAxpy, runAxpy} = require('./tools/stage6/wasm-kit/axpy');
const bytes = execFileSync(process.argv[2],
  ['--target', 'wasm32', 'tools/stage6/wasm-kit/axpy.runelle']);
const cap = grantAxpy(bytes);
const out = new Float64Array(3);
runAxpy(cap, 3, 2, Float64Array.of(1,2,3), Float64Array.of(2,4,6), out);
console.log(Array.from(out));
JS
```

The grant requires the exact compiler output pinned in `axpy.js` and zero
imports. Review changed bytes before updating the pin. The frozen token
identifies the grant by object identity and can be reused. Keep the grant
factory with the trusted host. Pass only the token and the invocation
function to a client. This assumes trusted JavaScript and built-ins within
the process. It supplies no isolation against code with full Node access.

- Before instantiation, require an integer count of 1–2730, finite scale
  and inputs, and three Float64Array views each exactly that long. Require
  distinct fixed, non-shared backing buffers, including for disjoint views.
- Each invocation creates a fresh instance. Two input regions and one
  output region start at byte offsets 0, 21,840 and 43,680. Each holds
  at most 2,730 elements. The last 16 bytes remain unused. Caller arrays,
  pointers and offset choices never enter the Wasm function.
- The output region starts with NaN sentinels. A nonfinite result triggers
  a Runelle `geis` trap. A trap, wrong return count, unwritten element or
  incorrect result leaves caller output unchanged. Only a complete verified
  result is copied back. This guarantee belongs to the adapter. The test
  demonstrates partial writes when calling the raw Wasm function directly.
