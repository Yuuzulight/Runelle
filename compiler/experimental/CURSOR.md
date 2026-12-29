# Fixed circular successor in the private pair experiment

## Source and scope

[Mnimi Activity::observe, lines 577–596](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/meeting_calibration.rs#L577-L596)
updates a usize cursor after observing a sample. In the gated configuration
[Activity starts at zero](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/meeting_calibration.rs#L613-L632).
The [recode_with_alignment path](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/causal_refit.rs#L3027-L3044)
calls [Calibrator::observe](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/meeting_calibration.rs#L236-L239)
after coding. [Lattice::observe](https://github.com/Yuuzulight/Mnimi/blob/6d6e39ea317c0a3368337811d35259af4497eb78/src/meeting_calibration.rs#L687-L691)
advances Activity once if present. Every position in 0..511 is reachable.
The increment is at most 512 before remainder, exact in usize and Int32.

Only the final cursor after n successful observations is modeled. The
count is a synthetic batch length, with Runelle limits added explicitly.
No source evidence establishes these batch sizes or a need to skip ahead.
Each real observation reads and writes ring history and updates floating
point sums. Advancing the cursor alone cannot replace those effects.
No application was executed or modified. This is a synthetic scalar
microbenchmark derived from public code. It measures no codec speedup.

[Mana sendRequest](https://github.com/Yuuzulight/Mana/blob/1073c9f455085d68dda9c6ab02a371c5208cfbaa/node-bot/tools/python_token_cache.async.js#L77-L110)
also advances a cursor. Its modulus depends on worker count and every
dispatch observes the chosen worker. This transformation does not apply.

## Witness and proof

The existing #188 moving-threshold matcher needs x < i. A literal threshold
misses it. The following fixed source is the cursorSource fixture for
compilePairRotation. Runtime count and position replace the two zero
slots under the [private ABI](PAIR.md).

    program fn s(x:Int,i:Int)->Int{return if lt(x,511) {add(x,1)} else {sub(x,511)}} fn f(a:Int,b:Int)->Int{return repeat(a,b,s)} return f(0,0)

The added rule accepts a terminal repeat of two distinct entry parameters,
in either order, after typed verification. It requires x < K, the updates
x+1 and x-K on the accumulator, and literal 1 <= K <= INT_MAX. Equivalent
signed add/sub spellings are accepted. The match ignores program names.
There is no new default compiler mode.

* The original six visits plus seven per selected step allow 1427 steps.
  The existing unsigned count guard falls back before argument permutation
  for all other counts. It preserves original invalid-count, fuel and fault
  ordering. No continuation can observe the unused fuel.
* A second unsigned guard requires position p in [0,K]. Otherwise the
  checked index-zero loop runs, including the zero-length case. The
  successful interval is invariant. Below K the selected add fits and
  reaches at most K. At K the selected subtract yields zero. Induction
  gives (p+n) mod (K+1), including n=0. Neither unselected arm runs.
* The auxiliary unsigned sum is at most INT_MAX+1427 and fits 32 bits.
  A power-of-two width uses the mask K, including width 2^31. Otherwise
  zero-high-half unsigned division by K+1 cannot trap. Its remainder
  fits signed Int32. Both paths return a nonnegative SysV word.
* Outside the application's domain the C and Rust controls reproduce
  the signed witness using selected updates. For any signed x, x < K
  implies x+1 fits and x >= K implies x-K fits. With no possible arithmetic
  fault the controls may return Limit immediately for counts outside
  0..1427. Within the cursor domain the loops use the original remainder
  update and the formulas use one widened or unsigned sum and remainder.

## Qualification and timing

The trusted driver checks the interpreter against selected BigInt steps
and the canonical modular identity. The two Runelle versions use independent
symbolic assembly, ELF checks and linked-byte comparison before execution.
Direct and dirty-register ABI calls cover each of six implementations.
Each passed 2060 edge records including every affordable length, each
position wrapping to zero, noncanonical signed seeds, count and fuel
boundaries, plus the same 256 runtime records. Records can overlap.
Another 1080 cases per Runelle version cover twelve other thresholds
including INT_MAX, non-power widths and swapped arguments. Six near
misses match prior bytes and preserve competing faults. The previous
rotation audit and eight local TAP tests passed with zero skips.

Host was Debian 13.7, Linux 6.18.64 x86-64 VM, Xeon Platinum 8573C CPU 2,
Node 24.22.3, binutils 2.44, GCC 14.2.0 -O3 and rustc 1.85.0 -O with
overflow checks and panic abort. Each batch reads 256 distinct count
and seed pairs from stdin, then repeats 2048 passes with an output check
per call. All 108 samples produced checksum 133429248. Order rotates
and reverses. Startup, compilation and input transfer are excluded.
The driver and ABI are included. Median ± MAD in ns per call follows.

| Implementation | [6 rounds](cursor-triage.csv) | [12 rounds](cursor-confirm.csv) | Candidate wins in confirmation |
|---|---:|---:|---:|
| #188 | 955.573 ± 73.466 | 937.038 ± 54.595 | 12/12 |
| Runelle fixed cursor | 1.830 ± 0.081 | 1.905 ± 0.166 | — |
| GCC loop | 559.645 ± 8.013 | 565.874 ± 14.468 | 12/12 |
| Rust loop | 61.154 ± 2.511 | 61.832 ± 1.728 | 12/12 |
| GCC formula | 1.583 ± 0.134 | 1.498 ± 0.233 | 1/12 |
| Rust formula | 2.530 ± 0.287 | 1.818 ± 0.074 | 5/12 |

The paired median #188/candidate ratio was 465.5x. Linked disassembly
shows Rust advancing eight steps per loop and the new fast path using
`lea` and `and` after guards, like GCC's formula. GCC's formula generally
won. There is no demonstrated formula advantage or evidence about
performance for short batches or guard misses.

## Reproduction

Use a trusted checkout with a clean sibling pinned to #188. The first
command below creates that sibling. Run from the new draft root.

    git worktree add --detach ../Runelle-188 641bfe2b95457dce6e7b91ebdc14a4a407793459
    node --test --test-concurrency=1 compiler/experimental/linux-x64.test.js compiler/experimental/pair.test.js m1-m2-parity.test.js
    node compiler/experimental/pair.test.js --cursor
    for mode in triage confirm; do
      (ulimit -t 120 -c 0 && timeout 135 taskset -c 2 node compiler/experimental/pair.test.js --cursor-$mode > /tmp/cursor-$mode.csv 2> /tmp/cursor-$mode.asm)
    done

See [ROTATION.md](ROTATION.md) for the separate audit and its pinned sibling.
