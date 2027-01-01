# Stage-6 RTX 5080 correctness check

This fixed fixture tests source lowering for i64 affine arithmetic with a
`geis` guard and signed division. The checked-in PTX is generated directly
from score.runelle. From this directory on the compiler host, set RC to
the compiler built with direct targets and reproduce the exact bytes.

```sh
set -eu
tmp=$(mktemp -d)
"$RC" --target ptx score.runelle -o "$tmp/score.ptx"
cmp "$tmp/score.ptx" score.ptx
(cd "$tmp" && sha256sum score.ptx)
```

Expect SHA-256
`0202ab68194b0fad0437046a2042f0498649ac786cdceda0f523b0c8cdd8364f`.
Use a fresh copy of this directory for each hardware check. Keep original
LF bytes for the two pinned inputs. Node 24 prepares fixture.h only after
checking both digests. It builds 257 independent BigInt reference rows.
No hardware is involved until the final verifier runs.

## Native Windows x64

On a machine with the NVIDIA RTX 5080 as device 0, a compatible driver,
CUDA Toolkit 12.8 or newer and an x64 Visual Studio Developer Command
Prompt, run each command in order. Stop on any error.

```bat
node prepare.js
ptxas -arch=sm_120 score.ptx -o score.cubin
cl /nologo /EHsc /std:c++17 /I"%CUDA_PATH%\include" verify.cpp /link /LIBPATH:"%CUDA_PATH%\lib\x64" cuda.lib
verify.exe
```

## Native Linux x64

Same requirements with a supported C++17 compiler and CUDA_HOME set to
the toolkit directory.

```sh
set -eu
node prepare.js
"$CUDA_HOME/bin/ptxas" -arch=sm_120 score.ptx -o score.cubin
g++ -std=c++17 -I"$CUDA_HOME/include" verify.cpp -lcuda -o verify
./verify
```

The assembler step checks the syntax independently. The verifier uses the
driver JIT on the pinned PTX embedded in fixture.h. It loads no caller-supplied
code or data. Run only in a trusted build directory. Record compiler commit,
PTX digest, driver and toolkit versions, device name, exit status and output.
Require the final PASS and exit 0. The six launches cover active counts
0, 1, 127, 128, 129 and 257 with three 128-thread blocks. Every output and
all unused slots are checked. Missing hardware, compilation failures and
mismatches leave hardware qualification outstanding.

The ABI takes two distinct aligned device pointers followed by a u32 row
count. Use only a one-dimensional launch. Each input row is four i64 words
in declaration order. Each output row holds the i64 result and status.
Status 0 indicates success, 2 indicates a failed guard and 3 indicates
arithmetic failure. Faults write zero for the result. The caller owns
buffer sizing and lifetime. This is a correctness check without timings.
