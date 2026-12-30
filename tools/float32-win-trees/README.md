# Windows x64 Float32 tree qualification

This is an isolated replay against the fixed Windows loader at
`9f42a09fd2bbd25ffb885ae8260fee5d68d8e666`. The ABI stays
`int64_t evaluate(uint32_t, uint32_t, uint32_t)`. The Windows executable
runs checked call sequences using the existing native DLL functions.
There is no new per-tree DLL, machine-code generator or variable-arity ABI.

## Source and limits

The input profile is [the Linux tree profile](../float32-native-trees/README.md).
One source module up to 8192 bytes contains 1–16 Float32 parameters and
0–62 ordered add/mul calls with depth at most 32. A stack reducer compiles
the source to three bytes (arity, call count, root) and five bytes per
call (fixed leaf selector, two earlier slot indices, little-endian source
line). Maximum size is 313 bytes. A separate recursive source walk checks
every field. The C driver validates each schedule before loading, uses at
most 78 local uint32 slots, and accepts no runtime arguments or paths.

Each input is checked by magnitude bits, in declaration order, even if
unused. Reject NaN and infinity before any operation and normalize both
zeros to positive zero. Every call uses mul-add or add-add with a final
positive zero bias. The first operation rounds independently and rejects
overflow immediately. For finite, zero-normalized binary32 values, adding
positive zero preserves every bit, including subnormals. This preserves
the left-right-parent order and the first failing operator line. The driver
checks MXCSR restoration from 0xffa1 after every call, including failures.
It performs no floating-point arithmetic of its own.

## Replay

From this directory, `node prepare.js` checks the default checker refusal,
the 128 seeded trees and 4096 exact input sets from #345, 19 directed
cases and explicit refusals. It compares the interpreter and Wasm with
the exact BigInt oracle for the generated corpus. It also rejects a bit
flip at every position of a maximum-size schedule. The complete generated
tree and expectation header is SHA-256 pinned. Only Windows writes it.

The branch-only [workflow](../../.github/workflows/float32-win-trees.yml)
checks out the frozen loader separately under frozen, runs its prepare.js
and builds the trusted caller with hosted Visual Studio 2022 x64 and
strict floating-point options. To check the cross-build independently,
run `node prepare.js` in the frozen checkout's tools/float32-loader
on the pinned Linux binutils host. It verifies the relocatable ELF, COFF
and linked PE bytes and compares all four snapshots with fresh links.

Windows checks each snapshot against the frozen full-file hash. The
caller writes only these four images, locks each for reading, compares
all 3072 bytes, checks PE layout and the single export, and compares the
mapped 226-byte function before calling. All four exports replay their
270 historical vectors apiece before any tree cases. Only the two
zero-bias selectors are used by tree code. The workflow publishes no
binaries and changes no ordinary compiler or CI defaults.
