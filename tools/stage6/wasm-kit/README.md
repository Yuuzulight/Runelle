# Stage-6 Wasm buffer checks

From the repository root, use a trusted local Stage-6 compiler built from this branch.
Set RC to its absolute path and run the following with Node 24.

```sh
node tools/stage6/wasm-kit/check.js "$RC"
```

The default profile check compiles synthetic Runelle source through `--target wasm32` over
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

Without the input flag, the negative fixtures require exit 2 and empty stdout for imports, external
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

## Fixed-block guest heap

Compile `arena.runelle` through the normal Wasm target. The guest manages
64 blocks in one private page. Each holds a generation, a length and
1–126 u64 elements. This module owns the whole page. Keep the raw memory
export private and never combine this layout with AXPY on the same page.
Use `arena_alloc`, `arena_length`, `arena_store`, `arena_load` and
`arena_release` with BigInt arguments. A full heap returns handle 0n.
Invalid counts, stale handles, double frees and bad indices trap.
Release zeroes the payload. A slot retires before its generation wraps.
Handles only identify slots within one instance and confer no authority
across trust boundaries. Interpret payloads with BigInt.asUintN(64, v).

## Optional read-only input

From the repository root with installed tools, run

```sh
runelle2 check tools/stage6/wasm-kit/input.runelle --target wasm32 --wasm-input
runelle2 build tools/stage6/wasm-kit/input.runelle --target wasm32 --wasm-input -o weighted.wasm
node - <<'JS'
const {grantInput,weightedSum}=require('./tools/stage6/wasm-kit/input');
const bytes=require('node:fs').readFileSync('weighted.wasm');
const grant=grantInput(BigInt64Array.of(3n,4n,5n));
console.log(weightedSum(bytes,grant)); // 26n
JS
```

Both rc6 and runelle2 require the flag exactly once and one declaration
`extern fn input_at(index:i64) -> i64`. Other externs, signatures and
targets are refused. The generated module imports only runelle.input_at
with type (i64) -> i64. It receives no host memory or file handles.
There is no general callback registry. The flag permits compilation and
cannot grant access to data by itself.

The weightedSum adapter accepts only the pinned weighted_sum module and
a token for a private copy of up to 4096 signed 64-bit values. It rejects shared
buffers, out-of-range reads, excess calls and altered modules. Each use
creates a fresh instance. Multiplication and accumulation are checked.
Only trusted host code should create grants. A different embedding must
independently approve its module and bound its import. This ABI does not
limit CPU time or sandbox arbitrary JavaScript.

## Guest prefix sums with a read-only grant

Compile the existing guest allocator and the prefix function together.
From the repository root with Node 24 and RC set to the trusted Stage-6
compiler, run the focused check and example.

```sh
set -eu
kit=tools/stage6/wasm-kit
node "$kit/check-prefix.js" "$RC"
cat "$kit/arena.runelle" "$kit/prefix.runelle" |
  "$RC" --target wasm32 --wasm-input -o prefix.wasm
node - <<'JS'
const {grantInput,prefixSums}=require('./tools/stage6/wasm-kit/input');
const bytes=require('node:fs').readFileSync('prefix.wasm');
const token=grantInput(BigInt64Array.of(5n,-8n,12n));
const out=new BigInt64Array(3);
prefixSums(bytes,token,out);
console.log(Array.from(out)); // [5n, -3n, 9n]
JS
```

The host grants access to a private snapshot. Both reviewed computations
can consume that snapshot, each through its own pinned module. Every call
starts with a fresh instance and a new read budget. The sole import,
`runelle.input_at`, accepts each index exactly once in ascending order.
The client cannot supply a callback. Keep the grant factory and mutable
instance memory inside the trusted host.

`prefixSums` accepts 0–4096 signed 64-bit values and an equally long
BigInt64Array output backed by a fixed, private buffer. Empty input
performs no guest allocation. Otherwise the host allocates one guest block
at a time for up to 126 elements. The Runelle function validates the handle
and input range, adds each element to the previous signed total and stores
the resulting bits in the block. An overflowing prefix traps even when a
later value could cancel the overflow.

The adapter checks each result and the block carry against unbounded
BigInt arithmetic. It releases every allocated block in a finally clause,
including after a guest trap. Only after all reads and checks succeed
does it copy the complete staged result to the caller. A failed invocation
leaves the host output unchanged. The raw guest alone can write a partial
block before trapping. The test exercises that distinction, stale handles,
module substitution, grant reuse and overflow across block boundaries.

## A scoped heap shared through a read grant

`withHeap` uses two separately compiled, digest-pinned modules. The arena
owns its page and imports nothing. The weighted sum receives only
`runelle.input_at`. The host passes neither memory nor handles to the
consumer. Run the focused test and example with Node 24 from the repo root.

```sh
node tools/stage6/wasm-kit/check-heap.js "$RC"
node - "$RC" <<'JS'
const {execFileSync}=require('node:child_process');
const {withHeap}=require('./tools/stage6/wasm-kit/input');
const build=(name,...flags)=>execFileSync(process.argv[2],
  ['--target','wasm32',...flags,'tools/stage6/wasm-kit/'+name+'.runelle']);
const result=withHeap(build('arena'),build('input','--wasm-input'),heap=>{
  const block=heap.alloc(3n);
  heap.store(block,1n,4n);
  heap.store(block,2n,5n);
  const read=heap.grant(block,1n,2n);
  return heap.weighted(read);
});
console.log(result); // 14n
JS
```

Only trusted host code should receive the whole scope. Give a reader just
`weighted` and its opaque read token. BigInt counts and indices are checked
before Wasm can truncate them. Values are signed i64. Each block can have
one active grant, which freezes the entire block. Every `weighted` call
uses a fresh consumer and reads only the granted range in order, once per
element. A caught arithmetic trap leaves the block and grant unchanged.

`revoke(read)` permits writes again. `release(block)` revokes and clears
the slot. Exhaustion throws. Scope exit releases outstanding allocations
and invalidates all operations, including after an uncaught trap. The host
body runs synchronously. Returning a promise closes the scope immediately.
Neither a token copied by shape nor one from another scope is accepted.

## Runtime window dot product

From the repository root, compile the same source used by both GPU targets.

```sh
"$RC" --target wasm32 tools/stage6/ptx-kit/window.runelle -o window.wasm
node - <<'JS'
const {bindSignal}=require('./tools/stage6/wasm-kit/window');
const bytes=require('node:fs').readFileSync('window.wasm');
const dot=bindSignal(bytes,BigInt64Array.of(1n,-2n,3n,4n));
console.log(dot(0n,1n,3n)); // 4n, adjacent windows
console.log(dot(0n,0n,4n)); // 30n, energy
console.log(dot(4n,4n,0n)); // 0n, empty
JS
```

The adapter pins the exact default build and snapshots 0–11 signed
samples from a fixed private BigInt64Array. The returned function reuses
one private instance. BigInt start indices and length must describe two
windows within the actual snapshot. Invalid ranges throw RangeError
before Wasm conversion, including values that would wrap to i64. Padding
is inaccessible through this adapter. Arithmetic overflow raises a Wasm
trap and leaves the signal available for the next call. No imports,
shared buffers, raw memory exports or caller-supplied callbacks cross
the adapter boundary.

## Independent engine replay for R12

Run the optional lane on Linux x64 with LF sources, Node 24, a trusted
Stage-6 installation and the Mozilla SpiderMonkey 128 shell. Supply absolute
paths. A missing engine or Node substituted for the Mozilla shell fails the
lane. No download, installation, network service or hosted job is part of it.

```sh
BIN=/absolute/install/prefix/bin
JS128=/usr/lib/x86_64-linux-gnu/mozjs-128/js128
node tools/stage6/wasm-kit/check.js "$BIN/rc6"
node tools/stage6/wasm-kit/check-engines.js "$BIN" "$JS128"
```

The second command runs installed `runelle2 check` and two independent
`runelle2 build` outputs per source with `--target wasm32`. Each must match
installed `rc6` byte for byte. See [engine-pins.json](engine-pins.json) for
eight source and module SHA-256 pairs. The driver also pins the combined
module bytes and decimal BigInt vectors before running V8 once and two
fresh SpiderMonkey processes. Use the driver only with trusted tools and
fixtures. The shell helper is internal to this test.

### Observed on f026f8777d215354fa4e698a2db3d00b64a738e0

Node 24.22.3 (V8 13.6.233.17-node.63) and JavaScript-C128.14.0
agreed with the existing independent BigInt oracles on every row.
The final two columns classify expected traps by oracle cause. WebAssembly
reports a RuntimeError and supplies no separate status code for these traps.

| Fixture | Exact i64 | Range trap | Overflow trap |
| --- | ---: | ---: | ---: |
| filter | 219 | 3 | 35 |
| matrix | 211 | 9 | 37 |
| tensor | 214 | 27 | 16 |
| window | 182 | 24 | 51 |

Additional assertions cover f32 and f64 precision boundaries, fixed one-page
memory, retained input words, stale handles, cleared slots and malformed
module rejection. Seven modules have zero imports. The input fixture fails
the default build with status 2 and no output. With `--wasm-input` it needs
only `runelle.input_at`, fails linking without that function and receives
only bounded synthetic values. The test checks callback order and count
through invalid length, empty input, overflow and success. This covers core
Wasm on two CPU engines. WASI, Wasmtime and physical GPU execution remain
outside the lane.

Observed SHA-256 values for provenance follow. Host tool hashes are reported
for comparison since local linking can vary. The two Debian trixie amd64
packages were verified against the signed archive index and extracted
temporarily, version 128.14.0-1~deb13u1.

```text
28c38d8656fca58552e92addb7495d4cf7518c8fbba7397f6ef12e2bfa593aec  self-host objects 2 and 3
97ae3e409726f60f3f36b95e6f99901b16654483e39c30d8b20e6b6465f73c06  installed rc6
c42958774891d5c9e20f4fce45cdca08f5c6dcde80dec68fd96b8aa6ff7fd52e  installed runelle2
74db3480550b34b2ecdcf21671c5efe33f32adcab6e6ea6ed8b63831e073a5f1  js128
2d34088e491ae9a2a7c6643490ecf262808d492a52022492607f988958869c0f  libmozjs-128-0
c34544ffe72ebb8ca8fb7d26abf8c1eb1520564fd1e87ed6068b59e0a9461bd7  libmozjs-128-dev
```
