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
low halves of rdi and rsi matter. The [terminal sum leaf](#terminal-sum-leaf) uses only volatile registers.
For other shapes the wrapper saves rbp and r12, subtracts
eight to align rsp, anchors recovery in r12, and pushes rdi then rsi.
The private callee reads a at rbp+24 and b at rbp+16. On success rax is
sign-extended. Fault words 2147483648, 2147483649 and 2147483650 encode
Overflow, Division and Limit. Both wrapper exits restore the original stack and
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

## Dynamic checked sum at #114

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

## Terminal sum leaf

Only private pair mode after scalar verification and the existing root
gate can select this path. The entire entry body must be repeat with its
two Int parameters used exactly once each as count and seed, in either
order. The complete step must add its two Int parameters in either order.
The independent assembler checks exact typed tree patterns separately.
All other verified programs use the previous path.

The prior linked entry saves rbp and r12, aligns the stack, pushes both
arguments and calls a private function. The leaf reads edi and esi,
swapping them for a reversed signature. On the common path the linked
instructions are cmp, ja, lea, imul, shr, add, jo, cdqe and ret. Only
caller-saved registers are modified. There is no internal call or stack
adjustment, including on faults. Both the entry and fault ABI are unchanged.

The verified shape has no continuation or possible fault during the six
initial charges. These pay for the call, its two arguments, repeat and
its two parameter reads. Each completed iteration costs three units,
so the exact remaining budget before iteration i is 9994 minus 3i.
The next add can execute precisely when i is below 3331. The leaf uses
this threshold as the fuel check. There is no subsequent code that
could consume the residual budget.

An unsigned count at most 3331 also satisfies the repeat bound. The
product n(n-1) fits Int and is even. Every prefix adds a nonnegative
index, so a checked final seed plus n(n-1)/2 proves all intermediate
results representable. Count zero returns the seed. A possible overflow
or a failed count guard enters replay with both arguments intact.
Unsigned counts above 10000 (including negative Ints) return Limit.
The only remaining replay cases have positive counts. Starting at index
zero, replay checks fuel before each signed addition and branches on
overflow. Thus overflow on the last affordable step beats a later Limit,
and an unaffordable addition cannot report Overflow.

### Reproduce the leaf comparison

Use the host tools above and a clean trusted #114 sibling worktree.
Run from the leaf checkout. The commands use CPU 2 on this VM.

    git worktree add --detach ../Runelle-pair c941cf5c754d1afb8c8a0b2d32bb6739e252e423
    (ulimit -c 0 -t 30 && timeout 60 node compiler/experimental/linux-x64.test.js)
    (ulimit -c 0 -t 30 && timeout 60 node compiler/experimental/pair.test.js)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/pair.test.js --leaf-triage > /tmp/leaf6.csv 2> /tmp/leaf6.asm)
    (ulimit -c 0 -t 60 && timeout 90 taskset -c 2 node compiler/experimental/pair.test.js --leaf-confirm > /tmp/leaf12.csv 2> /tmp/leaf12.asm)

All 61 closed objects passed the pinned digest and prior tests. All 16
private fixtures and 73 known-answer pairs passed interpreter, assembly,
ELF, linked-byte, direct and dirty-register probe checks. The confirmation
also verified that exactly four eligible objects changed and 12 fallback
objects were byte-identical to #114. A stepwise oracle supplied 30001
additional input pairs to the same qualified sum binary through both
call paths. It covered every legal count with the minimum seed, the
largest seed safe through the affordable prefix and, where possible,
the next seed that overflows. Invalid counts and nontrivial argument
faults are in the fixed fixtures.

### Results for successful dynamic inputs

[Six-round screening](leaf-triage.csv) preceded the added exhaustive count
and fallback comparisons. [Twelve-round confirmation](leaf-confirmation.csv)
used ca14a03219117052e1c32c344361f6c33ffea32c against the pinned #114
commit above. Debian 13.7, Linux 6.18.64, Xeon Platinum 8573C VM, CPU 2,
Node 24.22.3, GCC 14.2.0 -O3, rustc 1.85.0 -O with overflow checks on,
GNU binutils 2.44. Both Runelle versions used their own independent
assembly listing before linking and linked-code checks before execution.

The same separately compiled -O2 C host called all four objects without
LTO. Each batch used the same 256 changing pairs as #114, repeated 16384
times to lengthen the timing interval. Every call checked its result.
All 201326592 confirmation calls passed and each batch checksum was
7702075867136. Execution order rotated and reversed. Values are median
± MAD. Startup uses a separate no-work child. The compute interval
excludes startup, compilation, linking, qualification and input handling.

| Implementation | ns per call | Empty process ms | Leaf faster in paired rounds |
|---|---:|---:|---:|
| Prior #114 | 5.316 ± 1.131 | 2.882 ± 0.779 | 12/12 |
| Register leaf | 1.597 ± 0.086 | 2.366 ± 0.216 | — |
| GCC guarded formula | 2.939 ± 0.223 | 2.411 ± 0.322 | 11/12 |
| Rust guarded formula | 2.098 ± 0.171 | 2.472 ± 0.397 | 9/12 |

Median paired prior/leaf time was 2.92x. The measurements include
the common call, loop and result-check overhead. VM variation was
substantial, with leaf batches ranging from 1.50 to 3.59 ns per call.
The comparison measures the complete leaf transformation, including
the terminal fuel check. It does not isolate call overhead or establish
a general ordering of compilers. Timed batches exercise successful sums
only. Fault paths are qualified separately.

See [dynamic threshold and weighted recurrence](WORKLOADS.md) for additional fixed-cost pair steps and their checked fallback.
