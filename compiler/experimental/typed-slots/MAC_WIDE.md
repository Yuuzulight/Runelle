# Wide calls and two repeat sites on macOS

Separate opt-in from 1db55f9f3511161a0a0941eb19b8c75730444797. The same
source limits as WIDE_PAIRS.md apply. The older --two-repeats option
still requires at most eight private arguments. Input is checked source,
never an object, image, assembly file or IR from the caller.

Use the example-wide.runelle in WIDE_PAIRS.md from the checkout root:

    d=compiler/experimental/typed-slots
    node "$d/darwin-source.js" darwin-x64 --wide-pairs < example-wide.runelle > wide.o
    node "$d/a64-source.js" darwin-arm64 --wide-pairs < example-wide.runelle > wide.s
    node "$d/mac-wide-proof.js" darwin-x64 --check-only
    node "$d/mac-wide-proof.js" darwin-arm64 --check-only

Append --optimize to either source command to request checked folding.
Intel emits Mach-O. Apple Silicon emits Apple assembler source. Only the
closed qualification script links or runs fixed tests. Remove --check-only
on the matching native Mac with Node 24 and Apple command-line tools.
The script rejects translation, requires byte-identical signed repeat
links on the same toolchain and checks architecture, signature, linked
function bytes and the resolved canary branch before execution.

Intel uses the same GNU-checked code as the Linux wide profile. Each
private call pushes reversed 8-byte words plus odd padding for 16-byte
alignment. The harness checks rsp and full-width rbx, rbp and r12-r15.
Apple Silicon keeps w0 fuel and w1-w8 private inputs. Extra words at
caller sp+0..31 are read at x29+16..47 after saving x29/x30. A 240-byte
allocation keeps sp aligned, with saved parameters at 32..95, local
slots at 96..223 and loop state at 224..231. Eight frames use at most
2048 bytes excluding the probe. The harness checks sp against x29,
x19-x28 and the preserved low halves d8-d15. Neither target exposes
these private helper conventions as a C interface.

Both CLI output and normalized reference observations are checked for
48 ordinary and optimized builds over the same 160 budgets as the
native Win64 proof. Apple instruction and both probe text pins come
from installed LLVM 17 and 19 offline assembly. The Apple SDK object
metadata is checked separately. The probe verifies only synchronous
calls, with no asynchronous unwind or cross-SDK link reproducibility
claim. Historical offline pins remain in darwin-proof.js and a64-proof.js
with --check-only.
