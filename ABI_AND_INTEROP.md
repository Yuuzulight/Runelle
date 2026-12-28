# Runelle Native ABI, Ownership, and C Interoperability

Normative specification for native calling conventions, scalar representation,
nominal aggregate layout, ownership/borrowing boundaries, error return
protocols, and C interop safety across **x86-64 System V POSIX** and
**Darwin `arm64` (Apple AAPCS64)**.

## Verification Scope Boundary

- **Darwin `arm64` (Apple Silicon):** Static ABI layout fixtures, Typed IR
  validation/optimization/evaluation, and pure Node differential tests are
  verified locally.
- **x86-64 System V POSIX:** Specification and pure arithmetic static layout
  fixtures only. **Runtime execution on x86-64 System V POSIX is NOT verified
  on Darwin `arm64`.**
- **Windows x64 MSVC:** Referenced for cross-platform ABI comparison only
  (see `compiler/scalar.md` and `compiler/x64.js`). **Runtime execution on
  Windows x64 MSVC is NOT verified on Darwin `arm64`.**

## 1. Calling Conventions and Register Usage

Both **x86-64 System V POSIX** and **Darwin `arm64`** are LP64 platforms
(`sizeof(void*) == sizeof(size_t) == sizeof(long) == 8`,
`sizeof(int32_t) == 4`).

| ABI Property | x86-64 System V POSIX (LP64) | Darwin `arm64` (Apple AAPCS64, LP64) |
| --- | --- | --- |
| Integer/pointer arg registers | `rdi`, `rsi`, `rdx`, `rcx`, `r8`, `r9` (6) | `x0`–`x7` (8; 32-bit `w0`–`w7`) |
| Integer/pointer return registers | `rax`, `rdx` (up to 16 B) | `x0`, `x1` (up to 16 B) |
| Indirect large-aggregate return (`sret`) | Hidden pointer in `rdi` (`> 16` B) | Dedicated register `x8` (`> 16` B) |
| Callee-saved GPRs | `rbx`, `rbp`, `r12`–`r15` | `x19`–`x28`, `x29` (`fp`), `x30` (`lr`) |
| Platform-reserved registers | None (TLS via `%fs`) | `x18` (strictly reserved by Darwin; MUST NEVER be used or clobbered) |
| Stack alignment | 16-byte aligned before `call` (`rsp % 16 == 8` on callee entry) | 16-byte aligned at every public call and whenever `sp` accesses memory |
| Red zone | 128 B below `rsp` (Runelle codegen MUST NOT rely on red zone across calls/traps) | 128 B below `sp` (Runelle codegen MUST NOT rely on red zone across calls/traps) |
| Stack-spilled non-variadic scalars | 8-byte slots | Packed to natural alignment (Darwin divergence from generic AAPCS64; variadic args remain 8-byte aligned) |
| Fuel counter across C ABI boundary | Explicit `uint32_t *fuel` argument | Explicit `uint32_t *fuel` argument |

Private internal scalar frames (such as `compiler/x64.js` using `r11d` for
fuel and `r12` for entry `rsp`) MUST NOT be exposed directly as C entry points.
Only ABI-compliant entry wrappers may cross the C boundary.

## 2. Scalar Representation and Checked 32-Bit Trapping

| Runelle Type | C Type | Size | Align | Representation & Domain |
| --- | --- | --- | --- | --- |
| `Int` | `int32_t` | 4 | 4 | Two's-complement signed 32-bit integer `[-2147483648, 2147483647]` |
| `Bool` | `uint8_t` / `_Bool` | 1 | 1 | Canonical `0` (`false`) or `1` (`true`); any byte `> 1` at C boundary faults `Protocol` |
| `Byte` | `uint8_t` | 1 | 1 | Unsigned 8-bit integer `[0, 255]` |
| `Int64` | `int64_t` | 8 | 8 | Signed 64-bit integer (FFI return/envelope word) |
| `Ptr` | `const void *` / `void *` | 8 | 8 | Non-null pointer when length > 0 |
| `BytesView` | `struct { const uint8_t *ptr; size_t len; }` | 16 | 8 | Immutable borrowed byte slice (`len <= 256` for pure byte input) |

### Checked Signed 32-Bit Arithmetic Rules

All scalar arithmetic traps deterministically without undefined behavior:

- **Addition, subtraction, multiplication:**
  - x86-64 System V: check signed overflow flag `OF` (`jo` to `Overflow` trap)
    after `addl`, `subl`, `imull`.
  - Darwin `arm64`: check overflow flag `V` (`b.vs` to `Overflow`) after
    `adds w, w, w` / `subs w, w, w`; for multiplication compute 64-bit signed
    product `smull x, w_a, w_b` and verify `cmp x, w, sxtw; b.ne Overflow`.
- **Division (`div`):**
  - Truncates toward zero.
  - Both targets MUST guard `divisor == 0` (`Division`) and
    `dividend == -2147483648 && divisor == -1` (`Overflow`) **before** executing
    the division instruction:
    - On x86-64, unguarded `idivl` triggers hardware `#DE` (`SIGFPE`).
    - On Darwin `arm64`, `sdiv` silently produces `0` for `x / 0` and
      `-2147483648` for `INT_MIN / -1` without trapping, so explicit pre-guards
      are mandatory.

## 3. Nominal Aggregate Field Layout and Alignment

Runelle `struct` and `enum` layouts are **nominal** and deterministic in
declaration order (matching C `#[repr(C)]` rules; no field reordering):

1. **Struct layout (`fields.length >= 1`):**
   - Start with `cursor = 0`, `structAlign = 1`.
   - For each field `i` with `(size_i, align_i)`:
     - `offset_i = alignUp(cursor, align_i)`
     - `cursor = offset_i + size_i`
     - `structAlign = max(structAlign, align_i)`
   - Total size: `size = alignUp(cursor, structAlign)` (including tail padding).
2. **Tagged enum layout (`variants.length >= 1`):**
   - Nominal discriminant `tag` is `uint32_t` at offset `0` (size 4, align 4).
   - Payload union has `payloadAlign = max(1, max_v align_v)` and
     `payloadSize = max(0, max_v size_v)`.
   - If `payloadSize > 0`, `payloadOffset = alignUp(4, payloadAlign)`; total
     alignment is `max(4, payloadAlign)` and total size is
     `alignUp(payloadOffset + payloadSize, totalAlign)`.
   - If all variants are unit variants (`payloadSize == 0`), size is `4` and
     align is `4`.
3. **Pass-by-value classification:**
   - Structs `<= 16` bytes: passed and returned in up to two 64-bit integer
     registers (`rdi`–`r9` / `rax`,`rdx` on System V x86-64; `x0`–`x7` /
     `x0`,`x1` on Darwin `arm64`).
   - Structs `> 16` bytes: returned indirectly via caller-allocated buffer
     (`rdi` hidden pointer on System V x86-64; `x8` on Darwin `arm64`) and
     passed in memory (stack copy on System V x86-64; pointer to caller-allocated
     copy in `x0`–`x7` on Darwin `arm64`).

## 4. Ownership, Borrowing Boundary, Error Return, and C Interop Safety

1. **Linear Ownership (`Owned<T>`):**
   - Owned values (such as `Owned<PrivateText>` in `runelle/check.js` and
     `Output<'a>` in `compiler/core.rs`) are move-only.
   - Use after `move` or `drop` is rejected statically (`OWN02`).
   - Dropping an execution frame MUST zeroize its backing arena before releasing
     ownership to the caller (`Frame::drop` in `compiler/core.rs`).
2. **Scoped Immutable Borrowing (`&T`):**
   - Borrowed slices (e.g. `compare(&snapshot, &read, max=...)` or `BytesView`)
     are valid only for the synchronous duration of the callee invocation.
   - Foreign C code MUST NOT retain borrowed pointers past return, MUST NOT
     mutate borrowed buffers, and MUST NOT pass pointers aliasing any mutable
     output slice.
3. **Detached Aggregate Boundary (`runelle/result.js`):**
   - Pure aggregate results returned across a host boundary are detached copies
     enforcing depth `<= 8`, node visits `<= 512`, and compact serialized size
     `<= 4096` bytes; internal runtime objects never escape.
4. **Error Return Protocols:**
   - **Scalar C entry (`int64_t execute(void)`):** matches `compiler/pure.js`
     and `compiler/x64.js`:
     - Success: sign-extended `int32_t` in `[-2147483648, 2147483647]` (with
       `Bool` encoded as `0` or `1`).
     - Fault sentinels: `2147483648` (`Overflow`), `2147483649` (`Division`),
       `2147483650` (`Limit`).
   - **Structured C result (`struct RunelleStatusResult { int32_t status; int32_t value; }`):**
     `status == 0` indicates success; positive status codes report deterministic
     faults (`1 = Overflow`, `2 = Division`, `3 = Limit`, `4 = Bounds`,
     `5 = Capacity`, `6 = Storage`, `7 = Protocol`, `8 = Denied`, `9 = Missing`,
     `10 = Engine`, `11 = Unavailable`, `12 = Deadline`, `13 = Cancelled`).
   - No C++ exceptions, `longjmp`, or stack unwinding may cross the C ABI
     boundary.
5. **C Interop Safety Requirements:**
   - Reject shared/concurrently mutated buffers (equivalent to `SharedArrayBuffer`
     rejection with `InputType`).
   - Validate non-null pointers and byte bounds (`len <= 256` for pure byte
     input; `len <= live` for job arenas) before reading host memory.
   - Host callbacks MUST NOT reenter an active Runelle execution frame and MUST
     honor cancellation and deadlines deterministically.
