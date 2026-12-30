# Seeded source conformance

## Replay all four profiles

[replay-v1.json](replay-v1.json) is the integration manifest. On a trusted
Linux x64 checkout with Node 24, Git, tar, GNU binutils and cc, fetch the
three compiler commits once if absent. Run from the repository root.

```sh
git fetch --no-tags --depth=1 origin \
  6c8eb68b6201675baff4484d97560250d8d52465 \
  4e16b16fe17c3c83e4660552003ec29c306c5b0f \
  46ebbc6c02c5b6a7a481bba95025a717b2fddb83
d=compiler/experimental/scalar-conformance
node "$d/replay.js"
node "$d/replay.js" --extended
```

The runner operates offline. It checks for all three trees before running
the first profile and requires exact results, counts and digests for all
four JSON lines. A missing snapshot or a changed receipt fails the replay.
Only a completed command with exit status zero establishes a pass.

| Profile | Quick CLI sources | Extended CLI sources | Compiler under test |
| --- | ---: | ---: | --- |
| Scalar | 56 | 224 | Current checkout, interpreter and emitter checks |
| [Two repeats](structured/README.md) | 12 | 48 | #258 |
| [Local forms](structured/LOCAL_FORMS.md) | 14 | 56 | 4e16b16 |
| [Local matches](structured/LOCAL_MATCH.md) | 14 | 56 | 46ebbc6 |

Quick uses the first seed and 255 budgets per typed build. Extended uses
all four seeds and 10,001 budgets. Across the three typed profiles this
is 16,320 or 2,560,256 result and remaining-fuel observations per target.
Each profile includes both plain and optimized builds. Refusals count
separate target and optimization invocations. The optional scalar Win64
and Rust paths below are outside this Linux and direct Wasm replay.

## Integration order and limits

The manifest records the original base followed by #343, #349 and #352.
Each listed revision depends on the preceding one. Apply this draft's
delta after #352, or take this suite directory once from the final draft.
The only earlier file outside the directory is the separately scoped
#343 Windows workflow. It is unnecessary for the offline runner.

The three typed compiler trees are test inputs. Each is verified and
exported to a private directory without modifying a branch. Success
qualifies those exact snapshots only. The scalar row uses the current
checkout so a staged compiler change can cause a deliberate pin mismatch.
Review differences before changing expectations. The manifest describes
trusted tests and artifact measurements. It cannot authorize supplied
commands, code or binaries. No automatic CI or release gate is installed.

## Original scalar profile

Run from a trusted checkout of Runelle with Node 24. These probes are
opt-in. They accept a mode and optionally one backend flag. They never
accept source, executable paths, compiler flags or artifacts.

```sh
suite=compiler/experimental/scalar-conformance/run.js
node "$suite" quick
node "$suite" extended
# On Windows x64 with the trusted MSVC and SDK setup in compiler/scalar.md
node "$suite" extended --win64
# With trusted rustc and the installed wasm32-unknown-unknown target
node "$suite" extended --wasm
```

### Gap addressed

[scalar-cases.js](../../scalar-cases.js) and the main typed-IR differential
tests cover fixed examples, including the identity fold at 9997 and 9998.
The separate typed-slot experiments check allocation, repeat schedules
and projections. This suite varies **source spelling and dynamic work**
together. The same generated expression must yield the same value or
fault through the classic and themed public commands when the final
selected operation has exactly enough fuel or is one visit short.
No typed IR, custom runtime, altered fuel counter or optimizer is involved.

Quick uses seed `0x051ca1a7`. Extended adds `0x1cedc0e0`, `0x82bbd113`
and `0xc0ffee42`. Each seed gives 28 pairs of distinct programs.
A fixed unsigned 32-bit recurrence varies signed operands, repeat counts
and branch position. Seed bits select literal or computed counts, Boolean
accumulator and depth of negation. A digest over generated rows, expected
outcomes, Rust source hashes and COFF hashes must match before backend
execution. A drift requires reviewing the generator and both outputs.

| Per seed | Source pairs |
| --- | ---: |
| Six programs at ordinary, exact and one-short fuel | 18 |
| Complementary Bool, seed fault before range check, invalid count | 3 |
| Interpreter-only constants with explicit compiler refusal | 1 |
| Static language refusals | 6 |

The pure language binds parameters locally. The step and callee reuse
names in opposite order. Private constants use const or rune. The
interpreter accepts them and both compiler frontends must report
UnsupportedConstants. Job-only let and bind must fail in scalar bodies.
Other refusals exercise parameter duplication, out-of-range literals,
wrong repeat signatures and invalid dead arms. The suite preserves
the spellings system and art. The CLI alias invoke maps to run.

### Independent expectations

The generator derives values with integer formulas and BigInt division
toward zero. It counts expression entries directly. The integer step
charges four visits for the branch and condition, then only the chosen
arm. The Boolean step charges eight visits plus the selected negations.
Arguments are strict and ordered even when the callee ignores them.
A failing seed wins over an out-of-range count.

The prefix `if eq(repeat(N,0,keep),0) { ... } else { ... }` costs N+6
visits before the selected arm. For a program requiring C visits through
completion or first fault, use N = 10000 − C − 6. At N+1, Limit must
precede the value, Division or Overflow. No endpoint exposes remaining
fuel. These checks establish the boundary via observable outcomes.

### What executes

All modes compare the interpreter API against the independent expectations,
check compiler refusals and require byte equality for the two spellings.
The default mode additionally runs the real CLI in JSON mode for every
source, pairing program/fn with run and system/art with invoke.
The optional backends alternate one spelling per pair after equality.

* Win64 runs the ordinary native CLI for every pair, including refusals.
  It trusts the checkout, linker, SDK and temporary directory as documented
  by the existing driver. No binary is supplied to the suite.
* Wasm builds the unchanged emitPure output with the verify-pure.js
  convention, rejects imports and checks the signed i64 result from
  execute twice on the same Node instance. Static refusals stop before
  rustc. The branch-specific Windows job uses the installed Rust toolchain
  and rustup's standard wasm32 target.

On failure, use the reported seed and row name in generate.js to reproduce
the pair. Each backend uses fresh temporary files with bounded subprocess
timeouts. These are finite compatibility checks for trusted fixtures.
