# Runelle Stage-4 Static Capability/Effect Verifier, Property-Based Testing & Bounded Model Checker

All deliverables in this verification suite are **strictly pure-add** Stage-4 files: existing `bootstrap/linux/x64/stage4/runellec4.runelle`, `runtime-stage4.c`, all pre-existing `stdlib/*.runelle` and `stdlib/stage4/*.runelle` modules, `tools/macos/SHA256SUMS` (`73/73`), and `compiler/cuda-add/` remain completely untouched.

Both Standard syntax (`program`, `module`, `fn`, `extern fn`, `struct`, `enum`, `const`, `let`, `export`, `import`) and Spell syntax (`system`, `domain`, `art`, `extern art`, `form`, `aspect`, `rune`, `bind`, `set`, `grant`, `access`, `geis`, `invoke`) are first-class across every tool and library.

---

## 1. Static Typed Capability & Effect Verifier (`tools/verify/effect-check.js`)

A zero-dependency static verifier that builds the exact multi-file call graph across Stage-4 `.runelle` programs and imported `stdlib/stage4/*.runelle` libraries, maps every runtime FFI symbol (`r4_*`, `runelle_*`) and builtin to its exact capability and fault class, computes transitive effect closure, and **fails closed** whenever a declared boundary is violated.

### Annotation Pragmas (100% Compatible with `rc4_3` and `rc4opt_3`)

Annotations use structured `//@...` line-comment pragmas placed directly above `fn`/`art`, `export fn`/`grant art`, `extern fn`/`extern art`, or `module`/`domain` headers. Because `runellec4.runelle` and `runellec4-opt.runelle` treat `//` as standard comments, annotated programs compile unchanged to native binaries.

| Standard Annotation | Spell Alias | Semantics |
| --- | --- | --- |
| `//@pure` | `//@still` | Zero capabilities allowed (`[]`). Fails closed if any transitive call invokes any capability FFI. |
| `//@needs c1, c2` | `//@invokes c1, c2` | Declares the exact set of permitted capabilities (or `none` for zero capabilities). Fails closed on any undeclared transitive capability. |
| `//@fails f1, f2` | `//@faults f1, f2` | Declares the exact set of permitted deterministic fault classes (or `none`). Fails closed on any undeclared transitive fault. |

### Capability Catalog & Runtime FFI Mapping

| Capability | Mapped Runtime FFI Symbols / Families |
| --- | --- |
| `fs` | `r4_file_read`, `r4_file_write`, `r4_file_exists`, `r4_file_*`, `r4_mkdir`, `r4_rmdir`, `r4_unlink`, `r4_fs_*`, `r4_dir_*` |
| `net` | `r4_tcp_listen`, `r4_tcp_local_port`, `r4_tcp_accept`, `r4_tcp_connect_loopback`, `r4_tcp_send`, `r4_tcp_recv`, `r4_tcp_close`, `r4_tcp_*`, `r4_net_*`, `r4_tls_*`, `r4_udp_*`, `r4_http_*`, `r4_dns_*` |
| `clock` | `r4_clock_ms`, `r4_sleep_ms`, `r4_clock_*`, `r4_sleep_*`, `r4_time_*` |
| `env` | `r4_env`, `r4_argc`, `r4_argv`, `r4_env_*` |
| `io` | `r4_print_h`, `r4_eprint_h`, `r4_read`, `r4_write`, `runelle_read`, `runelle_write`, builtins `read()` / `write()`, `r4_io_*` |
| `media` | `r4_wav_write_pcm16`, `r4_wav_*`, `r4_fb_create`, `r4_fb_set_pixel`, `r4_fb_get_pixel`, `r4_fb_fill_rect`, `r4_fb_write_ppm`, `r4_fb_*`, `r4_sdl_available`, `r4_sdl_*` |
| `proc` | `r4_proc_*`, `r4_exec_*`, `r4_spawn_*`, `runelle_abort`, builtin `abort()` |
| `heap` | `r4_alloc`, `r4_realloc`, `r4_free`, `r4_str_lit`, `r4_len`, `r4_get8`, `r4_set8`, `r4_get32`, `r4_set32`, `r4_copy`, `r4_get`, `r4_put`, `runelle_get`, `runelle_put`, builtins `get()` / `put()` |

Unrecognized unannotated `extern fn` / `extern art` symbols are classified as `unknown` so that `//@pure` and `//@needs ...` callers fail closed unless the extern itself is annotated with `//@needs ...` / `//@invokes ...`.

### Fault Catalog

- `overflow`: checked signed `Int32` `+`, `-`, `*`, unary `-` on non-literals, or `add`/`sub`/`mul` builtins (exit `3`).
- `div0`: checked `/` or `%`, or `div`/`rem`/`mod` builtins (exit `3`).
- `bounds`: generation-checked handle/index operations (`r4_get8`, `r4_set8`, `r4_get32`, `r4_set32`, `r4_copy`, `r4_alloc`, `r4_realloc`, `r4_free`, `r4_argv`, `r4_fb_*`, non-exhaustive `match` without `_`) (exit `2`).
- `geis`: explicit `geis` contract assertions (exit `2`).
- `io`: stream, filesystem, network, media-write, or process FFI.
- `abort`: explicit `abort()` / `runelle_abort()`.

### CLI Usage & Exit Codes

```sh
# Audit a multi-file Stage-4 program with explicit --lib dependencies
node tools/verify/effect-check.js \
  --lib stdlib/stage4/mem.runelle \
  --lib stdlib/stage4/str.runelle \
  --lib stdlib/stage4/io.runelle \
  --lib stdlib/stage4/net.runelle \
  my_app.runelle

# Emit deterministic JSON capability/fault audit for CI and coding agents
node tools/verify/effect-check.js --json stdlib/stage4/*.runelle

# Auto-resolve imported stdlib modules (`import io` / `access net`)
node tools/verify/effect-check.js --json my_spell_app.runelle
```

- Exit `0`: all capability and fault annotations satisfied with zero parse/annotation errors.
- Exit `1`: one or more capability or fault violations (diagnostics include exact `file`, `line`, `col`, `function`, `missingCapability` / `missingFault`, `declared`, `inferred`, and shortest transitive `callChain`).
- Exit `2`: CLI usage error, missing file, unknown capability/fault name, or contradictory annotation (such as `//@pure` combined with `//@needs fs`).

### Example (Standard & Spell Syntax)

```runelle
// Standard syntax
module billing

//@pure
//@fails overflow
export fn add_cents(a: Int, b: Int) -> Int {
  return a + b
}

//@needs fs, io
export fn audit_file(path_h: Int) -> Int {
  let ok = io_file_exists(path_h)
  if ok != 0 { io_println("present") }
  return ok
}
```

```runelle
// Spell syntax
domain wards
access io

//@still
//@faults overflow, geis
grant art clamp_positive(x: Int) -> Int {
  geis x >= 0
  return x + 1
}

//@invokes io, clock
grant art stamp(msg: Int) -> Int {
  bind t = invoke io_clock_ms()
  invoke io_println(msg)
  return t
}
```

---

## 2. Pure-Runelle Stage-4 Property-Based Testing (`stdlib/stage4/prop_test.runelle`)

100% pure Stage-4 Runelle built solely on `stdlib/stage4/{mem,vec,str,io}.runelle` and compiled natively by `rc4_3` and `rc4opt_3` into standalone binaries (`NEEDED: [libc.so.6]` only, `GNU_STACK RW`).

### Seeded Overflow-Free PRNG
Combines xorshift32 with an overflow-free SplitMix32 avalanche mixer (all 32-bit unsigned additions and multiplications use limb-split bitwise arithmetic so Stage-4 checked signed `Int32` traps never fire):
- `rng_new(seed: Int) -> Int`
- `rng_seed(rng: Int) -> Int`, `rng_calls(rng: Int) -> Int`, `rng_free(rng: Int) -> Int`
- `rng_next_u32(rng: Int) -> Int` (full 32-bit uniform pattern)
- `rng_next_u31(rng: Int) -> Int` (non-negative `[0, 2147483647]`)
- `rng_range(rng: Int, lo: Int, hi: Int) -> Int` (`geis lo <= hi`; handles arbitrary negative and full-width ranges up to `[PT_INT_MIN, PT_INT_MAX]` with zero signed overflow via order-preserving `^ 0x80000000` mapping and unsigned rejection sampling)

### Generators
- `gen_i32_range(rng: Int, lo: Int, hi: Int) -> Int`
- `gen_edge_i32(rng: Int, case_idx: Int, lo: Int, hi: Int) -> Int` — automatically injects `0`, `1`, `-1`, `lo`, `hi`, `PT_INT_MIN` (`-2147483648`), `PT_INT_MAX` (`2147483647`), `2`, and `-2` (whenever inside `[lo, hi]`) on early cases before uniform random sampling.
- `gen_edge_i32_any(rng: Int, case_idx: Int) -> Int`
- `gen_ascii_str(rng: Int, min_len: Int, max_len: Int) -> Int` — printable ASCII `[32..126]` byte string handle.
- `gen_vec_i32(rng: Int, min_len: Int, max_len: Int, lo: Int, hi: Int) -> Int` — checked `Int32` `Vec` handle.

### Automatic Delta / Binary Counterexample Shrinking & Reporting
- `shrink_i32_toward_zero(x: Int) -> Int` — returns a deduplicated `Vec` of strictly-smaller-magnitude candidates moving from `x` toward `0` (`0`, binary midpoint `x / 2`, halving deltas `x - x/2, x - x/4, ..., x - sgn(x)`, and finer halvings), 100% overflow-free even for `x == PT_INT_MIN`.
- `shrink_pair_toward_zero(a: Int, b: Int) -> Int` — returns an interleaved `Vec` `[a0, b0, a1, b1, ...]` shrinking `(a, b)` simultaneously (preserving coupled invariants like `a == b`), `a` alone, and `b` alone.
- Stateful shrinker loops:
  - Single-value: `shrink_i32_start`, `shrink_i32_has_next`, `shrink_i32_next`, `shrink_i32_accept`, `shrink_i32_best`, `shrink_i32_steps`, `shrink_i32_free`.
  - Pair: `shrink_pair_start`, `shrink_pair_has_next`, `shrink_pair_cand_a`, `shrink_pair_cand_b`, `shrink_pair_advance`, `shrink_pair_accept`, `shrink_pair_best_a`, `shrink_pair_best_b`, `shrink_pair_steps`, `shrink_pair_free`.
- Deterministic reporting:
  - `prop_report_pass(name_h, cases, seed)` -> `PROP PASS <name> cases=<cases> seed=<seed>`
  - `prop_report_fail(name_h, seed, case_idx, orig_x, shrunk_x, shrink_steps)` -> `PROP FAIL <name> seed=<seed> case=<case_idx> original=<orig> shrunk=<shrunk> shrink_steps=<steps>`
  - `prop_report_fail_pair(name_h, seed, case_idx, orig_a, orig_b, shrunk_a, shrunk_b)`

### Building a Property Test Binary

```sh
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/stage4-build.sh build \
  --rc4 /path/to/rc4_3 \
  --runtime-obj /path/to/runtime-stage4.o \
  --lib stdlib/stage4/mem.runelle \
  --lib stdlib/stage4/vec.runelle \
  --lib stdlib/stage4/str.runelle \
  --lib stdlib/stage4/io.runelle \
  --lib stdlib/stage4/prop_test.runelle \
  my_props.runelle -o my_props
```

---

## 3. Pure-Runelle Stage-4 Bounded Finite-State Model Checker (`stdlib/stage4/model_check.runelle`)

100% pure Stage-4 Runelle built solely on `stdlib/stage4/{vec,hashmap,io}.runelle` and compiled natively by `rc4_3` and `rc4opt_3`. Explores finite-state transition systems in breadth-first order (BFS) with `HashMap`-backed cycle/dedup detection so that:
- When an invariant or `geis` contract fails, the first discovered violation is **guaranteed to have minimal action depth**, and `mc_print_trace` reconstructs the **exact shortest counterexample trace** from an initial state to the violating state.
- When the frontier empties without hitting `max_states` or `max_depth` limits and with `0` violations, `mc_stats` reports an **exhaustive proof** (`MC PASS exhaustive explored=<N> states=<N> ... violations=0`).

### API Surface
- **Lifecycle & Packing**:
  - `mc_new(max_states: Int, max_depth: Int) -> Int` (`max_states <= 0` or `max_depth < 0` disables that bound)
  - `mc_free(mc: Int) -> Int`
  - `mc_pack2(a, b)`, `mc_pack3(a, b, c)`, `mc_pack4(a, b, c, d)`, `mc_unpack_byte(state, slot)` (all `//@pure`)
- **BFS Exploration & Cycle Deduplication**:
  - `mc_push_init(mc: Int, state: Int) -> Int`
  - `mc_has_next(mc: Int) -> Int`, `mc_pop_state(mc: Int) -> Int`
  - `mc_visited_has(mc: Int, state: Int) -> Int`, `mc_mark_visited(mc: Int, state: Int, depth: Int) -> Int`, `mc_state_depth(mc: Int, state: Int) -> Int`
  - `mc_record_parent(mc: Int, state: Int, parent_state: Int, action: Int) -> Int`
  - `mc_enqueue_step(mc: Int, from_state: Int, action: Int, next_state: Int) -> Int` (checks dedup + depth/state bounds, marks visited, records parent/action, and queues `next_state`)
- **Action Labels, Counterexamples & Stats**:
  - `mc_register_action(mc: Int, action_id: Int, label_h: Int) -> Int`
  - `mc_record_violation(mc: Int, bad_state: Int, inv_id: Int) -> Int`
  - `mc_trace_len(mc: Int, bad_state: Int) -> Int`
  - `mc_print_trace(mc: Int, bad_state: Int) -> Int`
  - `mc_stats(mc: Int) -> Int`
  - Getters: `mc_explored`, `mc_visited_count`, `mc_transitions`, `mc_dedup_hits`, `mc_violations`, `mc_truncated`, `mc_max_depth_seen`.

### Building a Model Checker Binary

```sh
PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/stage4-build.sh build \
  --rc4 /path/to/rc4_3 \
  --runtime-obj /path/to/runtime-stage4.o \
  --lib stdlib/stage4/vec.runelle \
  --lib stdlib/stage4/hashmap.runelle \
  --lib stdlib/stage4/io.runelle \
  --lib stdlib/stage4/model_check.runelle \
  my_protocol_mc.runelle -o my_protocol_mc
```

---

## 4. Verification Suite (`tests/stage4-effects-verify.test.js`)

Run the full end-to-end verification suite:

```sh
node --test tests/stage4-effects-verify.test.js
```

It verifies:
1. `tools/macos/SHA256SUMS` (`73/73` intact) and zero cross-worktree/home path references.
2. `tools/verify/effect-check.js` on valid Standard and Spell multi-file annotated programs, plus fail-closed rejection with exact file/line/call-chain diagnostics on transitive `//@pure`, `//@needs`/`//@invokes`, `//@fails`/`//@faults`, unknown extern, and invalid pragma violations.
3. Deterministic capability audit across all 13 `stdlib/stage4/*.runelle` modules (`0` violations, `0` unresolved calls).
4. Native `rc4_3` and `rc4opt_3` compilation and execution of annotated Standard and Spell programs, `stdlib/stage4/prop_test.runelle` (500+ passing cases with edge injection & overflow-free negative/wide ranges, plus automatic counterexample shrinking to exact minimal thresholds), and `stdlib/stage4/model_check.runelle` (exhaustive sound mutex/queue proof, buggy shortest counterexample trace reconstruction, and Spell-syntax token-bucket verification).
