# Runelle Stage-4 Sandbox, System Telemetry, URL Policy & UTF-8

Additive pure-C11 runtime companion plus three self-contained Runelle Stage-4 standard library modules supporting process-tree sandboxing, cross-OS system telemetry & directory traversal, strict WHATWG-style URL parsing / SSRF firewalling, and RFC 3629 UTF-8 validation / line wrapping.

## Deliverables

| File | Role |
| --- | --- |
| `bootstrap/linux/x64/stage4/runtime-stage4-sandbox.c` | Portable C11 runtime exporting 10 `r4_sb_*` / `r4_sys_*` primitives (`NEEDED: [libc.so.6]` only on Linux, zero extra link libs on macOS/Windows) |
| `stdlib/stage4/sandbox.runelle` | `module sandbox` wrapping all 10 primitives + limits and NUL-delimited argv/env builders (24 exports) |
| `stdlib/stage4/url_policy.runelle` | Pure-Runelle `module url_policy` — strict URL parser, dot-segment/`%2e%2e` normalizer, SSRF/obfuscated-IP/IPv6 firewall, origin allowlist, constant-time bearer check (15 exports, 0 `effect-check` violations) |
| `stdlib/stage4/utf8.runelle` | Pure-Runelle `module utf8` — strict RFC 3629 UTF-8 validator, decoder/encoder, ASCII case fold, boundary-safe byte truncation, scalar-column word wrapper (9 exports, 0 `effect-check` violations) |
| `tools/ci/stage4-sandbox-cross-verify.js` | Cross-OS verification runner (`--target`, `--compile-only`, `--emit-bundle`, `--verify-bundle`) across `linux-x64`, `win64-coff`, `arm64-macho`, and `arm64-elf` |
| `tests/stage5-sandbox-url-sys.test.js` | Cross-OS safe `node:test` suite including independent grandchild-PID reaping verification, Spell syntax check, `effect-check`, and 4-target bundle round-trip |

## Runtime Interop & Arity Note

`runtime-stage4-sandbox.c` interacts with `runtime-stage4.c` / `runtime-stage4-portable.c` strictly through the public helpers `r4_len`, `r4_get8`, `r4_set8`, `r4_alloc`, and `r4_realloc`.

Because all four Stage-4 compilers (`runellec4`, `runellec4-dwarf`, `runellec4-win64`, `runellec4-arm64`) cap function and `extern fn` arity at 8 parameters, `r4_sb_run` takes 7 parameters by packing `(timeout_ms, max_mem_mb, max_out_bytes)` as three little-endian `int32_t` fields inside the 12-byte handle `limits_h` (built with `sb_limits_new` / freed with `sb_limits_free`).

## Platform Sandboxing Backends (`r4_sb_run`)

| Platform | Isolation & Enforcement |
| --- | --- |
| Linux (x64 / ARM64) | `fork()` + `setsid()` + `/dev/null` stdin + `RLIMIT_CORE=0` + `RLIMIT_AS` (when `max_mem_mb > 0`) + `PR_SET_NO_NEW_PRIVS` + clean `execve()` (only caller-supplied `env_nul_h`, `FD_CLOEXEC` error pipe) + non-blocking `poll()` combined stdout/stderr cap + `kill(-pid, SIGKILL)` reaping the entire process group on timeout (`-2`) or cap exceed (`-3`) |
| macOS (ARM64) | `fork()` + `setsid()` + `/dev/null` stdin + `RLIMIT_CORE=0` + `RLIMIT_DATA` (when `max_mem_mb > 0`) + clean `execve()` + non-blocking `poll()` cap + `kill(-pid, SIGKILL)` |
| Windows x64 (MSVC) | `CreateJobObjectA` + `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + `JOB_OBJECT_LIMIT_JOB_MEMORY` + `CreateProcessA` (`CREATE_SUSPENDED \| CREATE_NO_WINDOW`, clean sorted double-NUL env block, `NUL` stdin) -> `AssignProcessToJobObject` -> `ResumeThread` -> `PeekNamedPipe` combined output cap -> `TerminateJobObject` on timeout (`-2`) or cap exceed (`-3`) |

Deterministic trap codes:
- **Exit `2`**: invalid/null/freed handle, `r4_len(limits_h) != 12`, aliased output handles (`out_h == err_h` or aliasing inputs), or negative `timeout_ms` / `max_mem_mb` / `max_out_bytes`.
- **Exit `3`**: fatal internal OOM.

## Exported Runtime Externs (10)

- `r4_sb_run(cmd_h, argv_nul_h, env_nul_h, cwd_h, limits_h, out_h, err_h) -> Int`
- `r4_sys_cpu_count() -> Int`
- `r4_sys_mem_total_mb() -> Int`
- `r4_sys_mem_avail_mb() -> Int`
- `r4_sys_pid() -> Int`
- `r4_sys_os_id() -> Int` (`1=linux`, `2=macos`, `3=windows`)
- `r4_sys_arch_id() -> Int` (`1=x64`, `2=arm64`)
- `r4_sys_list_dir(dir_h) -> Int` (sorted `\n`-separated names excluding `.` and `..`, `-1` on error)
- `r4_sys_stat_size(path_h) -> Int` (clamped to `INT32_MAX`, `-1` on error)
- `r4_sys_is_dir(path_h) -> Int` (`1` dir, `0` non-dir, `-1` error)

Suggested `effect-check.js` mappings (for central consolidation):
- `r4_sb_run`: `{ caps: ['proc', 'fs', 'clock', 'heap'], faults: ['io', 'bounds'] }`
- `r4_sys_list_dir`: `{ caps: ['fs', 'heap'], faults: ['io', 'bounds'] }`
- `r4_sys_stat_size`, `r4_sys_is_dir`: `{ caps: ['fs'], faults: ['io', 'bounds'] }`
- `r4_sys_cpu_count`, `r4_sys_mem_total_mb`, `r4_sys_mem_avail_mb`, `r4_sys_pid`, `r4_sys_os_id`, `r4_sys_arch_id`: `{ caps: ['env'], faults: [] }`

## Verification Commands

```sh
gcc   -std=c11 -O2 -Wall -Wextra -Werror -Wpedantic -c bootstrap/linux/x64/stage4/runtime-stage4-sandbox.c -o /tmp/rt_sb_gcc.o
clang -std=c11 -O2 -Wall -Wextra -Werror -Wpedantic -c bootstrap/linux/x64/stage4/runtime-stage4-sandbox.c -o /tmp/rt_sb_clang.o
node tools/verify/effect-check.js stdlib/stage4/url_policy.runelle stdlib/stage4/utf8.runelle
node tools/ci/stage4-sandbox-cross-verify.js --target linux-x64
node tools/ci/stage4-sandbox-cross-verify.js --emit-bundle /tmp/s4sb-bundle
node tools/ci/stage4-sandbox-cross-verify.js --verify-bundle /tmp/s4sb-bundle --target <linux-x64|win64-coff|arm64-macho|arm64-elf>
node --test --test-concurrency=1 tests/stage5-sandbox-url-sys.test.js
sha256sum --quiet -c tools/macos/SHA256SUMS
```
