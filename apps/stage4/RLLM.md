# `rllm` — Pure Stage-4 Runelle Local LLM Inference Engine

`apps/stage4/rllm.runelle` is a self-contained Llama-style Transformer inference engine written in pure Stage-4 Runelle and compiled natively with `rc4opt_3` (or `rc4_3`) into a standalone Linux x86-64 ELF binary (`< 150 KiB`, `NEEDED: [libc.so.6]` only, zero Python, zero PyTorch, zero C++, zero `libm`, zero `-lcuda`).

## Components

- **`apps/stage4/rllm.runelle`**:
  - Real **GGUF v3** binary parser (`GGUF` magic, version `3`, metadata KV types `0..12`, `tokenizer.ggml.tokens` string table, alignment-checked tensor directory, `F32` and `Q8_0` 34-byte blocks with FP16 scale + 32 `int8` weights).
  - Exact **software IEEE-754 binary32** round-to-nearest-even (RN), non-fused math (`+`, `-`, `*`, `/`, `sqrt`, `f16_to_f32`, `i32_to_f32`, `f32_to_i32_rni`, Cody-Waite degree-7 Horner minimax `exp` matching `runellec-ptx`, `ln`, `sincos`, numerically stable `silu`).
  - Complete **Llama-style autoregressive Transformer**: token embedding lookup, `RMSNorm`, `Q/K/V` `Q8_0`/`F32` matvec, interleaved RoPE, KV-cache, GQA causal attention + strict `Softmax`, `O` projection + residual, `SwiGLU` FFN + residual, final `RMSNorm`, LM head (with optional weight-tying to `token_embd.weight` when `output.weight` is omitted), and deterministic greedy or `--temp` + `--top-k` + `--seed` (`xorshift32`) sampling.
  - **`--emit-ptx`**: emits valid Runelle `@gpu` kernel declarations (`rmsnorm_f32`, `softmax_f32`, `q8_matvec_f32`, plus `@gpu kernel fn rllm_q8_scale_idx`) for `runellec-ptx`.
- **`bootstrap/linux/x64/stage4/runtime-stage4-cuda.c`**:
  - Pure C11 dynamic CUDA Driver API loader (`dlopen("libcuda.so.1")` on Linux, `LoadLibraryA("nvcuda.dll")` on Windows, zero `-lcuda` link dependency, `NEEDED: [libc.so.6]` only).
  - Uses `cuDevicePrimaryCtxRetain` / `cuDevicePrimaryCtxRelease` for CUDA 12/13.0+ compatibility.
  - Interoperates with `runtime-stage4.o` strictly via `r4_len`, `r4_get8`, `r4_set8`, `r4_get32`, `r4_set32`.
  - Exports 15 generational handle-checked `r4_cuda_*` symbols with disjoint buffer (`1..4096`) and module (`4097..8192`) slot partitions trapping invalid/freed/stale/wrong-kind/OOB operations with exit `2`:
    `r4_cuda_available`, `r4_cuda_device_name`, `r4_cuda_compute_cap`, `r4_cuda_init`, `r4_cuda_shutdown`, `r4_cuda_alloc`, `r4_cuda_free`, `r4_cuda_htod`, `r4_cuda_dtoh`, `r4_cuda_load_ptx`, `r4_cuda_unload_mod`, `r4_cuda_launch_q8_matvec`, `r4_cuda_launch_rmsnorm`, `r4_cuda_launch_softmax`, `r4_cuda_sync`.
- **`stdlib/stage4/gpu.runelle`**:
  - Wraps all 15 `r4_cuda_*` primitives plus `gpu_device_name_str`, `gpu_arch_name`, `gpu_try_init`, `gpu_select_backend`, and `gpu_unpack_lane_bits`.

## Build & CLI Usage

```sh
# Compile companion CUDA runtime (zero -lcuda):
cc -std=c11 -O2 -Wall -Wextra -Werror -c bootstrap/linux/x64/stage4/runtime-stage4-cuda.c -o runtime-stage4-cuda.o

# Compile rllm with rc4opt_3 and stdlib/stage4/{mem,buf,io,gpu}.runelle:
cat stdlib/stage4/mem.runelle stdlib/stage4/buf.runelle stdlib/stage4/io.runelle \
    stdlib/stage4/gpu.runelle apps/stage4/rllm.runelle > rllm-comb.runelle
./rc4opt_3 < rllm-comb.runelle > rllm.o
cc runtime-stage4.o runtime-stage4-cuda.o rllm.o -Wl,-z,noexecstack -o rllm

# Emit PTX 8.0+ kernels via runellec-ptx:
./rllm --emit-ptx | ./runellec-ptx --arch sm_120 > rllm_kernels.ptx

# Run inference (CPU reference or GPU offload with graceful fallback):
./rllm --model tiny-llama-q8.gguf --backend cpu --prompt-tokens 1,7,3 --max-tokens 16 --dump-logits
./rllm --model tiny-llama-q8.gguf --backend gpu --ptx rllm_kernels.ptx --prompt-tokens 1,7,3 --max-tokens 16 --dump-logits
```

### Flags

- `--model <path.gguf>`: path to GGUF v3 model (`F32` / `Q8_0` tensors)
- `--prompt-tokens <id,id,...>`: comma-separated prompt token IDs (default: `1`)
- `--max-tokens <N>`: tokens to generate (`1..256`, default: `16`)
- `--temp <float>`: sampling temperature (`0` = deterministic greedy argmax, default: `0`)
- `--top-k <K>`: top-k cutoff when `--temp > 0` (default: `0`, all tokens)
- `--seed <U32>`: deterministic `xorshift32` PRNG seed (default: `42`)
- `--backend cpu|gpu`: select execution backend (default: `cpu`; `--backend gpu` falls back cleanly with `"backend_active":"cpu_fallback"` if CUDA or `--ptx` is unavailable)
- `--ptx <path.ptx>`: compiled PTX 8.0+ kernel bundle for `--backend gpu`
- `--dump-logits`: include per-step `step_logits_hex` IEEE-754 hex array in JSON output
- `--emit-ptx`: emit Runelle `@gpu` kernel declarations and exit `0`

## Verification

- **Offline / CPU-only hosts**: `node --test tests/rllm.test.js`
  - Verifies `gcc`/`clang -std=c11 -O2 -Wall -Wextra -Werror -Wpedantic`, exact 15 `r4_cuda_*` symbols, `NEEDED: [libc.so.6]` only, binary `< 150 KiB`, `--emit-ptx` across `sm_75`/`sm_80`/`sm_89`/`sm_120`, 16-token GGUF v3 `Q8_0` generation matching both a strict-RN JS oracle (bit-exact across all `16 × 64` logits) and an independent textbook `Math.*` JS Float32 oracle, top-k sampling, weight tying, malformed GGUF rejection, real CPU fallback (`r4_cuda_available() == 0`), and generational UAF / double-free / stale-gen / wrong-kind / OOB exit-`2` traps plus live GPU offload execution against a test-only mock `libcuda.so.1`.
- **NVIDIA GPU hosts (Colab T4 / A100 / L4 / home RTX 5080)**:
  `bash compiler/cuda-kit/home-rtx5080-all.sh --verify-rllm`
  (Also wired into `compiler/cuda-kit/runelle-colab-gpu.ipynb` via `VERIFY_RLLM = True`.)
