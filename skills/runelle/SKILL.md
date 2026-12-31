---
name: runelle
description: Write, compile, format, check, debug, and verify deterministic Runelle programs across Mode B (fuel-bounded Bytes kernels) and Stage-4 (native systems applications) in both Standard and Spell dialects.
---

# Runelle Coding Agent Skill

Runelle is a deterministic, checked-arithmetic, native-compiling programming language with two first-class surface dialects — **Standard** (`program`/`module`/`fn`/`struct`/`enum`/`const`/`let`/`export`/`import`) and **Spell** (`system`/`domain`/`art`/`form`/`aspect`|`element`/`rune`/`bind`/`grant`/`access`/`geis`/`invoke`) — that stand in exact 1:1 semantic equivalence and compile to native machine code without silent integer wraparound or raw-pointer memory errors.

For the full standard library API catalog (all 9 Mode B modules + all 42 Stage-4 modules), cross-compilation recipes, and debugging playbooks, read `docs/AGENT_GUIDE.md`.

---

## 1. Quick-Start Decision Matrix

Choose the Runelle execution profile that matches your task before writing code:

| Profile | Primary Toolchain & Entrypoints | Best For | Memory & Arithmetic Guarantees | Limits & Targets |
| --- | --- | --- | --- | --- |
| **Mode B** *(Pure `Bytes` Kernels)* | `node tools/runelle-native.js run\|build`<br>`bootstrap/linux/x64/runellec-build.sh`<br>`bootstrap/linux/x64/runelle-standalone.sh` (`runellec3`) | Deterministic parsers, validators, codecs, state machines, and pure computational kernels over immutable `0..256` B snapshots (`input Bytes`). | Zero heap, zero implicit I/O, hardware `mprotect(PROT_READ)` 264 B snapshot frame, checked `Int32`, exact pre-order fuel (`MAX_FUEL = 10000`), bounded `repeat`. | Default: 36 fns, 1 `repeat`, 64 KiB `.text`.<br>`--extended`: 128 fns, 64 `repeat`s, 16 params, flat `struct`/`form` SROA, 256 KiB `.text`, all 9/9 `stdlib/*.runelle`.<br>Targets: `linux-x64`, `win64-coff`, `arm64-macho`, `arm64-elf`, `wasm`. |
| **Stage-4 / Stage-5** *(Native Systems Apps)* | `bootstrap/linux/x64/stage4/stage4-build.sh` (`rc4_3`)<br>`bootstrap/linux/x64/stage4/runellec4-opt.runelle` (`rc4opt_3`)<br>`bootstrap/linux/x64/stage4/runellec5-opt.runelle` (`rc5opt_3`)<br>`bootstrap/linux/x64/stage4/runellec5-unified.runelle`<br>`bootstrap/linux/x64/stage4/runelle-stage4.sh`<br>`bootstrap/linux/x64/stage4/runellec4-dwarf.runelle` (`rc4_dwarf`)<br>`bootstrap/linux/x64/stage4/runellec5-win64-opt.runelle`<br>`bootstrap/linux/x64/stage4/runellec5-arm64-opt.runelle`<br>`bootstrap/linux/x64/stage4/runelle-lsp.runelle`<br>`bootstrap/linux/x64/stage4/runelle-registry.runelle`<br>`bootstrap/linux/x64/stage4/runelle-bindgen.runelle`<br>`bootstrap/linux/x64/stage4/runelle-cdylib.runelle`<br>`bootstrap/linux/x64/stage4/runellec4-wasm.runelle` | Full CLI tools, file/network/TLS/UDP services, OS threads/channels, `sys64` (`i64`/`f32`/`mmap`/`fd`/1 GiB arena), durable `fsync`/`flock`/CSPRNG, BLAKE3, DST/HLC/Bloom, C-ABI cdylibs & zero-import `wasm32`, regex/crypto/compress/TOML/CSV/B+tree DB/args, 2D GUI/PNG/Canvas2D/Math3D/DSP/IPC, sandbox/URL-policy/UTF-8, local LLM inference (`apps/stage4/rllm.runelle`), C FFI bindgen, and Ed25519-signed `runelle.pkg` packages. | Generation-checked 128 MiB managed heap (131,071 live handles, 14-bit generation counter -> zero raw pointers, UAF/double-free/OOB trap exit `2`), checked `Int32` (overflow/div0 trap exit `3`), `geis` runtime traps (exit `2`). | Up to ~2 MiB source, 5 MiB `.text`, 4,096 fns, 128 locals/fn, 8 params, 42 `stdlib/stage4/*.runelle` modules.<br>Targets: Linux x64 ELF64, Windows x64 PE/COFF, macOS ARM64 Mach-O, Linux ARM64 ELF64, zero-import `wasm32`, C-ABI `.so`/`.dylib`/`.dll`. |
| **Accelerators** *(SIMD / GPU)* | `node tools/runelle-native.js simd-build`<br>`bootstrap/linux/x64/runellec-simd.runelle`<br>`bootstrap/linux/x64/stage4/runellec-ptx.runelle`<br>`bootstrap/linux/x64/stage4/runellec-spirv.runelle`<br>`bootstrap/linux/x64/stage4/runtime-stage4-cuda.c`<br>`compiler/cuda-kit/home-rtx5080-all.sh` | Checked 8-wide AVX2 vector/JSON scanning kernels (Linux x64), pure-Runelle PTX 8.0+ emitter (`runellec-ptx.runelle`), pure-Runelle Vulkan SPIR-V 1.0 compute compiler (`runellec-spirv.runelle`), dynamic CUDA Driver API (`dlopen`) offload with async streams/pinned RAM/graphs (`stdlib/stage4/gpu.runelle`), or checked GPU kernels (`compiler/cuda-kit/`, 7-kernel T4 silicon verified at `5ab4f8f`; 8-kernel + coalesced `add_i32_vec4` + pure-Runelle PTX/SPIR-V + `rllm --backend gpu` await fresh GPU run). | Same checked `Int32` overflow and fuel/bounds parity as scalar Runelle; mandatory `vzeroupper` in AVX2; strict non-fused `f32` in PTX/SPIR-V/CUDA. | 4 AVX2 kernels (`2,114` B zero-reloc ELF64 `.o`), 8 CUDA kernels, 14 PTX 8.0+ kernels, 7 library + `@gpu` SPIR-V 1.0 kernels (see `docs/AGENT_GUIDE.md`). |

**Rule of thumb:**
- Need bounded fuel, pure immutable `Bytes` input (`<= 256` B), zero allocations, or `--target wasm`? **Use Mode B.**
- Need `while` loops, local `let`/`bind` variables, infix operators, dynamic strings/vectors/maps/JSON DOM, file/TCP/media I/O, or `runelle.pkg` packages? **Use Stage-4.**

---

## 2. Standard <-> Spell Syntax Cheat Sheet

Both dialects compile identically within each profile. Never invent keywords outside this verified table:

| Role | Standard Dialect | Spell Dialect | Profile Notes |
| --- | --- | --- | --- |
| Entry header | `program` | `system` | Mode B adds `input Bytes`; Stage-4 defines `fn main() -> Int` / `art main() -> Int`. |
| Library header | `module <name>` | `domain <name>` | Standard and Spell modules link seamlessly together. |
| Function | `fn name(...) -> T` | `art name(...) -> T` | Pure/Mode B: single `return Expr`. Stage-4: statements + `return Expr`. |
| Native FFI decl | `extern fn name(...) -> Int` | `extern art name(...) -> Int` | Stage-4 only (maps to `runtime-stage4.c` / `runtime-stage4-portable.c` symbols). |
| Record / Struct | `struct Name ...` | `form Name ...` | **Mode B** uses parens: `form S(a: Int, b: Int)`.<br>**Stage-4** uses braces: `form S { a: Int, b: Int }`. |
| Sum / Enum type | `enum Name ...` | `aspect Name { ... }` *(Stage-4)*<br>`element Name(...)` *(Pure Core)* | **Stage-4** uses `enum`/`aspect` with `match`.<br>**Pure Core** uses `enum`/`element`. Mode B native does not support enums. |
| Constant | `const K: Int = 1` | `rune K: Int = 1` | **Mode B requires trailing `;`** (`rune K: Int = 1;`). **Stage-4** omits `;`. |
| Local binding | `let x = ...` / `let mut x = ...` | `bind x = ...` / `bind mut x = ...` | Stage-4 (immutable by default; use `mut` to reassign). Not used in Mode B. |
| Reassignment | `x = expr` / `s.f = expr` | `set x = expr` / `set s.f = expr` | Stage-4 (`x = expr` also accepted in Spell files; `set` is idiomatic Spell). |
| Library export | `export fn` / `export struct` / ... | `grant art` / `grant form` / ... *(Stage-4)*<br>`export art` *(Mode B / Pure Core)* | In Pure Core, `grant` is the Spell spelling of `impl` for trait bindings; in Stage-4, `grant` exports declarations. |
| Function import | `import mod.fn` | `access mod.fn` | Required in Mode B; accepted in Stage-4 (where `--lib` exports are also directly visible). |
| Call prefix | `f(x)` | `invoke f(x)` | Contextual pure/function call prefix (zero extra cost). |
| Constructor prefix | `S(x)` | `generate S(x)` | Optional in Pure Core / Mode B (`S(x)` works everywhere). |
| Runtime guard / Contract | `geis <bool_expr>` *(runtime)*<br>`requires <pred>` *(Pure Core verify)* | `geis <bool_expr>` | Stage-4 & Mode A: runtime guard trapping **exit `2`** on false.<br>`runellec3` Mode B: body guard trapping `Limit` preserving fuel.<br>Pure Core (`cli.js verify`): static contract clause before `{` (rejected with `ModuleProfile` by `tools/runelle-native.js`). |
| Linear drop | `drop` | `release` | Host Job profile (`runelle/check.js`). |

### Surface Grammar Differences: Mode B vs Stage-4

| Feature | Mode B (`tools/runelle-native.js` / `runellec3`) | Stage-4 (`rc4_3` / `rc4opt_3` / `rc4_dwarf`) |
| --- | --- | --- |
| Comments | **None** in `tools/runelle-native.js` (`//` -> `Syntax`). `//` allowed in self-hosted `runellec3` & `runelle-check`. | `// line` and `/* block */` comments supported everywhere. |
| Operators | **Prefix only:** `add`, `sub`, `mul`, `div`, `lt`, `eq`, `not`. | **Full infix + prefix:** `+ - * / % == != < <= > >= && || & \| ^ << >>`, unary `- ! ~`, plus `add`/`sub`/`mul`/`div`/`rem`/`mod`/`eq`/`lt`/`not`/`band`/`bor`/`bxor`/`shl`/`shr`. |
| Iteration | Bounded `repeat(count, seed, step_fn)` (`0 <= count <= 10000`), no recursion. | `while cond { ... }` with `break` and `continue`, plus recursion (call-depth cap `4096`). |
| Entry point | Top-level `return <scalar_expr>` after all declarations (strict order: header -> `import`/`access` -> `const`/`rune` -> `struct`/`form` -> `fn`/`art` -> `return`). | `fn main() -> Int { ... return 0 }` or `art main() -> Int { ... return 0 }`. |
| Byte / String I/O | `input()`, `length(input())`, `byte(input(), idx)` on `0..256` B read-only frame. | String literals `"..."` return managed handles (`r4_str_lit`); use `stdlib/stage4/{str,buf,io,net,media,json_dom}.runelle`. |

---

## 3. Pitfalls & Determinism Checklist

Check every item below whenever writing or debugging Runelle code:

1. **Exact Trap & Exit-Code Mapping (Do Not Mix Profiles!):**
   | Condition | Stage-4 (`rc4_3` / `rc4opt_3` / `rc4_dwarf`) | Mode B (`tools/runelle-native.js run`) | Mode B Native `observation.result` |
   | --- | ---: | ---: | --- |
   | Success | `0` *(or `main` return)* | `0` (`<val> (remaining=<N>)`) | Sign-extended `i32` / `0` or `1` |
   | Checked `Int32` overflow (`+`, `-`, `*`, unary `-`, `INT_MIN/-1`, `INT_MIN%-1`) | **`3`** | **`2`** (`Overflow`) | `0x80000000` (`2147483648`) |
   | Division or modulo by zero | **`3`** | **`3`** (`Division`) | `0x80000001` (`2147483649`) |
   | `geis` guard failure | **`2`** | *(use `runellec3` -> `Limit`)* | `0x80000002` (`2147483650`, fuel preserved) |
   | Fuel exhaustion / `fuel > 10000` / bad `repeat` count | *(n/a)* | **`4`** (`Limit`) | `0x80000002` (`2147483650`) |
   | Byte OOB (`byte(input(), idx)`) | *(n/a)* | **`5`** (`Bounds`) | `0x80000003` (`2147483651`) |
   | Heap OOB, invalid/null handle, UAF (even after slot reuse), double-free, non-exhaustive `match`, call depth `> 4096` | **`2`** | *(n/a)* | *(n/a)* |
   | Managed heap capacity exhaustion (`> 128 MiB` / `> 131,071` handles) | **`3`** | *(n/a)* | *(n/a)* |

2. **Checked `Int32` Overflow Traps Everywhere:**
   - Signed 32-bit range is strictly `[-2147483648, 2147483647]`. Even `-(-2147483648)`, `-2147483648 / -1`, and `-2147483648 % -1` trap deterministically (exit `3` in Stage-4).
   - Need intentional wrapping 32-bit unsigned arithmetic (e.g., cryptographic hashes or PRNGs)? Import `stdlib/stage4/hash.runelle` and call `u32_add(a, b)`, `u32_mul(a, b)`, and `u32_rotr(x, n)`.

3. **Generation-Checked Heap Handles (Zero Raw Pointers):**
   - Stage-4 `alloc`, `vec_new`, `buf_new`, `map_new`, `smap_new`, `str_*`, and `jobj_new` return opaque generation-tagged `Int` handles.
   - Never perform arithmetic on handles; never read or free a handle after `free` / `vec_free` / `str_free` / `buf_free` / `map_free` / `jval_free` (slot reuse bumps the 14-bit generation so stale handles still deterministically trap with exit `2`).

4. **`r4_get32` / `get32` Word Indexing vs `r4_get8` / `get8` Byte Indexing:**
   - `alloc(N)` allocates **`N` bytes** (zero-initialized).
   - `get8(h, byte_idx)` / `set8(h, byte_idx, v)` indexes **bytes** (`0 <= byte_idx < N`).
   - `get32(h, word_idx)` / `set32(h, word_idx, v)` indexes **little-endian 32-bit words** (`byte_off = word_idx * 4`, checking `word_idx >= 0 && (word_idx + 1) * 4 <= N`).
   - **Common mistake:** `let h = alloc(8); get32(h, 4)` traps exit `2`! An 8-byte buffer has **2** 32-bit words at indices `0` and `1` (not byte offset `4`).

5. **Mode B Strictness Pitfalls:**
   - Do **not** put `//` comments in files passed to `tools/runelle-native.js`.
   - Always terminate Mode B `const`/`rune` declarations with `;`.
   - Pass `--extended` to `tools/runelle-native.js` whenever using `struct`/`form`, multiple `repeat` sites, `stdlib/math.runelle`, or `stdlib/signed.runelle`.
   - Include transitive `--lib` dependencies in topological order (e.g., `stdlib/bounds.runelle` before `stdlib/ascii.runelle`; `stdlib/stage4/{vec,str,hashmap,buf}.runelle` before `stdlib/stage4/json_dom.runelle`).

6. **Always Guard Native Invocations Against Hangs:**
   - Wrap every native `rc*` / Stage-4 executable invocation with:
     ```sh
     timeout 20s /usr/bin/setpriv --no-new-privs /usr/bin/prlimit --cpu=10 ./my_binary
     ```

7. **Stage-4 `runelle.pkg` & `runelle.lock` Workflow:**
   - Scaffold, lock, verify SHA-256 integrity, build, run, and test via `bootstrap/linux/x64/stage4/runelle-stage4.sh`:
     ```sh
     PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
       --rc4 /path/to/rc4_3 --runtime-obj /path/to/runtime-stage4.o \
       init ./my_app my_app --spell
     PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
       --rc4 /path/to/rc4_3 --runtime-obj /path/to/runtime-stage4.o \
       lock ./my_app && \
     PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
       --rc4 /path/to/rc4_3 --runtime-obj /path/to/runtime-stage4.o \
       verify-lock ./my_app
     PATH=/usr/bin:/bin /bin/sh bootstrap/linux/x64/stage4/runelle-stage4.sh \
       --rc4 /path/to/rc4_3 --runtime-obj /path/to/runtime-stage4.o \
       test ./my_app
     ```

8. **Debugging (DWARF v4 + `gdb`) & Editor Intelligence (LSP 3.17):**
   - **Mode B DWARF v4:** `node tools/runelle-native.js build entry.runelle --opt v3 --debug -o app`
   - **Stage-4 DWARF v4:** compile `bootstrap/linux/x64/stage4/runellec4-dwarf.runelle` with `rc4_3` -> `rc4_dwarf`, then compile apps with `--lib ... --src app.runelle > app.o`, link with `cc -g runtime-stage4.o app.o -Wl,-z,noexecstack -o app`, and inspect with `gdb --batch -nx` / `addr2line` / `readelf --debug-dump=info,abbrev,line`.
   - **LSP 3.17 Server:** run `node tools/lsp/runelle-lsp.js` over stdio (supports diagnostics, hover, completion, document/workspace symbols, definition, references, safe rename, formatting, semantic tokens, code actions, and automatic indexing of all 9 `stdlib/*.runelle` modules). See `tools/lsp/README.md` and `editors/vscode/README.md`.

---

## 4. Verified Copy-Pasteable Starter Templates

Every `runelle` template below is live-compiled and executed by `tests/agent-ergonomics.test.js`.

### 4.1 Mode B Standard (`program input Bytes` + `stdlib/ascii.runelle`)

Run with:
```sh
node tools/runelle-native.js run count_digits.runelle \
  --lib stdlib/bounds.runelle --lib stdlib/ascii.runelle \
  --opt v3 --input-text "r4-2026!"
```

<!-- runelle-test: libs=stdlib/bounds.runelle,stdlib/ascii.runelle input="r4-2026!" result="5" exit=0 -->
```runelle modeb
program input Bytes
import ascii.isDigit
const ONE: Int = 1;
fn step(acc: Int, i: Int) -> Int {
  return if isDigit(byte(input(), i)) { add(acc, ONE) } else { acc }
}
return repeat(length(input()), 0, step)
```

### 4.2 Mode B Spell (`system input Bytes` + `form` SROA + `access` + `invoke`)

Run with `--extended` (required for flat value `form`/`struct` SROA):
```sh
node tools/runelle-native.js run spell_scan.runelle \
  --lib stdlib/bounds.runelle --lib stdlib/ascii.runelle \
  --extended --opt v3 --input-text "Ab9z3!"
```

<!-- runelle-test: libs=stdlib/bounds.runelle,stdlib/ascii.runelle extended=true input="Ab9z3!" result="23" exit=0 -->
```runelle modeb-spell
system input Bytes
access ascii.isDigit
access ascii.isAlpha
rune WEIGHT: Int = 10;
form Tally(digits: Int, letters: Int)
art step(t: Tally, i: Int) -> Tally {
  return if isDigit(byte(input(), i)) {
    Tally(add(t.digits, 1), t.letters)
  } else {
    if isAlpha(byte(input(), i)) {
      Tally(t.digits, add(t.letters, 1))
    } else {
      t
    }
  }
}
art score(t: Tally) -> Int {
  return add(mul(t.digits, WEIGHT), t.letters)
}
return invoke score(repeat(length(input()), Tally(0, 0), step))
```

### 4.3 Stage-4 Standard Systems App (`struct`, `enum`, `match`, `geis`, `Vec`, `json_dom`)

Build with `bootstrap/linux/x64/stage4/stage4-build.sh build` passing `--lib stdlib/stage4/{vec,str,hashmap,io,buf,json_dom}.runelle`:

<!-- runelle-test: libs=stdlib/stage4/vec.runelle,stdlib/stage4/str.runelle,stdlib/stage4/hashmap.runelle,stdlib/stage4/io.runelle,stdlib/stage4/buf.runelle,stdlib/stage4/json_dom.runelle exit=0 stdout="total=38 json={\"count\":3,\"sum\":38}" -->
```runelle stage4
program

struct Item { weight: Int, bonus: Int }
enum Rule { Flat(v: Int), Scaled(factor: Int, addend: Int) }

fn apply_rule(it: Item, rule: Rule) -> Int {
  return match rule {
    Rule::Flat(v) => it.weight + v,
    Rule::Scaled(factor, addend) => it.weight * factor + it.bonus + addend,
    _ => 0,
  }
}

fn main() -> Int {
  let scores = vec_new()
  let a = Item { weight: 5, bonus: 1 }
  let b = Item { weight: 4, bonus: 2 }
  vec_push(scores, apply_rule(a, Rule::Flat(3)))
  vec_push(scores, apply_rule(b, Rule::Scaled(3, 1)))
  vec_push(scores, apply_rule(a, Rule::Scaled(2, 4)))

  let mut total = 0
  let mut i = 0
  while i < vec_len(scores) {
    total = total + vec_get(scores, i)
    i = i + 1
  }
  geis total == 38

  let obj = jobj_new()
  jobj_set(obj, "sum", jval_int(total))
  jobj_set(obj, "count", jval_int(vec_len(scores)))
  let rendered = json_stringify(obj)

  let out = buf_new()
  buf_push_str(out, "total=")
  buf_push_i32(out, total)
  buf_push_str(out, " json=")
  buf_push_str(out, rendered)
  let line = buf_to_str(out)
  io_println(line)

  str_free(line)
  buf_free(out)
  str_free(rendered)
  jval_free(obj)
  vec_free(scores)
  return 0
}
```

### 4.4 Stage-4 Spell Systems App (`domain`/`system`, `form`, `aspect`, `grant`, `access`, `bind`, `set`, `geis`, `Vec`, `json_dom`)

<!-- runelle-test: libs=stdlib/stage4/vec.runelle,stdlib/stage4/str.runelle,stdlib/stage4/hashmap.runelle,stdlib/stage4/io.runelle,stdlib/stage4/buf.runelle,stdlib/stage4/json_dom.runelle exit=0 stdout="verdict=ok score=42 doc={\"ok\":true,\"score\":42}" -->
```runelle stage4-spell
domain scoring
grant rune BONUS: Int = 2
grant form Metric { base: Int, mult: Int }
grant aspect Tier { Basic, Boosted(extra: Int) }

grant art evaluate(m: Metric, t: Tier) -> Int {
  return match t {
    Tier::Basic => m.base * m.mult,
    Tier::Boosted(extra) => m.base * m.mult + extra + BONUS,
    _ => 0,
  }
}

system
access scoring.evaluate

art main() -> Int {
  bind readings = vec_new()
  bind m1 = Metric { base: 5, mult: 4 }
  bind m2 = Metric(6, 3)
  vec_push(readings, invoke evaluate(m1, Tier::Basic))
  vec_push(readings, invoke evaluate(m2, Tier::Boosted(2)))

  bind mut sum = 0
  bind mut idx = 0
  while idx < vec_len(readings) {
    set sum = sum + vec_get(readings, idx)
    set idx = idx + 1
  }
  geis sum == 42

  bind doc = json_parse("{\"score\":0,\"ok\":true}")
  geis json_is_err(doc) == 0
  jobj_set(doc, "score", jval_int(sum))
  bind serialized = json_stringify(doc)

  bind b = buf_new()
  buf_push_str(b, "verdict=ok score=")
  buf_push_i32(b, sum)
  buf_push_str(b, " doc=")
  buf_push_str(b, serialized)
  bind line = buf_to_str(b)
  io_println(line)

  str_free(line)
  buf_free(b)
  str_free(serialized)
  jval_free(doc)
  vec_free(readings)
  return 0
}
```

### 4.5 Stage-4 Package Manifest (`runelle.pkg`)

```text
# Runelle Stage-4 Package Manifest
name = my_service
version = 0.1.0
entry = src/main.runelle
lib stdlib/stage4/mem.runelle
lib stdlib/stage4/vec.runelle
lib stdlib/stage4/str.runelle
lib stdlib/stage4/hashmap.runelle
lib stdlib/stage4/io.runelle
lib stdlib/stage4/buf.runelle
lib stdlib/stage4/json_dom.runelle
lib src/domain_logic.runelle
dep shared_utils ../shared_utils
test tests/main_test.runelle
```

---

## 5. Wave 14 Systems Stack, Cross-Backends & Native Tooling

- **Stage-5 Fast Runtime & 64-Shard MT Heap (`bootstrap/linux/x64/stage4/STAGE5_FAST_MT.md`)**: `bootstrap/linux/x64/stage4/runellec5-opt.runelle` lowers inline checked heap accesses and hardware SSE2 `f64` arithmetic on `bootstrap/linux/x64/stage4/runtime-stage4-fast.c` and the portable 64-shard multithreaded heap `bootstrap/linux/x64/stage4/runtime-stage4-mt.c` (CI cross-verified by `tools/ci/stage4-mt-cross-verify.js`).
- **Optimizing Cross-OS Backends (`bootstrap/linux/x64/stage4/STAGE4_OPT_CROSS.md`)**: `bootstrap/linux/x64/stage4/runellec4-win64-opt.runelle` (MS x64 PE/COFF `.obj`) and `bootstrap/linux/x64/stage4/runellec4-arm64-opt.runelle` (Linux ELF64 & macOS Mach-O AArch64) achieve `45%–58%` `.text` reductions over unoptimized baselines (CI cross-verified by `tools/ci/stage4-cross-opt-verify.js`).
- **Stage-4.5 Language Powerups & Non-Blocking Event Loop (`bootstrap/linux/x64/stage4/STAGE4_LANG_POWERUPS.md`)**: `bootstrap/linux/x64/stage4/runellec4-front.runelle` monomorphizes generics (`stdlib/stage4/generics.runelle`: `Option<T>`, `Result<T, E>`, `VecOf<T>`, `MapOf<K, V>`), `?` error propagation, and non-capturing/capturing closures into Stage-4 Runelle; `stdlib/stage4/event_loop.runelle` + `bootstrap/linux/x64/stage4/runtime-stage4-eventloop.c` provide portable `epoll`/`kqueue`/`WSAPoll` non-blocking TCP I/O & timers (`EV_READ`/`EV_WRITE`/`EV_ERR`/`EV_HUP`/`EV_TIMER`, `ev_new`/`ev_poll`/`ev_timer_add`/`ev_write_all_nb`, CI-verified by `tools/ci/stage4-eventloop-cross-verify.js`).
- **Stage-4 + Spell LSP 3.17, Zero-Node Native `runelle` CLI & Distribution (`docs/DISTRIBUTION.md`)**: `tools/lsp/runelle-lsp.js` indexes all 9 core + 42 `stdlib/stage4/*.runelle` modules with live `<100ms` incremental + `tools/verify/effect-check.js` capability/fault diagnostics and quick fixes; `bootstrap/linux/x64/stage4/runelle-cli.runelle` + `bootstrap/linux/x64/stage4/runtime-stage4-cli.c` build a single zero-Node `libc.so.6`-only `runelle` CLI (`init`/`fmt`/`doc`/`check`/`build`/`run`/`test`/`pkg`), packaged reproducibly by `tools/release/package-release.js` with `scripts/install-runelle.sh` and `scripts/install-runelle.ps1`.
- **Pure-Runelle PTX v2 Backend (`bootstrap/linux/x64/stage4/STAGE4_PTX.md`)**: `bootstrap/linux/x64/stage4/runellec-ptx.runelle` compiles general `@gpu` Standard/Spell kernels (FP32/Int32, shared memory, barriers, AI/ML kernels) to PTX 8.0+ verified by `tests/runellec-ptx.test.js` and `compiler/cuda-kit/verify_ptx_driver.cu` (`gpuVerified: false` until run on CUDA hardware).
- **Flagship Apps & Architecture Blueprint (`docs/AGENT_SYSTEMS_BLUEPRINT.md`)**: `apps/stage4/rmcp_daemon.runelle` (multithreaded MCP/HTTP/WAL daemon), `apps/stage4/rtensor_cli.runelle`, and `apps/stage4/rtensor_spell.runelle` (Standard & Spell tensor/AI CLI apps with `//@needs`/`//@invokes` verified by `tools/verify/effect-check.js`).

---

## 6. Wave 15 Native Speed, Zero-Node Toolchain, Stdlib Batteries, LLM & GUI/FFI

- **Stage-5 v2 Optimizer & Portable Cross-OS Fast Stack (`bootstrap/linux/x64/stage4/STAGE5_FAST_MT.md`)**: `bootstrap/linux/x64/stage4/runellec5-opt.runelle` adds interval range analysis, preheader loop versioning, unboxed XMM `f64` hoisting, and BB handle CSE — beating `gcc -O2` on `sieve_arith` (`0.908x`) and `packet_framer` (`0.917x`) and beating `clang -O2` on `sieve_arith` (`0.955x`) in 15-trial paired benchmarks (`bootstrap/linux/x64/stage4/results-stage5-bench.json`); `bootstrap/linux/x64/stage4/runtime-stage4-fast.c` is portable C11 across Linux/macOS/Win64, paired with `bootstrap/linux/x64/stage4/runellec5-arm64-opt.runelle` and `bootstrap/linux/x64/stage4/runellec5-win64-opt.runelle` (CI-verified by `tools/ci/stage5-cross-fast-verify.js`).
- **Zero-Node Native LSP & Ed25519 Package Registry (`docs/ZERO_NODE_TOOLCHAIN.md`)**: pure Stage-4 `bootstrap/linux/x64/stage4/runelle-lsp.runelle` (stdio LSP 3.17 with live capability/fault checker + Quick Fixes; optional VS Code `runelle.lsp.nativeBinaryPath`) and `bootstrap/linux/x64/stage4/runelle-registry.runelle` (non-blocking HTTP/1.1 + strict RFC 8032 Ed25519 verifier over 32×8-bit overflow-free limbs).
- **Unified Stage-5 Driver & 6 Stdlib Batteries (`bootstrap/linux/x64/stage4/STAGE5_STDLIB_BATTERIES.md`)**: `bootstrap/linux/x64/stage4/runellec5-unified.runelle` adds auto stdlib and topological import resolution, cycle/caret diagnostics, automatic Stage-4.5 lowering, and multi-backend dispatch (`rc5`/`rc4opt`/`rc4`/`dwarf`/`win64`/`win64-opt`/`arm64`/`arm64-opt`/`ptx`); adds `stdlib/stage4/{regex,crypto,compress,toml_csv,btree_db,args}.runelle` (linear-time NFA regex, HMAC/PBKDF2/ChaCha20-Poly1305, CRC32/Deflate/Gzip, CSV/TOML, ACID paged B+tree w/ WAL, declarative CLI args).
- **Pure-Runelle Local LLM Engine & Dynamic CUDA Offload (`apps/stage4/RLLM.md`)**: `apps/stage4/rllm.runelle` parses real GGUF v3 `Q8_0`/`F32` Llama models with exact software IEEE-754 FP32 math, KV-cache, RoPE, GQA, SwiGLU, `--emit-ptx`, and dynamic `dlopen` CUDA offload via `stdlib/stage4/gpu.runelle` + `bootstrap/linux/x64/stage4/runtime-stage4-cuda.c` (15 `r4_cuda_*` externs, zero `-lcuda`, `gpuVerified: false` on CPU-only hosts).
- **Cross-Platform 2D GUI, PCM Audio & Pure-Runelle C Bindgen (`bootstrap/linux/x64/stage4/STAGE4_GUI_BINDGEN.md`)**: `stdlib/stage4/gui.runelle` + `bootstrap/linux/x64/stage4/runtime-stage4-gui.c` (21 `r4_gui_*`/`r4_audio_*` externs, optional X11/ALSA/Win32 GDI/winmm/CoreAudio, PPM/WAV export, CI-verified by `tools/ci/stage4-gui-cross-verify.js`) and `bootstrap/linux/x64/stage4/runelle-bindgen.runelle` (generates Standard/Spell bindings + safe C11 handle-marshaling shims directly from C headers).

---

## 7. Wave 16 Ecosystem Superpowers (`Aether` / `Elysia` / `Sylphira` / `Folio` / `Arcana` / `Mana`)

- **64-Bit Arithmetic, Strict FP32/FP16/BF16, `mmap`, `fd` & 1 GiB Arenas (`bootstrap/linux/x64/stage4/STAGE4_SYS64.md`)**: `stdlib/stage4/sys64.runelle` + `bootstrap/linux/x64/stage4/runtime-stage4-sys64.c` (49 `r4_*` externs, `NEEDED: [libc.so.6]` only, CI-verified by `tools/ci/stage4-sys64-cross-verify.js`) supply checked `i64`/`u64`, strict software `f32`/`f16`/`bf16`/FWHT256, read-only `mmap`, 64-bit `pread`/`pwrite` `fd`, and sparse arenas up to `1024 MiB`.
- **Durability, BLAKE3, DST/HLC/Bloom, C-ABI `cdylib` & Zero-Import `wasm32` (`bootstrap/linux/x64/stage4/STAGE4_DURABLE_CDYLIB_WASM.md`)**: `stdlib/stage4/{durable,blake3,dst}.runelle` + `bootstrap/linux/x64/stage4/runtime-stage4-durable.c` (8 `r4_*` externs, CI-verified by `tools/ci/stage4-durable-cross-verify.js`), pure Stage-4 C-ABI exporter `bootstrap/linux/x64/stage4/runelle-cdylib.runelle` (thread-local non-fatal `setjmp`/`longjmp` traps + `extern "C"` `.h`), and zero-import `wasm32` compiler `bootstrap/linux/x64/stage4/runellec4-wasm.runelle`.
- **Pure-Runelle SPIR-V 1.0, CUDA Async/Graphs & PTX `aq4`/`fwht256` (`bootstrap/linux/x64/stage4/STAGE4_SPIRV.md`)**: `bootstrap/linux/x64/stage4/runellec-spirv.runelle` emits Vulkan SPIR-V 1.0 compute shaders (`OpCapability Shader` only, 7 library + checked `@gpu` kernels); `runtime-stage4-cuda.c` + `stdlib/stage4/gpu.runelle` extend from 15 to 25 `r4_cuda_*` externs (streams, pinned host RAM, CUDA graphs); `runellec-ptx.runelle` extends from 12 to 14 PTX 8.0+ kernels (`aq4_matvec_f32`, `fwht256_f32`).
- **UDP, GUI Flags/BGRA & Media/Graphics/DSP/IPC Stdlib (`bootstrap/linux/x64/stage4/STAGE4_MEDIA_GRAPHICS_DSP.md`)**: `event_loop.runelle` (+5 UDP fns) and `gui.runelle` (+3 window-flag consts, `gui_set_flags`, `gui_copy_bgra`), plus 5 pure-Runelle modules: `stdlib/stage4/{png,canvas2d,math3d,audio_dsp,ipc}.runelle` (PNG, 2D AA/textured rasterizer, Q16.16 3D math + SpringBone, FFT/RMS/lip-sync/resampler, IPC/OSC).
- **Process-Tree Sandbox, Sys Telemetry, URL Policy & UTF-8 (`bootstrap/linux/x64/stage4/STAGE4_SANDBOX_URL_SYS.md`)**: `stdlib/stage4/sandbox.runelle` + `bootstrap/linux/x64/stage4/runtime-stage4-sandbox.c` (10 `r4_sb_*`/`r4_sys_*` externs, CI-verified by `tools/ci/stage4-sandbox-cross-verify.js`), plus pure-Runelle `stdlib/stage4/url_policy.runelle` (URL parsing, SSRF/origin/bearer policy) and `stdlib/stage4/utf8.runelle` (UTF-8 codec, case fold, boundary-safe truncation & wrapping).
