# Vulkan Stage-6 smoke test

Use a trusted Linux x86-64 build of the direct compiler, Node 24, GCC,
Vulkan SDK headers and loader, and Khronos `spirv-val` on PATH.
From the repository root, set `RC` to the absolute compiler path.

```sh
set -eu
kit=$PWD/tools/stage6/spirv-kit
tmp=$(mktemp -d)
cd "$tmp"
node "$kit/prepare.js" "$RC"
gcc -std=c11 -Wall -Wextra -Werror -I. "$kit/verify.c" -lvulkan -o verify
./verify
```

The build reads the same score.runelle fixture as the PTX kit. The
helper checks the generated binary SHA-256 and Vulkan 1.0 validation
before writing score.h. No shader file is loaded at runtime. To use
a Windows RTX 5080 host, copy only verify.c and the verified score.h
into a clean directory on that host. From an x64 Native Tools prompt
with the Vulkan SDK installed, run

```bat
cl /std:c11 /I"%VULKAN_SDK%\Include" verify.c /link /LIBPATH:"%VULKAN_SDK%\Lib" vulkan-1.lib
verify.exe
```

The default requires a discrete NVIDIA device reporting RTX 5080
and shaderInt64. The explicit `./verify --software` mode requires a CPU
Vulkan implementation such as Mesa lavapipe. Record which mode ran.
A CPU pass does not establish GPU correctness or performance.

Both modes require coherent host-visible storage buffers. Dispatch
one extra workgroup to exercise the input length guard. Expect exit
zero and `13 exact rows and sentinel passed`. Inputs must stay unchanged.
Failures include geis before arithmetic, checked multiply/add overflow,
zero divisor and signed minimum divided by −1. No timing is collected.

## Structured control flow

Run `node "$kit/check-flow.js" "$RC"` for validator and rejection checks
without a device. To exercise the second shader, repeat preparation with
`node "$kit/prepare.js" "$RC" --loop`, then recompile verify.c using the
new score.h and repeat the chosen device mode. Expect `14 exact rows and
sentinel passed`. The original score shader retains its digest.

The loop fixture uses a checked accumulator, nested if/else and a geis
guard. A single budget per invocation permits 4,096 total body entries
across all loops. A true condition requesting another entry yields
`[0,4]`. A false condition at the boundary completes normally. Earlier
faults retain priority. The test includes exhaustion followed by a zero
divisor, zero iterations, both arithmetic branches, signed overflow and
geis before division. This profile supports structured statements with
comparison conditions and one final return. It rejects early returns,
break, continue and short-circuit control flow.
