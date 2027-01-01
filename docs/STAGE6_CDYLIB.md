# Runelle 2.0 shared libraries from Linux x86-64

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
  `uint64_t`, `float`, `double` respectively. x64 accepts up to 32 scalar inputs.
  Both ARM64 targets limit public functions to eight inputs to avoid differences
  in stack argument packing. The result pointer is handled by the host C shim.
* The return value is an `int32_t` status. For non-void results the final argument
  is a writable, correctly aligned pointer to caller-owned storage of the result
  type. The library neither retains nor allocates this storage. Only success (0)
  writes the result. A null output or safety trap returns 2, an arithmetic trap
  returns 3. Non-null pointer validity is the caller's responsibility.
* The native compiler validates source types before flattening and emits a private
  R6C1 descriptor for scalar modules consumed by the CLI. Ordinary RMI1 output is unchanged. The C
  shim on Linux and macOS catches traps using thread-local `setjmp`/`longjmp`.
  Windows uses ordinary returns through generated frames, with the carry flag
  for private call failure and thread-local status in the shim. This avoids
  unwinding through COFF functions without SEH metadata. Only C wrappers are
  exported. Callers
  may use separate threads. Asynchronous reentry on the same thread is unsupported.
  Stack exhaustion, signals and bugs in native code are outside this contract.
* Use trusted source modules. Outside the CPair profile below, foreign declarations, indirect calls,
  services, pointer operations, generic exports, aggregate or handle signatures,
  Bool signatures, custom objects, runtime linking and module imports are outside
  this profile. There is no sandbox. Neither the runtime object nor Node.js is
  needed by the resulting library.

Run `node --test tests/stage6-cli-incremental.test.js` on Linux x64 for host calls,
trap recovery, symbol visibility, negative cases and the existing CLI suite.

## Staging for another native linker

The Linux x64 CLI can also prepare a header, object and C shim without running
a linker. Select one target per fresh output directory. For example, on Linux x64
with the module above, run

```sh
runelle2 build math.runelle --target arm64-macho --emit-cdylib math.dylib --stage-link
```

Copy the resulting `math.h`, `math.dylib.o` and `math.dylib.c` together to a
trusted directory on the destination host. Only the final native link creates
the library. The same no-clobber and single-writer requirements apply to staging
all three files. If publication fails the CLI tries to remove earlier files it
created. Keep all outputs of failed or interrupted runs out of use. The native
link commands below require fresh names and may overwrite existing files.

| Target | Library argument | Native link command |
| --- | --- | --- |
| `x64-elf` or `arm64-elf` | `math.so` | `cc -std=c11 -O2 -fPIC -shared -Wl,-z,defs,-z,noexecstack,-z,text,-z,relro,-z,now math.so.c math.so.o -o math.so` |
| `arm64-macho` | `math.dylib` | `cc -std=c11 -O2 -fPIC -dynamiclib -Wl,-install_name,@loader_path/math.dylib math.dylib.c math.dylib.o -o math.dylib` |
| `win64-coff` | `math.dll` | `cl /nologo /std:c11 /O2 /MD /LD math.dll.c /Fobridge.obj math.dll.obj /Femath.dll /link /INCREMENTAL:NO /IMPLIB:math.lib` |

On Windows use an x64 MSVC developer shell and link callers with `math.lib`.
Place the DLL alongside the executable. On Linux and macOS link the caller
with the shared library in its working directory.

For the native ABI tests run `node tools/stage6/cdylib-host.cjs generate artifacts/cdylib`
on Linux x64. Transfer the directory to each corresponding host and run
`node tools/stage6/cdylib-host.cjs verify artifacts/cdylib <target>` from the same
revision. Verification checks the host, links and loads a real library, inspects
exports and runs threaded C calls including nested failures. Object generation
alone does not establish that a target passed native verification.

## Compiler-checked CPair input and fixed host import

An export can take one or two CPair records by value, or one CPair and
one signed `i64` in either order. Each of these exports returns an `i64`. In this experimental profile the name, field names, order, types and
arity are part of the contract. Only the single-input signature is
available for the trusted, statically linked host function `c_pair`.

```runelle
module pairdemo
struct CPair { first: i64, second: i64 }
extern fn c_pair(p: CPair) -> i64
export fn combine(p: CPair) -> i64 { return c_pair(p) + p.second }
export fn determinant(left: CPair, right: CPair) -> i64 {
  return left.first * right.second - left.second * right.first
}
export fn affine(p: CPair, x: i64) -> i64 { return p.first * x + p.second }
export fn residual(x: i64, p: CPair) -> i64 { return x - p.first * p.second }
```

The native compiler checks the nominal type before lowering. It rejects
other record names, scalar companions other than `i64`, more than two
inputs when a record is present, nested fields, alternate field types,
record results, scalar substitutes for the import, function pointers and
other externs. Without `c_pair`, ordinary Linux x64 linking works directly.
With that declaration, use `--stage-link` and supply the provider at final
native link. The source names `pair` and `host_pair` are reserved for this
profile's generated C names. Use the compiler and CLI from the same build.

For a Linux x64 rehearsal, run in a fresh directory with `repo` set to the
absolute checkout and the matching tools on PATH.

```sh
kit="$repo/tools/stage6"
runelle2 build "$kit/cdylib-pair.runelle" --emit-cdylib pairdemo.so --stage-link
cc -std=c11 -O2 -fPIC -I. -shared -Wl,-z,defs,-z,noexecstack,-z,text,-z,relro,-z,now \
  pairdemo.so.c pairdemo.so.o "$kit/cdylib-pair-provider.c" -o pairdemo.so
cc -std=c11 -I. "$kit/cdylib-pair-call.c" ./pairdemo.so -o caller
c++ -std=c++17 -I. -x c++ "$kit/cdylib-pair-call.c" -x none ./pairdemo.so -o caller-cpp
./caller
./caller-cpp
```

The generated header exposes these declarations and asserts the layout in
C11 and C++17. The fixture provider checks a particular sequence of calls
and is intended only for these tests.

```c
typedef struct { int64_t first; int64_t second; } rn6_pair;
int64_t rn6_host_pair(rn6_pair value);
int32_t rn6_combine(rn6_pair a0, int64_t *out);
int32_t rn6_determinant(rn6_pair a0, rn6_pair a1, int64_t *out);
int32_t rn6_affine(rn6_pair a0, int64_t a1, int64_t *out);
int32_t rn6_residual(int64_t a0, rn6_pair a1, int64_t *out);
```

The record has size 16, alignment 8, and offsets 0 and 8. Use default
packing. The host C toolchain implements the platform ABI for the
by-value inputs. For determinant, SysV x64 passes the records in RDI/RSI
and RDX/RCX with out in R8. AAPCS64 and Darwin arm64 use x0–x3 with out
in x4. Windows x64 passes indirect copies in RCX and RDX with out in R8.

With one record and one scalar, the public argument registers are as follows.
The two fields always appear in declaration order.

| Target | affine (pair, x) | residual (x, pair) | out |
| --- | --- | --- | --- |
| Linux x64 SysV | RDI/RSI, RDX | RDI, RSI/RDX | RCX |
| Linux and macOS arm64 | x0/x1, x2 | x0, x1/x2 | x3 |
| Windows x64 | indirect copy in RCX, RDX | RCX, indirect copy in RDX | R8 |

The shim translates each record to two private i64 lanes in field order
and reassembles the by-value argument for the host import. No application
code should call the private symbols. The compiler's private R6C2 metadata
adds a single import-presence byte and encodes CPair as a single parameter
with wire tag 6. The determinant entry begins with bytes `02 02 06 06`
(arity, i64 result, two records). The mixed forms begin with `02 02 06 02`
and `02 02 02 06`. Earlier pair-only CLIs reject both mixed signatures.
Use matching compiler and CLI builds and regenerate the header together
with the library.
Scalar-only modules retain the R6C1 encoding.

Inputs are copied. Only the caller owns the output slot, which must stay
writable and aligned through return. A null output fails before invoking
the host (status 2). The output may alias an input field in the caller
because the arguments have already been copied. Each multiplication,
addition and subtraction is checked. On overflow (status 3) the slot is unchanged,
even when the mathematical products would cancel. Any effects of an already
completed host call remain. The host must return normally with a valid
`int64_t`, preserve the platform ABI, and avoid reentry, exceptions across
the boundary or nonlocal jumps. Do not retain references to argument
storage. The provider is trusted native code with the process's authority.
No dynamic function addresses, callbacks, record results, alternate layouts
or host error channels are available. The native host verification above
runs both C and C++ consumers for this profile in addition to scalar tests.

### Dynamic loading boundary

The [typed loader](stage6-pair.md) is independent of this ABI. Generic
library handles allow symbol presence checks and close. They cannot be
converted into callable handles. The build-time trusted pair provider uses
`runelle_pair_call_v2(int64_t, int64_t, int64_t *)` with two scalar inputs.
Its [origin checks](stage6-pair-origin.md) and signature tag guard against
binding mistakes. Trust the library and its dependencies before loading
because native constructors can run before validation. Closing consumes
the typed handle. An already returned result remains caller-owned until
freed. CPair exports are unavailable as dynamic imports.

## Optional C records over scalar exports

Use the build-time record adapter to offer a C function taking one named
record by value and returning another in caller storage. Only scalar calls
cross into generated Runelle code. The C compiler handles record layout
and calling convention on each target. Use matching host ABI and default
packing for both library and caller. Do not serialize record memory.

Here is a complete Linux x64 example in a fresh trusted directory, with
`repo` set to the absolute checkout and the matching native tools on PATH.

```sh
kit="$repo/tools/stage6"
runelle2 build "$kit/cdylib-case.runelle" --emit-cdylib sample.so --stage-link
node "$kit/cdylib-records.cjs" "$kit/cdylib-records.json" sample.h records
cc -std=c11 -O2 -fPIC -shared -Wl,-z,defs,-z,noexecstack,-z,text,-z,relro,-z,now \
  sample.so.c sample.so.o records/rn6_records.c -o sample.so
cc -std=c11 -I. -Irecords "$kit/cdylib-call.c" ./sample.so -pthread -ldl -o call
./call
```

Add the generated C source to the corresponding native link above for other
targets. With MSVC, compile it separately using `cl /std:c11 /O2 /MD /c
records/rn6_records.c` and add `rn6_records.obj` to the DLL link. Supply
`rn6_records.h` to the consumer. Node is used during generation only.
The adapter requires a new directory. Discard incomplete outputs after any
failure and always use the original header, shim and object from one build.

The schema is a JSON array of 1–32 entries. Each entry names a call, lists
input fields in scalar argument order and maps each output field to one
existing scalar export. For example,

```json
[["reading", [["value","i64"],["enabled","bool"]],
             [["accepted","bool","accepted"],["score","i64","measure"]]]]
```

This generates `rnt6_reading_call(rnt6_reading_input in, rnt6_reading_output *out)`.
Field names start with `v_` in C. Use unique lowercase ASCII names beginning
with a letter, up to 40 letters, digits or underscores, without doubled or
trailing underscores. Both lists require 1–8 fields. Each export must take
the entire input tuple and return its declared scalar. The tool checks exact
prototypes against the native CLI header. Keep inputs within 64 KiB of JSON
and 1 MiB of header. The header cannot establish binary provenance or
distinguish two arguments of the same type. Use trusted local artifacts.

The five scalar types above are supported. Adapter `bool` uses `int32_t` with
only 0 and 1 valid. The original scalar exports remain visible. Direct Bool
and record exports through the compiler remain unsupported. Pointers, nested
records, ownership transfer and user-provided C expressions are excluded.

A null output or invalid input flag returns 2 before any projection. Output
projections run once in schema order. The first scalar error is returned
immediately. An invalid Bool result returns 2. The caller receives all fields
only on success. This is a sequence of pure calls and does not provide a
shared computation or a concurrency guarantee for shared output storage.

Run `node --test tools/stage6/cdylib-records.test.cjs` for schema and signature
rejections. The native ABI matrix commands above also build the example,
check dynamically visible record calls and exercise success, invalid flags,
mixed floating-point arguments and late overflow in threaded C callers.
