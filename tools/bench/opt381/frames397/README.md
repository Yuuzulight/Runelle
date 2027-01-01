# Size tradeoff for the Linux x64 frame

This is a size candidate only. Keep #397 as the performance reference.
The candidate regressed event counting in both runs.

## Construction and safety

A dense prefix of the five SysV saved registers starts at RBP−8 in the
order RBX, R12, R13, R14, R15. Each push fills exactly one existing slot.
The compiler subtracts the bytes pushed from the remaining allocation.
This preserves RBP, final RSP, 16-byte call alignment, all spill slots and
the incoming stack arguments. No call occurs between the saves and the
remaining allocation. Sparse masks and frames with insufficient space use
the prior stores. Restoration still uses the same RBP-relative loads.
After those loads, LEAVE sets RSP to RBP and pops RBP before RET. The
Windows emitter keeps its original sequence. No ARM emitter changes.

The dedicated assembly caller seeds and checks all six SysV nonvolatile
GPRs, passes eight integer arguments, exercises two exits, and checks the
low four bits of RSP inside a nested callee. Run it from the repo root
using `node --test tests/stage6-compact-frame.test.js`.

## Size

Using the same runtime and cc -no-pie on Linux x86-64, #397 at
4e6a2e53d38ad443fe74e6bc28d626f8388ae52e linked at 371280 bytes.
Candidate c781e2d7c76e5938183beaed0ae71b533106f2ba linked at 367184
bytes. The fixed-point compiler object SHA-256 was
`f049ecb536acb5aaf0dda9fdc6b314144487343d8e40a18151e1b94509d4506b`.

For a separate size probe, merge-tree with language branch
e9a9434e792cd20879628db8fcd55dfd652a64c6 produced compiler sources
which linked at 395856 and 391760 bytes, respectively. Only the latter
is below the 393216-byte ceiling. The compiler object text and read-only
data together fell from 352216 to 347934 bytes. These are dry-run
estimates using each standalone compiler on its corresponding combined
source. The combined programs were neither run nor bootstrapped.
Further changes or runtime/compiler combinations may exceed the gate.

## Measurement

Unchanged parent driver. Linux Xeon Platinum 8573C CPU 2, GCC 14.2.0 -O3,
Rust 1.85.0 opt-level 3. [Pilot](pilot.json) and [confirmation](confirm.json)
include raw samples with startup, setup and compile/link separated.
Confirmation medians in ns/element. Changes are median paired ratios
minus one. Wins count lower candidate times than #397 for the same seed.

| Kernel | #397 | Compact | GCC | Rust | Paired change | Wins | Pilot change |
|---|---:|---:|---:|---:|---:|---:|---:|
| Events | 0.8088 | 0.8683 | 0.3590 | 0.3701 | +5.80% | 3/12 | +4.33% |
| RMS | 0.5073 | 0.4782 | 0.3657 | 0.3599 | −9.26% | 8/12 | −13.10% |
| Squared error | 0.9869 | 1.0259 | 0.6321 | 0.6329 | +4.44% | 5/12 | −1.47% |

These are small shifts with substantial variance. Instruction layout also
changes. No causal attribution to a particular instruction or overall speed
claim. Reproduce from this directory using the trusted compilers above.

```sh
for n in 6 12
do
  taskset -c 2 python3 ../run.py "$BASE_RC6" "$COMPACT_RC6" --trials "$n"
done
```
