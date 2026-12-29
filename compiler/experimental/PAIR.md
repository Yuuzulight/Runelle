# Private signed pair experiment

This is a trusted Linux x86-64 test ABI. The experimental JS module's
compilePair(source,'linux-x64') returns an object and its Int type.
No change to the regular CLI or the existing compile entry. This compiler
neither loads machine bytes nor executes source. Use the fixed qualification
suite for native execution.

## Contract

The scalar verifier still requires a closed root. Pair mode additionally
requires the root to call the last declared function with two literal Int
zeros, returning Int. Both formal parameters must therefore be Int.
Only those two argument slots become runtime values. For example,

    program fn s(x:Int,i:Int)->Int{return add(x,i)}
    fn f(a:Int,b:Int)->Int{return repeat(a,b,s)} return f(0,0)

The only exported symbol is SysV `int64_t pairi32(int32_t a,int32_t b)`.
All signed 32-bit inputs are valid at the ABI. The trusted numeric adapter
rejects non-integers and out-of-range values before conversion. Only the
low halves of rdi and rsi matter. The wrapper saves rbp and r12, subtracts
eight to align rsp, anchors recovery in r12, and pushes rdi then rsi.
The private callee reads a at rbp+24 and b at rbp+16. On success rax is
sign-extended. Fault words 2147483648, 2147483649 and 2147483650 encode
Overflow, Division and Limit. Both exits restore the original stack and
nonvolatile registers. No pointers, byte inputs, callbacks or extra imports.

Semantics match substituting a and b as signed Int literals into the
root call. Three of 10000 fuel units pay for the call and two arguments.
The sum spends another three on repeat, count and seed, leaving 9994.
Thus 3331 steps can complete and a 3332nd step faults before its add.
An earlier overflow still wins. The previous guarded formula and checked
fallback are unchanged. The same charge model applies in both controls.

## Reproduction

From a trusted repository root on Linux x86-64 with Node, GCC, binutils,
coreutils and rustc on PATH, choose an available CPU. The first two
commands need no Rust compiler.

    (ulimit -c 0 -t 30 && timeout 60 node compiler/experimental/linux-x64.test.js)
    (ulimit -c 0 -t 30 && timeout 60 node compiler/experimental/pair.test.js)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/pair.test.js --triage > /tmp/pair6.csv 2> /tmp/pair6.asm)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/pair.test.js --confirm > /tmp/pair10.csv 2> /tmp/pair10.asm)

The 61 original objects match the concatenated digest recorded before
the change at 58f77235dde92ec569faac576d9edff2a965449f and still pass the
independent validators. The new suite checks nine fixed programs and 39
pairs against known answers and the interpreter. It rejects malformed
entry shapes, unsupported input capabilities, invalid numeric pairs and
truncated or oversized host records. The independent assembly checks the
root separately. GNU as resolves instruction bytes and labels. Full ELF
and text validation precedes linking. Symbol bounds and linked bytes are
rechecked before execution. Corruption tests only exercise validation.
The trusted host calls each case directly and through an assembly probe
with dirty upper halves, stack checks and six nonvolatile register sentinels.
The independent tooling shares the parser and trusts the checkout, host
and toolchain. This is native code running with process privileges.

## Dynamic checked sum

Measured implementation ad784c4f84d9ce9fa0393fbed71094240b3a766a.
[Six-round triage](pair-triage.csv) preceded the final exact-budget and
host framing tests. [Ten-round confirmation](pair-confirmation.csv) used
the committed suite. Debian 13.7, Linux 6.18.64, Xeon Platinum 8573C VM
pinned to CPU 2, Node 24.22.3, GCC 14.2.0 -O3, rustc 1.85.0 -O with
overflow checks on and panic abort, GNU binutils 2.44. The common C host
uses -O2 and separate object linking without LTO.

The host gets 256 distinct counts (17 through 3331) and 256 distinct
signed seeds via stdin after linking. The deterministic sequence is in
pair.test.js. Every implementation first passes 15 boundary cases and all
256 timed pairs directly and through the probe. Across ten rotated and
reversed rounds each batch repeats the same sequence 256 times, checking
each result and the checksum 120344935424. All 3276800 timed calls passed.
The CLOCK_MONOTONIC interval includes the host loop, external ABI calls,
checks and accumulation. Input preparation, object generation, linking,
validation and launch are excluded. Empty process time separately includes
Node spawn, a ready line and exit with warm file caches. Median ± MAD follows.

| Implementation | ns per call | Empty process ms |
|---|---:|---:|
| Runelle | 3.870 ± 0.202 | 2.174 ± 0.168 |
| GCC loop | 1317.582 ± 46.224 | 2.223 ± 0.361 |
| Rust loop | 1411.525 ± 67.144 | 2.377 ± 0.355 |
| GCC guarded formula | 2.696 ± 0.003 | 2.388 ± 0.331 |
| Rust guarded formula | 2.048 ± 0.329 | 2.150 ± 0.134 |

Runelle beat both loops in all ten rounds. The hand-written formula was
faster in nine GCC rounds and all ten Rust rounds. All three formulas
multiply runtime operands in the disassembly. Runelle also saves registers,
pushes the two operands and makes an internal call. The controls compute
directly in registers. This suggests testing a leaf entry next. The data
do not isolate the cost of any single instruction. Fast batches last only
a few tenths of a millisecond. Timed inputs all take the successful fast
path, so these results cover neither fault-heavy batches nor general code.
